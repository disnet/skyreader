// Deleting an account: everything Skyreader's servers hold about one reader.
//
// The request (routes/account.ts) signs the reader out everywhere and records the
// deletion in account_deletions; the `account.delete` job then works through the
// steps below, a bounded number of subrequests per hop, and removes the row last.
// Every step finds what's left to delete, so a hop can run twice or start over.
//
// What's in the reader's own Atmosphere account is theirs and isn't touched: their
// public records, and their private space. That's why the order matters. A
// private-space pass deletes the record of any save that's gone from D1 but that it
// remembers mirroring, so the sessions and that memory (the spaces_* tables) go
// before the saves do.

import type { Env } from '../types';
import { itemBodyKey } from '../routes/item-bodies';
import { mcpOAuthApi, mcpUserId } from '../routes/mcp';
import { clearFollowersPageLink } from '../routes/linkblog';
import { log } from '../utils/logger';
import { followLinksPollerStub } from './follow-links-store';
import { enqueueJobs, type Job } from './jobs';
import { privateFeedSignal } from './private-feed';
import { searchIndexStub } from './search-index';

/** Tables of private-space bookkeeping, emptied when the reader asks (see above). */
const SPACE_TABLES = [
  'spaces_backfill_runs',
  'spaces_highlight_runs',
  'spaces_snapshot_runs',
  'spaces_subscription_runs',
  'spaces_mirror_state',
  'spaces_highlight_state',
  'spaces_snapshot_state',
  'spaces_archive_state',
  'spaces_subscription_state',
] as const;

/**
 * Every table holding rows about a reader, and the column naming them. A new table
 * with a DID column belongs here, or among the exceptions in
 * test/account-deletion.spec.ts, which fails until it's in one of them.
 */
export const READER_TABLES: readonly (readonly [table: string, column: string])[] = [
  ...SPACE_TABLES.map((table) => [table, 'user_did'] as const),
  ['sessions', 'did'],
  ['oauth_state', 'did'],
  ['app_passwords', 'user_did'],
  ['zotero_items', 'user_did'],
  ['zotero_connections', 'user_did'],
  ['backing_copy_runs', 'user_did'],
  ['backing_copy_pending', 'user_did'],
  ['backing_stray_cards', 'user_did'],
  ['backed_skipped_links', 'user_did'],
  ['backed_unsave_tombstones', 'user_did'],
  ['backed_collection_members', 'user_did'],
  ['shelf_link_members', 'user_did'],
  ['shelf_shared', 'user_did'],
  ['shelf_collection_items', 'user_did'],
  ['shelf_collections', 'user_did'],
  ['save_watches', 'user_did'],
  ['semble_connection_seen', 'user_did'],
  ['saved_extract_backoff', 'user_did'],
  ['saved_snapshot_images', 'user_did'],
  ['saved_snapshots', 'user_did'],
  ['saved_files', 'user_did'],
  ['saved_trash', 'user_did'],
  ['saved_articles', 'user_did'],
  ['saved_rekeys', 'user_did'],
  ['highlights', 'user_did'],
  ['item_labels_cache', 'user_did'],
  ['social_read_positions_cache', 'user_did'],
  ['channel_match_sources', 'user_did'],
  ['channel_matches', 'user_did'],
  ['saved_queries', 'user_did'],
  ['channels', 'user_did'],
  ['magazines', 'user_did'],
  ['share_drafts', 'user_did'],
  ['shares', 'author_did'],
  ['recommendations', 'did'],
  ['room_reads', 'did'],
  ['inapp_follows', 'follower_did'],
  ['follow_link_shares', 'user_did'],
  ['follow_link_sync', 'user_did'],
  ['atmosphere_graph_edges', 'user_did'],
  ['atmosphere_graph_scans', 'user_did'],
  ['bsky_source_sync', 'user_did'],
  ['newsletter_blocked_senders', 'user_did'],
  ['newsletter_inboxes', 'user_did'],
  ['site_layouts', 'user_did'],
  ['subscriptions_cache', 'user_did'],
  ['notification_seen', 'user_did'],
  ['notification_state', 'user_did'],
  ['rate_limits', 'did'],
  ['did_handle_cache', 'did'],
  ['did_pds_cache', 'did'],
  ['user_settings', 'user_did'],
  ['library_actions', 'user_did'],
  // After the library's own tables, whose delete triggers write to it.
  ['library_changes', 'user_did'],
];

/** The ones with no rowid to page by; none grows large (90 days of actions, moved saves). */
const WITHOUT_ROWID = new Set(['library_actions', 'saved_rekeys']);

/** Where a reader's kept files, pictures and captures live in SAVED_FILES. */
const FILE_PREFIXES = ['pdf/', 'epub/', 'images/', 'snapshots/', 'staged/epub/'];

const ROWS_PER_DELETE = 1000;
const ITEMS_PER_DELETE = 200;
const FEEDS_PER_JOB = 50;

/**
 * The feed proxy goes on crawling a feed for up to a day after its last reader leaves
 * (WARM_ACTIVE_WINDOW_SECONDS), so private ones are deleted again every 12 hours (the most
 * a queue can delay) until that has safely passed.
 */
const FORGET_INTERVAL_SECONDS = 12 * 60 * 60;
const FORGET_SWEEPS = 4;

/**
 * Subrequests one hop spends before handing on. Jobs share an invocation's ceiling,
 * and jobs.ts holds back OTHER_JOB_RESERVE (100) for each one that isn't a document walk.
 */
const SUBREQUESTS_PER_HOP = 80;

/** How long the job waits, so work already running for the reader has finished first. */
export const DELETION_DELAY_SECONDS = 60;

/** A deletion this quiet lost its job (or used up its retries): the cron starts it again. */
const STALE_DELETION_MS = 30 * 60_000;

export async function isAccountBeingDeleted(env: Env, did: string): Promise<boolean> {
  return !!(await env.DB.prepare('SELECT 1 FROM account_deletions WHERE did = ?')
    .bind(did)
    .first());
}

/**
 * Record the deletion, and cut off everything that acts for the reader: sessions, app
 * passwords, Zotero, private-space passes and the newsletter address. One transaction, so an
 * account is never signed out without being on its way to deleted. The rest is the job's.
 */
export async function beginAccountDeletion(env: Env, did: string, now = Date.now()): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO account_deletions (did, requested_at, touched_at) VALUES (?1, ?2, ?2)
       ON CONFLICT(did) DO NOTHING`
    ).bind(did, now),
    ...SPACE_TABLES.map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(did)
    ),
    env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(did),
    env.DB.prepare('DELETE FROM app_passwords WHERE user_did = ?').bind(did),
    // Before `zotero_items`: a sync without that memory would add everything again.
    env.DB.prepare('DELETE FROM zotero_connections WHERE user_did = ?').bind(did),
    // Mail bounces from here on. The row stays until the job has used its inbox id to
    // find the newsletters.
    env.DB.prepare(
      'UPDATE newsletter_inboxes SET address_token = lower(hex(randomblob(16))) WHERE user_did = ?'
    ).bind(did),
  ]);
  try {
    await enqueueJobs(env, [{ type: 'account.delete', did, step: 0 }], {
      delaySeconds: DELETION_DELAY_SECONDS,
    });
  } catch (error) {
    // The reader is signed out and the deletion recorded: the cron queues it.
    log.warn('account_deletion_enqueue_failed', { error: String(error) });
  }
}

/** The cron's pass: queue again any deletion that went quiet. */
export async function restartStaleAccountDeletions(env: Env, now = Date.now()): Promise<number> {
  const stale = await env.DB.prepare(
    'SELECT did FROM account_deletions WHERE touched_at < ? ORDER BY touched_at LIMIT 20'
  )
    .bind(now - STALE_DELETION_MS)
    .all<{ did: string }>();
  await enqueueJobs(
    env,
    stale.results.map(({ did }) => ({ type: 'account.delete' as const, did, step: 0 }))
  );
  return stale.results.length;
}

/** Counts what a hop has spent. */
interface Budget {
  left: number;
}

/** Does some of its work; true once there is none left. */
type Step = (env: Env, did: string, budget: Budget) => Promise<boolean>;

const STEPS: readonly Step[] = [
  revokeAiApps,
  deletePrivateFeeds,
  ...FILE_PREFIXES.map(
    (prefix): Step =>
      (env, did, budget) =>
        deleteFiles(env, `${prefix}${did}/`, budget)
  ),
  forgetInDurableObjects,
  unlinkFollowers,
  ...READER_TABLES.map(
    ([table, column]): Step =>
      (env, did, budget) =>
        deleteRows(env, table, column, did, budget)
  ),
];

/** One hop of the job. */
export async function runAccountDeletion(
  env: Env,
  job: { did: string; step: number },
  now = Date.now()
): Promise<void> {
  const { did } = job;
  const pending = await env.DB.prepare('UPDATE account_deletions SET touched_at = ? WHERE did = ?')
    .bind(now, did)
    .run();
  // Finished already: whoever has this DID now may have signed up again.
  if (!pending.meta.changes) return;

  const budget: Budget = { left: SUBREQUESTS_PER_HOP };
  let step = job.step;
  while (step < STEPS.length && budget.left > 0) {
    if (await STEPS[step](env, did, budget)) step++;
  }
  if (step < STEPS.length) {
    await enqueueJobs(env, [{ type: 'account.delete', did, step }]);
    return;
  }
  // The row in `users` last: until it goes, the account is still ours to finish.
  await env.DB.batch([
    // Again: a private-space pass caught mid-run may have noted a save since. Left here, it
    // would tell a new account's first pass that the save was deleted, and so its record.
    ...SPACE_TABLES.map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?1 AND ${STILL_PENDING}`).bind(did)
    ),
    env.DB.prepare(`DELETE FROM users WHERE did = ?1 AND ${STILL_PENDING}`).bind(did),
    env.DB.prepare('DELETE FROM account_deletions WHERE did = ?').bind(did),
  ]);
  log.info('account_deleted');
}

/** SQL: this reader's (?1) deletion hasn't finished. */
const STILL_PENDING = 'EXISTS (SELECT 1 FROM account_deletions WHERE did = ?1)';

async function deleteRows(
  env: Env,
  table: string,
  column: string,
  did: string,
  budget: Budget
): Promise<boolean> {
  const sql = WITHOUT_ROWID.has(table)
    ? `DELETE FROM ${table} WHERE ${column} = ?1 AND ${STILL_PENDING}`
    : `DELETE FROM ${table} WHERE rowid IN (
         SELECT rowid FROM ${table} WHERE ${column} = ?1 LIMIT ${ROWS_PER_DELETE}
       ) AND ${STILL_PENDING}`;
  while (budget.left > 0) {
    budget.left--;
    const result = await env.DB.prepare(sql).bind(did).run();
    if (!result.meta.changes) return true;
  }
  return false;
}

/** AI apps connected to the MCP server: their grants and tokens, in OAUTH_KV. */
async function revokeAiApps(env: Env, did: string, budget: Budget): Promise<boolean> {
  // Grants are keyed by reader alone; the origin only names the server.
  const oauth = mcpOAuthApi(env, new URL(env.FRONTEND_URL).origin);
  const userId = mcpUserId(did);
  // By cursor: a KV listing can still name grants just revoked, so a page may come back
  // empty with more behind it.
  let cursor: string | undefined;
  do {
    const grants = await oauth.listUserGrants(userId, { limit: 10, cursor });
    budget.left -= 1 + grants.items.length;
    for (const grant of grants.items) {
      await oauth.revokeGrant(grant.id, userId);
      budget.left -= 3; // its tokens, and itself
    }
    cursor = grants.cursor;
  } while (cursor && budget.left > 0);
  return !cursor;
}

/**
 * Feeds only this reader had: newsletters, Bluesky likes and bookmarks, push feeds, and
 * feeds nobody else follows that they kept private or whose address looks like it carries
 * a personal key. Every other feed is the shared archive.
 */
async function deletePrivateFeeds(env: Env, did: string, budget: Budget): Promise<boolean> {
  budget.left -= 2;
  const [inbox, followed] = await Promise.all([
    env.DB.prepare('SELECT inbox_id FROM newsletter_inboxes WHERE user_did = ?')
      .bind(did)
      .first<{ inbox_id: string }>(),
    env.DB.prepare(
      `SELECT feed_url, keep_private FROM subscriptions_cache mine
        WHERE user_did = ?1 AND feed_url IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM subscriptions_cache other
                           WHERE other.feed_url = mine.feed_url AND other.user_did <> ?1)`
    )
      .bind(did)
      .all<{ feed_url: string; keep_private: number }>(),
  ]);
  const secret = followed.results
    .filter((sub) => sub.keep_private === 1 || privateFeedSignal(sub.feed_url))
    .map((sub) => sub.feed_url);
  const prefixes = [`push:${did}/`, ...(inbox ? [`newsletter:${inbox.inbox_id}/`] : [])];
  // A prefix as a range, which the feed_url indexes can serve: '0' follows '/'.
  const own = prefixes.map((_, i) => `(feed_url >= ?${i * 2 + 2} AND feed_url < ?${i * 2 + 3})`);
  const where = `(feed_url IN (SELECT value FROM json_each(?1)) OR ${own.join(' OR ')})`;
  const binds = [
    JSON.stringify([`bsky-likes:${did}`, `bsky-bookmarks:${did}`, ...secret]),
    ...prefixes.flatMap((prefix) => [prefix, `${prefix.slice(0, -1)}0`]),
  ];
  if (!(await deleteFeeds(env, where, binds, budget))) return false;

  // The crawler hasn't heard yet, and its next push would bring these back.
  const jobs: Job[] = [];
  for (let i = 0; i < secret.length; i += FEEDS_PER_JOB) {
    const feedUrls = secret.slice(i, i + FEEDS_PER_JOB);
    jobs.push({ type: 'feeds.forget', feedUrls, sweeps: FORGET_SWEEPS });
  }
  budget.left--;
  await enqueueJobs(env, jobs, { delaySeconds: FORGET_INTERVAL_SECONDS });
  return true;
}

/**
 * Delete a gone reader's private feeds again, wherever nobody follows them now (the
 * `feeds.forget` job). It repeats until the crawler has let go of them.
 */
export async function forgetFeeds(
  env: Env,
  job: { feedUrls: string[]; sweeps: number }
): Promise<void> {
  const { feedUrls, sweeps } = job;
  const done = await deleteFeeds(
    env,
    `feed_url IN (SELECT value FROM json_each(?1)
                   WHERE value NOT IN (SELECT feed_url FROM subscriptions_cache
                                        WHERE feed_url IN (SELECT value FROM json_each(?1))))`,
    [JSON.stringify(feedUrls)],
    { left: SUBREQUESTS_PER_HOP }
  );
  if (!done) await enqueueJobs(env, [{ type: 'feeds.forget', feedUrls, sweeps }]);
  else if (sweeps > 1) {
    await enqueueJobs(env, [{ type: 'feeds.forget', feedUrls, sweeps: sweeps - 1 }], {
      delaySeconds: FORGET_INTERVAL_SECONDS,
    });
  }
}

/** The feeds `where` picks out, with their items and stored bodies. True once all are gone. */
async function deleteFeeds(
  env: Env,
  where: string,
  binds: string[],
  budget: Budget
): Promise<boolean> {
  while (budget.left > 0) {
    budget.left--;
    const items = await env.DB.prepare(
      `SELECT seq, feed_url, guid FROM feed_items WHERE ${where} LIMIT ${ITEMS_PER_DELETE}`
    )
      .bind(...binds)
      .all<{ seq: number; feed_url: string; guid: string }>();
    if (items.results.length === 0) {
      budget.left--;
      await env.DB.prepare(`DELETE FROM feeds WHERE ${where}`)
        .bind(...binds)
        .run();
      return true;
    }
    // The long ones' bodies first, so a failure leaves the rows to find them by.
    budget.left -= 2;
    await env.ITEM_BODIES?.delete(
      await Promise.all(items.results.map((item) => itemBodyKey(item.feed_url, item.guid)))
    );
    await env.DB.prepare('DELETE FROM feed_items WHERE seq IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(items.results.map((item) => item.seq)))
      .run();
  }
  return false;
}

/** Followers of this reader's linkblog: its page goes, so their link to it does too. */
async function unlinkFollowers(env: Env, did: string, budget: Budget): Promise<boolean> {
  budget.left--;
  await clearFollowersPageLink(env, did);
  return true;
}

async function deleteFiles(env: Env, prefix: string, budget: Budget): Promise<boolean> {
  if (!env.SAVED_FILES) return true;
  while (budget.left > 0) {
    budget.left--;
    const listing = await env.SAVED_FILES.list({ prefix, limit: 1000 });
    if (listing.objects.length === 0) return true;
    budget.left--;
    await env.SAVED_FILES.delete(listing.objects.map((object) => object.key));
  }
  return false;
}

/** The reader's search index and their follows' links, each its own Durable Object. */
async function forgetInDurableObjects(env: Env, did: string, budget: Budget): Promise<boolean> {
  budget.left -= 2;
  await searchIndexStub(env, did).forget();
  await followLinksPollerStub(env, did).forget();
  return true;
}
