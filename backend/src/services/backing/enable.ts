/**
 * External-backed saves — Phase 5 enable/disable + one-time export of existing
 * native saves. See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md (Phase 5).
 *
 * Enable = pick (or create) a foreign collection, write the `backing` setting,
 * backfill the membership snapshot, and (optionally) export existing native saves
 * into the collection so the Saved list is whole from day one. Disable = revert to
 * the native engine; the foreign records are the user's data and are LEFT IN PLACE.
 */

import type { Env, Session } from '../../types';
import { createPDSClient, type PDSClient } from '../pds-client';
import { normalizeArticleUrl } from '../../utils/url-normalize';
import { serializeBacking, type SaveBacking } from '../../routes/settings';
import { BackingWriteError, createCollection, createMember, listCollectionNames } from './write';
import { pollBackedMembership, extractMissingBackedContent } from './sync';
import type { BackingProviderName } from './read';
import { nativeRecordUris } from './native-uris';

const DEFAULT_COLLECTION_NAME = 'Skyreader Queue';

/**
 * Pick a collection name that doesn't collide (case-insensitively) with any the user
 * already has. Returns `base` if it's free, else `base 2`, `base 3`, … The cap is a
 * safety backstop against a pathological repo — it won't be hit in practice.
 */
export function uniqueCollectionName(base: string, existing: string[]): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.trim().toLowerCase())) return base;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${base} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${existing.length + 1}`;
}

export interface EnableResult {
  backing: SaveBacking;
  /** number of existing native saves exported into the collection (0 if not requested) */
  exported: number;
}

/**
 * Turn on backing. If `collectionUri` is omitted, create a default "Skyreader Queue"
 * collection. Writes the setting, backfills membership, and optionally exports the
 * user's existing native saves into the collection (idempotent — dedups by URL).
 */
export async function enableBacking(
  env: Env,
  session: Session,
  opts: { provider: BackingProviderName; collectionUri?: string; exportExisting?: boolean }
): Promise<EnableResult> {
  const pds = createPDSClient(session);

  // Reuse an existing collection, or create a fresh one. When creating, dedup the
  // name against the user's existing collections so toggling backing off then on (or
  // any prior "Skyreader Queue") doesn't pile up identically-named collections —
  // suffix " 2", " 3", … until it's unique.
  let collectionUri = opts.collectionUri;
  if (!collectionUri) {
    const existing = await listCollectionNames(pds, opts.provider);
    const name = uniqueCollectionName(DEFAULT_COLLECTION_NAME, existing);
    const created = await createCollection(pds, opts.provider, name);
    collectionUri = created.uri;
  }

  const backing: Extract<SaveBacking, { provider: 'semble' | 'margin' }> = {
    provider: opts.provider,
    collectionUri,
  };

  // Persist the setting first so the poll/export paths see backing as on. Reset the
  // poll gate so the immediate backfill isn't skipped.
  // A background copy still queued for a previous collection mustn't carry on
  // into this one.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO user_settings
         (user_did, backing, last_backing_poll, last_successful_backing_poll, updated_at)
       VALUES (?, ?, NULL, NULL, unixepoch())
       ON CONFLICT(user_did) DO UPDATE SET
         backing = excluded.backing,
         last_backing_poll = NULL,
         last_successful_backing_poll = NULL,
         updated_at = unixepoch()`
    ).bind(session.did, serializeBacking(backing)),
    ...clearBackingCopy(env, session.did),
  ]);

  // Key the existing native saves on url_normalized BEFORE the poll. Otherwise a
  // legacy save (url_normalized NULL) and the same URL arriving from the collection
  // key differently: the poll's stub upsert can't collapse onto the legacy row, so it
  // creates a second enrichment row and the Saved list shows the article twice.
  await backfillUrlNormalized(env, session.did);

  // Backfill the membership snapshot from the collection's current contents.
  const poll = await pollBackedMembership(env, session.did, backing, { force: true });

  // Eagerly extract bodies/titles for the freshly imported stubs BEFORE returning.
  // On a normal Saved-list open this fills in post-response via ctx.waitUntil, but at
  // enable the frontend reloads the Saved list immediately — so the empty stubs (a
  // community-bookmark record carries no metadata at all) would render and get cached
  // in IndexedDB before the deferred extraction ran, showing wrong titles/content until
  // a manual refresh. Bounded so a large collection still returns promptly; the tail
  // fills progressively across later opens, as designed.
  // Not gated on `complete`: a collection too big for one poll still lands the
  // members it resolved, and those are the stubs about to render.
  if (poll.memberCount > 0) {
    await extractMissingBackedContent(env, session.did, {
      limit: Math.min(poll.memberCount, 50),
      background: false,
    });
  }

  let exported = 0;
  if (opts.exportExisting) {
    exported = (await exportNativeSaves(env, session, backing)).exported;
  }

  return { backing, exported };
}

/**
 * Turn off backing. Reverts to the native engine and CLEARS the local membership
 * snapshot + tombstones (the saved_articles enrichment rows remain — they're the
 * canonical saves and the native read path serves them — and become native
 * saves, record uri and all). The foreign collection and
 * its cards/notes are the user's data and are never touched.
 */
export async function disableBacking(env: Env, session: Session): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE user_settings
       SET backing = 'skyreader', last_backing_poll = NULL,
           last_successful_backing_poll = NULL, updated_at = unixepoch()
       WHERE user_did = ?`
    ).bind(session.did),
    env.DB.prepare(`DELETE FROM backed_collection_members WHERE user_did = ?`).bind(session.did),
    env.DB.prepare(`DELETE FROM backed_unsave_tombstones WHERE user_did = ?`).bind(session.did),
    env.DB.prepare(`DELETE FROM backed_skipped_links WHERE user_did = ?`).bind(session.did),
    // A background copy still going would carry on into the next collection.
    ...clearBackingCopy(env, session.did),
    // Native again, the saves made while backed get a record uri of their own,
    // so the private backup takes them in like any other. After the settings
    // update above, which the statement checks.
    nativeRecordUris(env, session.did),
  ]);
}

/** Statements dropping a reader's background copy (services/backing/copy-queue.ts). */
export function clearBackingCopy(env: Env, did: string): D1PreparedStatement[] {
  return [
    env.DB.prepare(`DELETE FROM backing_copy_pending WHERE user_did = ?`).bind(did),
    env.DB.prepare(`DELETE FROM backing_copy_runs WHERE user_did = ?`).bind(did),
  ];
}

/**
 * Backfill `url_normalized` on the user's native saves so the dedup index
 * (user_did, url_normalized) can collapse a legacy save with the same URL arriving
 * from the backing collection. Runs at enable time, before the first poll.
 *
 * Collision-safe: the unique index forbids two rows sharing a key, so if two legacy
 * rows normalize to the SAME url (e.g. the same article saved twice with different
 * tracking params) only the first is keyed — the other stays a pre-existing native
 * duplicate, left untouched rather than failing the whole backfill.
 */
export async function backfillUrlNormalized(env: Env, did: string): Promise<number> {
  const rows = await env.DB.prepare(
    // ORDER BY id so which of two same-URL duplicates gets keyed is deterministic
    // (the lowest id wins) rather than depending on the query planner's index choice.
    `SELECT id, url, url_normalized FROM saved_articles WHERE user_did = ? AND url != '' ORDER BY id`
  )
    .bind(did)
    .all<{ id: number; url: string; url_normalized: string | null }>();

  // Keys already taken (rows previously keyed) — never collide with them.
  const taken = new Set<string>();
  for (const r of rows.results) {
    if (r.url_normalized) taken.add(r.url_normalized);
  }

  const updates: D1PreparedStatement[] = [];
  for (const r of rows.results) {
    if (r.url_normalized) continue;
    const normalized = normalizeArticleUrl(r.url);
    if (!normalized || taken.has(normalized)) continue;
    taken.add(normalized);
    updates.push(
      env.DB.prepare(
        `UPDATE saved_articles SET url_normalized = ? WHERE id = ? AND url_normalized IS NULL`
      ).bind(normalized, r.id)
    );
  }
  if (updates.length > 0) await env.DB.batch(updates);
  return updates.length;
}

interface NativeSaveRow {
  id: number;
  rkey: string;
  url: string;
  url_normalized: string | null;
  title: string | null;
  author: string | null;
  description: string | null;
  published_at: number | null;
  source: string;
  item_guid: string | null;
  doi?: string | null;
}

/** Count the user's native saves eligible for export (the export progress denominator). */
export async function countExportableSaves(env: Env, did: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM saved_articles WHERE user_did = ? AND url IS NOT NULL AND url != ''`
  )
    .bind(did)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

export interface ExportBatchResult {
  /** newly-created foreign records in this call (skips/dups not counted) */
  exported: number;
  /** candidate rows examined in this call — the offset advances by this, always */
  scanned: number;
  /** id of the last row examined: the next call's `afterId` */
  lastId: number;
  /** rkeys of the rows examined (copied, skipped, or failed) */
  handled: string[];
  /** rkeys among `handled` whose copy failed for some reason other than the rate limit */
  failed: string[];
  /**
   * Set when the export stopped early to leave the reader's PDS write budget
   * alone (see pdsPauseSeconds): seconds until it resets. `scanned` then covers
   * only the rows handled before the pause, so the next call resumes there.
   */
  retryAfter?: number;
}

/**
 * The share of a PDS's write budget a bulk copy leaves for the reader's own
 * use. A big import copied to Margin is two records per save, and a PDS like
 * Bluesky's allows a few thousand points an hour: copying until it says no
 * would leave the reader unable to post until the window resets. (The
 * background copy also paces itself to half the daily budget, since a PDS
 * reports only its tightest window, and some none until they refuse: see
 * copy-queue.ts.)
 */
const PDS_RESERVE_SHARE = 0.5;

/** Seconds a bulk PDS write should wait, or null while the budget has room. */
export function pdsPauseSeconds(pds: PDSClient, now = Date.now()): number | null {
  const rl = pds.rateLimit;
  if (!rl || rl.resetAt <= now || rl.remaining > rl.limit * PDS_RESERVE_SHARE) return null;
  return Math.max(1, Math.ceil((rl.resetAt - now) / 1000));
}

/**
 * Export existing native saves into the backing collection. Idempotent: dedups
 * against the collection's CURRENT membership (so a save already there — from this
 * app, another app, or a prior run — is not re-created). Each export creates the
 * foreign records and records the membership; the enrichment row stays canonical.
 *
 * Pass `{ offset, limit }` to process one stable slice of the candidate list (ordered
 * by id) so the frontend can drive the export in batches and show progress. The offset
 * advances by `scanned` (rows examined), never by `exported`, so a save that fails or
 * is already backed still moves the cursor forward — no batch can loop forever. Omit
 * the slice to export everything in one pass (the enable-time inline path).
 */
export async function exportNativeSaves(
  env: Env,
  session: Session,
  backing: Extract<SaveBacking, { provider: 'semble' | 'margin' }>,
  /** `rkeys` limits the export to those saves (the ones an import just added). */
  opts: { offset?: number; afterId?: number; limit?: number; rkeys?: string[] } = {}
): Promise<ExportBatchResult> {
  const pds = createPDSClient(session);

  // Candidate native saves: anything with a real web URL (url/feed/document), in id
  // order. `afterId` pages past the last row a call handled, so a save deleted
  // while the copy waits out the PDS can't shift the next slice; `offset` is the
  // older paging, kept for a tab still running the old loop.
  const afterId = opts.afterId !== undefined ? Math.max(0, Math.floor(opts.afterId)) : null;
  const slice =
    opts.limit !== undefined
      ? ` LIMIT ${Math.max(0, opts.limit)}${afterId === null ? ` OFFSET ${Math.max(0, opts.offset ?? 0)}` : ''}`
      : '';
  const only = opts.rkeys ? ` AND rkey IN (${opts.rkeys.map(() => '?').join(',')})` : '';
  const after = afterId !== null ? ` AND id > ${afterId}` : '';
  const rows = await env.DB.prepare(
    `SELECT id, rkey, url, url_normalized, title, author, description, published_at, source, item_guid, doi
     FROM saved_articles
     WHERE user_did = ? AND url IS NOT NULL AND url != ''${only}${after}
     ORDER BY id${slice}`
  )
    .bind(session.did, ...(opts.rkeys ?? []))
    .all<NativeSaveRow>();
  // The id of the last row handled, for the next call's `afterId`.
  let lastId = afterId ?? 0;
  const handled: string[] = [];
  const failed: string[] = [];

  // Which of these are already in the collection (membership was just backfilled
  // by the caller). Only this slice's URLs: a big collection is thousands of rows.
  const candidates = rows.results.flatMap((r) => {
    const n = r.url_normalized ?? normalizeArticleUrl(r.url);
    return n ? [n] : [];
  });
  const existing = await env.DB.prepare(
    `SELECT url_normalized FROM backed_collection_members
      WHERE user_did = ? AND external_collection = ?
        AND url_normalized IN (SELECT value FROM json_each(?))`
  )
    .bind(session.did, backing.collectionUri, JSON.stringify(candidates))
    .all<{ url_normalized: string }>();
  const alreadyBacked = new Set(existing.results.map((r) => r.url_normalized));
  // Semble cards an earlier attempt wrote but couldn't link (backing_stray_cards).
  const strays =
    backing.provider === 'semble' && candidates.length > 0
      ? await env.DB.prepare(
          `SELECT url_normalized, card_uri FROM backing_stray_cards
            WHERE user_did = ? AND url_normalized IN (SELECT value FROM json_each(?))`
        )
          .bind(session.did, JSON.stringify(candidates))
          .all<{ url_normalized: string; card_uri: string }>()
      : { results: [] };
  const strayCards = new Map(strays.results.map((r) => [r.url_normalized, r.card_uri]));

  let exported = 0;
  let scanned = 0;
  for (const row of rows.results) {
    const retryAfter = pdsPauseSeconds(pds);
    if (retryAfter !== null) return { exported, scanned, lastId, handled, failed, retryAfter };
    scanned++;
    handled.push(row.rkey);
    const prevId = lastId;
    lastId = row.id;
    const normalized = row.url_normalized ?? normalizeArticleUrl(row.url);
    if (!normalized || alreadyBacked.has(normalized)) continue;
    alreadyBacked.add(normalized); // guard against dup URLs within this batch

    const canonicalAtUri = row.source === 'document' ? row.item_guid || undefined : undefined;
    let handles;
    try {
      handles = await createMember(
        pds,
        session.did,
        backing.provider,
        backing.collectionUri,
        {
          url: row.url,
          title: row.title || undefined,
          description: row.description || undefined,
          author: row.author || undefined,
          publishedAt: row.published_at ? new Date(row.published_at).toISOString() : undefined,
          canonicalAtUri,
          doi: row.doi,
        },
        { reuseCardUri: strayCards.get(normalized) }
      );
    } catch (err) {
      console.error(`[backing] export failed for ${row.url}:`, err);
      if (err instanceof BackingWriteError && err.strayCardUri) {
        // Best-effort: losing this costs one stray card, not the batch's bookkeeping.
        try {
          await env.DB.prepare(
            `INSERT INTO backing_stray_cards (user_did, url_normalized, card_uri, created_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_did, url_normalized) DO UPDATE SET
               card_uri = excluded.card_uri, created_at = excluded.created_at`
          )
            .bind(session.did, normalized, err.strayCardUri, Date.now())
            .run();
        } catch (error) {
          console.warn(`[backing] could not record stray card ${err.strayCardUri}: ${error}`);
        }
      }
      // Refused for the rate limit: hand this row back to the next call.
      const retryAfter = pdsPauseSeconds(pds);
      if (retryAfter !== null) {
        handled.pop();
        return { exported, scanned: scanned - 1, lastId: prevId, handled, failed, retryAfter };
      }
      failed.push(row.rkey);
      continue; // best-effort — one other failure doesn't abort the whole export
    }

    const metadata = JSON.stringify({
      title: row.title,
      author: row.author,
      description: row.description,
      canonicalAtUri,
    });
    await env.DB.batch([
      // Backfill the join key on the enrichment row. No-op if already set, and
      // collision-safe: if a DIFFERENT same-URL row already holds this key (a
      // pre-existing native duplicate), leave this row untouched rather than
      // tripping the unique (user_did, url_normalized) index. The loop's
      // alreadyBacked guard still collapses the duplicate to a single member.
      env.DB.prepare(
        // `url = ?`: the link this copied, unless a background extraction has since
        // swapped a newsletter click link for the article's (services/saved-content.ts).
        `UPDATE saved_articles SET url_normalized = ? WHERE id = ? AND url_normalized IS NULL
           AND url = ?
           AND NOT EXISTS (
             SELECT 1 FROM saved_articles WHERE user_did = ? AND url_normalized = ?
           )`
      ).bind(normalized, row.id, row.url, session.did, normalized),
      env.DB.prepare(
        `INSERT INTO backed_collection_members
           (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_did, external_collection, url_normalized) DO UPDATE SET
           external_item_uri = excluded.external_item_uri,
           external_link_uri = excluded.external_link_uri,
           metadata = excluded.metadata`
      ).bind(
        session.did,
        backing.collectionUri,
        normalized,
        row.url,
        backing.provider,
        handles.itemUri,
        handles.linkUri,
        metadata
      ),
      ...(strayCards.has(normalized)
        ? [
            env.DB.prepare(
              'DELETE FROM backing_stray_cards WHERE user_did = ? AND url_normalized = ?'
            ).bind(session.did, normalized),
          ]
        : []),
    ]);
    exported++;
  }

  return { exported, scanned, lastId, handled, failed };
}
