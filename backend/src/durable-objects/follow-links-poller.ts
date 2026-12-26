// One per reader: their follows links. It keeps the reader's link shares in its
// own SQLite (services/follow-links-shares.ts), walks their timeline into it
// (on view, and when the minute cron hands them off, services/follow-links-background.ts),
// and serves them: to the reader's surfaces, and to the saved-search matcher
// for a reader whose saved search covers follows links. Each refresh runs in
// its own invocation, with its own subrequest budget, instead of all of them
// sharing the cron's. Refresh bookkeeping (the gate, the walk's high-water mark
// and gap, settings) stays in D1's follow_link_sync, which the cron selects on.

import { DurableObject } from 'cloudflare:workers';
import type { Env, Session } from '../types';
import { getBackgroundSession } from '../services/oauth';
import {
  FOLLOW_LINKS_RETENTION_MS,
  runFollowLinksRefresh,
  serveAllFollowLinks,
  serveFollowLinkSharers,
  serveFollowLinks,
  type AllLinksCursor,
  type FollowLink,
  type FollowLinkSharer,
  type FollowLinksWindow,
  type RefreshResult,
} from '../services/follow-links-store';
import {
  ShareStore,
  type ReaderShareCursor,
  type StoredShare,
} from '../services/follow-links-shares';
import { flushPdsCensus } from '../services/pds-census';
import { FOLLOWS_LINKS_ACCESS_SCOPES } from '../config/scopes';
import { hasRequiredScopes } from '../routes/auth';
import { log, serializeError } from '../utils/logger';

export type BackgroundRefreshOutcome =
  'refreshed' | 'failed' | 'gated' | 'locked' | 'no_session' | 'no_scope';

/** Rows read from D1 per query while moving a reader's shares out of it. */
const IMPORT_PAGE = 500;
/** How long after the last refresh the alarm comes to clear out expired shares. */
const SWEEP_DELAY_MS = FOLLOW_LINKS_RETENTION_MS + 60 * 60 * 1000;

export class FollowLinksPoller extends DurableObject<Env> {
  private readonly store: ShareStore;
  private importing: Promise<void> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new ShareStore(ctx.storage.sql, ctx.storage);
    this.store.migrate();
  }

  /** The store, for tests (runInDurableObject); not an RPC method. */
  storeFor(): ShareStore {
    return this.store;
  }

  /**
   * Shares used to live in D1's follow_link_shares. The first time a reader's
   * poller is used, it copies theirs that are still in the window, so nothing
   * looks empty while the walk state in D1 says it's been read. Remove this,
   * and the table, once a week has passed since the move.
   */
  private async ready(did: string): Promise<void> {
    if (this.store.getMeta('imported')) return;
    this.importing ??= this.ctx
      .blockConcurrencyWhile(() => this.importFromD1(did))
      .finally(() => {
        this.importing = null;
      });
    await this.importing;
  }

  private async importFromD1(did: string): Promise<void> {
    if (this.store.getMeta('imported')) return;
    const since = Date.now() - FOLLOW_LINKS_RETENTION_MS;
    let after = { post: '', sharer: '' };
    let copied = 0;
    for (;;) {
      const page = await this.env.DB.prepare(
        `SELECT post_uri, sharer_did, kind, url, url_normalized, post_text, card_title,
                card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar,
                shared_at, like_count, likes_checked_at, first_seen_at
           FROM follow_link_shares
          WHERE user_did = ?1 AND shared_at >= ?2 AND (post_uri, sharer_did) > (?3, ?4)
          ORDER BY post_uri, sharer_did LIMIT ?5`
      )
        .bind(did, since, after.post, after.sharer, IMPORT_PAGE)
        .all<StoredShare>();
      const rows = page.results ?? [];
      this.store.insertStored(rows);
      copied += rows.length;
      if (rows.length < IMPORT_PAGE) break;
      const last = rows[rows.length - 1];
      after = { post: last.post_uri, sharer: last.sharer_did };
    }
    // A refresh by a Worker still on the old version, mid-deploy, can have
    // written shares to D1 after this copy and moved the high-water mark past
    // them. Walking the window again once costs a few timeline pages and
    // brings back anything that missed.
    await this.env.DB.prepare(
      `UPDATE follow_link_sync
          SET newest_seen_at = NULL, gap_cursor = NULL, gap_stop_at = NULL, gap_at = NULL
        WHERE user_did = ?`
    )
      .bind(did)
      .run();
    this.store.setMeta('imported', '1');
    if (copied > 0) {
      log.info('follow_links_imported', { did, copied });
      await this.scheduleSweep();
    }
  }

  private async scheduleSweep(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + SWEEP_DELAY_MS);
  }

  /** The background refresh, from the minute cron. */
  async refresh(did: string): Promise<BackgroundRefreshOutcome> {
    // No usable session right now (signed out everywhere, no session with the
    // permission, mid-backoff, or a concurrent token refresh): the hand-off
    // stamp spaces out the next try.
    // A session without the timeline permission is passed over, not refreshed.
    const session = await getBackgroundSession(this.env, did, (scopes) =>
      hasRequiredScopes(scopes, FOLLOWS_LINKS_ACCESS_SCOPES)
    );
    if (!session) return 'no_session';
    const result = await this.refreshWith(session);
    if (!result.refreshed) return result.reason;
    return result.error ? 'failed' : 'refreshed';
  }

  /** A refresh as the reader asked for it, with the session of their request. */
  async refreshWith(
    session: Session,
    opts: { force?: boolean; now?: number } = {}
  ): Promise<RefreshResult> {
    await this.ready(session.did);
    const result = await runFollowLinksRefresh(this.env, this.store, session, opts).finally(() =>
      flushPdsCensus(this.env)
    );
    if (result.refreshed) {
      this.store.purge((opts.now ?? Date.now()) - FOLLOW_LINKS_RETENTION_MS);
      await this.scheduleSweep();
    }
    return result;
  }

  /** A reader who stops refreshing leaves a week of shares; this clears them once expired. */
  async alarm(): Promise<void> {
    try {
      this.store.purge(Date.now() - FOLLOW_LINKS_RETENTION_MS);
      if (this.store.count() > 0) await this.scheduleSweep();
    } catch (error) {
      log.warn('follow_links_sweep_failed', serializeError(error));
    }
  }

  /** The reader deleted their account: keep nothing. */
  async forget(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    // Empty tables, in case this same instance is asked again (they signed back up).
    this.store.migrate();
  }

  // --- the reader's surfaces ---------------------------------------------------

  async links(did: string, window: FollowLinksWindow, now: number): Promise<FollowLink[]> {
    await this.ready(did);
    return serveFollowLinks(this.store, window, now);
  }

  async allLinks(
    did: string,
    window: FollowLinksWindow,
    options: { cursor?: AllLinksCursor | null; limit?: number; now?: number }
  ): Promise<{ links: FollowLink[]; nextCursor: string | null }> {
    await this.ready(did);
    return serveAllFollowLinks(this.store, window, options);
  }

  async sharers(did: string, urlNormalized: string, now: number): Promise<FollowLinkSharer[]> {
    await this.ready(did);
    return serveFollowLinkSharers(this.store, urlNormalized, now);
  }

  // --- the saved-search matcher --------------------------------------------------

  /** Where the reader's stream of new shares stands now. */
  async shareHead(did: string): Promise<ReaderShareCursor | null> {
    await this.ready(did);
    return this.store.head();
  }

  /** New shares after `cursor`, oldest first, stopping short of `settledBefore`. */
  async sharesSince(
    did: string,
    cursor: ReaderShareCursor,
    settledBefore: number,
    limit: number
  ): Promise<StoredShare[]> {
    await this.ready(did);
    return this.store.since(cursor, settledBefore, limit);
  }

  /** The window's shares, newest first, after `after`: a saved search's look back. */
  async sharesNewestFirst(
    did: string,
    since: number,
    after: { at: number; post: string; sharer: string } | null,
    limit: number
  ): Promise<StoredShare[]> {
    await this.ready(did);
    return this.store.newestFirst(since, after, limit);
  }

  /** Every share of one link since `since`. */
  async sharesOfUrl(did: string, urlNormalized: string, since: number): Promise<StoredShare[]> {
    await this.ready(did);
    return this.store.ofUrl(urlNormalized, since);
  }
}
