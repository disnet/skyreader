import type { Env, FeedItem } from '../types';
import { timedAll, timedBatch } from '../utils/d1-timing';
import { skipBacklogForFeeds } from '../services/backlog-skip';
import { log } from '../utils/logger';
import { htmlLead } from '../utils/html-lead';
import { countWords } from '../utils/html-text';
import { notLocalOnlySql } from '../services/local-only-sources';
import {
  MAX_STORED_BODY_BYTES,
  deleteItemBodies,
  putItemBodies,
  type BodyWrite,
} from './item-bodies';

/**
 * Internal (proxy → Worker) endpoints for the D1-served feed timeline.
 *
 * The Fly proxy is the crawler; it pushes deltas from its durable log here and
 * pulls the set of feeds it should crawl. Neither endpoint has a user session —
 * both are authenticated with the shared `FEED_PROXY_SECRET` (the same value the
 * Worker sends outbound as `X-Proxy-Secret`), so no new secret exists to manage.
 */

// Per-feed sanity cap. D1 is an archive: ordinary ingest never prunes. This trim
// exists only to bound a pathological feed (GUID churn re-minting ids every
// fetch, calendar feeds reposting their whole window). A daily-cadence feed takes
// ~14 years to reach it, so a feed at the cap is a bug signal, not steady state.
export const SANITY_CAP = 5000;

// Inline stored-content cap per item. Unbounded retention makes this mandatory
// rather than optional: D1 has a hard 10 GB database ceiling, so storage grows
// with ingest velocity × item size × time. Oversized bodies are dropped from the
// row at ingest (summary/title/url/image kept, plus the body's opening as
// `contentLead`), `contentTruncated` is set, and
// the body itself goes to R2 (routes/item-bodies.ts; `bodyStored` marks the row
// once it has). The reader acts on `contentTruncated`: ArticleCard and
// SavedReader fetch the stored body when a truncated article is opened, and
// auto-extract via /api/extract only when there's no stored copy (see
// frontend/src/lib/components/{ArticleCard,feed/SavedReader}.svelte).
// Out-of-row storage, not a bigger cap, is what makes long-form feeds readable:
// raising this to 32 KB was tried and still dropped 19 of 20 posts on the feed
// that motivated it, while quadrupling archive growth and the weight of a
// timeline page. The page budgets in routes/timeline.ts (MAX_LIMIT, COLD_START_MAX_ITEMS)
// bound response size in rows and are sized against this constant — raising it
// means re-deriving them.
export const MAX_ITEM_CONTENT_BYTES = 8 * 1024;

// The opening of an over-cap body kept in the row as `contentLead`, so the feed's
// collapsed card previews the article itself rather than its <description>
// (often a one-line subtitle) without a request per card; the full body is
// fetched from R2 when the card is expanded. Below the inline cap so a row with
// a lead plus a summary stays within what the timeline's page budgets were sized
// against. Plenty for the 8-line preview, even through heavy Substack markup.
export const MAX_CONTENT_LEAD_BYTES = 6 * 1024;

// A dropped body up to this long has its words counted first (`words`), for readers who
// hide a site's short posts. A longer one isn't short.
const MAX_COUNTED_CONTENT_BYTES = 128 * 1024;

// How long a crawler heartbeat stays "fresh". The proxy pulls the crawl set every
// 5 minutes whenever INGEST_URL is set, so a stamp older than this means this
// environment has no crawler pushing into its D1 — the timeline says so and
// clients stay on the legacy batch path instead of serving an empty archive.
export const CRAWLER_HEARTBEAT_KEY = 'crawler_heartbeat_at';
export const CRAWLER_HEARTBEAT_FRESH_SECONDS = 30 * 60;

// The rollout gate (migration 0071). A crawler heartbeat says a crawler is
// ATTACHED; it says nothing about whether the archive it fills is complete, and
// the first heartbeat lands seconds into a backfill that takes hours. This key is
// what actually moves readers onto the timeline, so the two can be sequenced:
// enable ingest, let the archive fill, then open the gate. Setting it back to '0'
// is also the fast rollback — every client is on the batch path at its next poll.
//
// Only an explicit '0' gates. An absent row means enabled, so a hand-built schema
// (the unit-test harness) or a new environment is never silently held back.
export const TIMELINE_ENABLED_KEY = 'timeline_enabled';

// Revision token for the set of feeds the crawler currently considers broken.
// The timeline sends the per-feed health payload only when the client's echoed
// revision differs from this, so a steady-state poll costs no extra query.
export const FEED_HEALTH_REV_KEY = 'feed_health_rev';

// Bounds on one ingest call. The pusher chunks to ~100 items; these are abuse
// guards, not tuning knobs.
const MAX_INGEST_ITEMS = 1000;
const MAX_INGEST_BODY_BYTES = 8 * 1024 * 1024;

// D1 caps statements per batch; keep well under it.
const INGEST_BATCH_SIZE = 50;

/**
 * Subscriptions that aren't RSS feeds (standard.site documents, collections)
 * never belong to the crawl set or the timeline — their `feed_url` is an at://
 * URI, and the client skips every `atproto.*` source on the feed path too.
 */
export function rssSubscriptionPredicate(alias = ''): string {
  const column = alias ? `${alias}.source_type` : 'source_type';
  return `(${column} IS NULL OR ${column} NOT LIKE 'atproto.%')`;
}

export interface IngestFeed {
  feedUrl: string;
  title?: string | null;
  siteUrl?: string | null;
  description?: string | null;
  imageUrl?: string | null;
}

export interface IngestItem {
  feedUrl: string;
  guid: string;
  item: FeedItem;
  publishedAt?: number | null;
  firstSeenAt: number;
  contentHash: string;
}

/**
 * Timing-safe secret comparison. Fails closed: an unset `FEED_PROXY_SECRET`
 * rejects every request rather than turning the ingest endpoint into an open
 * write surface (local dev sets the pair explicitly — see scripts/dev-local.sh).
 */
export function isAuthorizedProxyRequest(request: Request, env: Env): boolean {
  const expected = env.FEED_PROXY_SECRET;
  if (!expected) return false;
  const provided = request.headers.get('X-Proxy-Secret');
  if (!provided || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: 'Unauthorized' }), {
    status: 401,
    headers: { 'Content-Type': 'application/json' },
  });
}

function badRequest(message: string, status = 400): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Length of the summary derived below. Matches EXCERPT_MAX_CHARS in the proxy's
// feed-parser.ts, which normally gets there first.
const DERIVED_SUMMARY_MAX_CHARS = 400;

/**
 * Last-resort preview for a body about to be dropped. The proxy's parser already
 * derives one at parse time; this covers the item that arrives without it (an
 * older proxy build, a body that grew past the cap after its summary was
 * resolved) so "summary/title/url/image kept" is never vacuously true.
 *
 * Entities stay encoded — `summary` is rendered as HTML downstream, exactly like
 * a feed-supplied one.
 */
function deriveSummary(content: string): string {
  const text = content
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= DERIVED_SUMMARY_MAX_CHARS) return text;
  const cut = text.slice(0, DERIVED_SUMMARY_MAX_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  const head = (lastSpace > DERIVED_SUMMARY_MAX_CHARS / 2 ? cut.slice(0, lastSpace) : cut)
    // Drop an `&`-run stranded by the cut, which would render as `&amp`.
    .replace(/&[#a-z0-9]*$/i, '')
    .trimEnd();
  return head ? `${head}…` : '';
}

/**
 * Apply the stored-content cap. Returns the item to persist: unchanged when it
 * fits, otherwise the same item with `content` dropped and `contentTruncated`
 * set. `content_hash` is computed by the proxy over the FULL item, so truncation
 * never confuses edit detection.
 *
 * An item with no summary of its own gets one derived from the body being
 * dropped. Without it such an item is stored with no text at all — the reader
 * has nothing to preview in the list, nothing to show offline, and no word count
 * (Atom feeds that ship a full <content> and no <summary> are the common case),
 * and only an on-open extraction can recover the article.
 */
export function capItemContent(item: FeedItem): FeedItem {
  const content = item.content;
  if (!content) return item;
  // Byte length, not code units — the cap is about stored bytes.
  const bytes = new TextEncoder().encode(content).length;
  if (bytes <= MAX_ITEM_CONTENT_BYTES) return item;
  const { content: _dropped, ...rest } = item;
  const summary = rest.summary || deriveSummary(content) || undefined;
  const contentLead = htmlLead(content, MAX_CONTENT_LEAD_BYTES);
  return {
    ...rest,
    summary,
    contentTruncated: true,
    ...(contentLead ? { contentLead } : {}),
    ...(bytes <= MAX_COUNTED_CONTENT_BYTES ? { words: countWords(content) } : {}),
  };
}

/**
 * Stable hash of an item's mutable content — byte-for-byte the same function the
 * proxy applies before pushing (`itemContentHash` in feed-proxy/src/app.ts), so
 * an item ingested by the subscribe-time pull-through and later pushed by the
 * crawler hashes identically and doesn't register as a spurious edit.
 */
export async function computeContentHash(item: FeedItem): Promise<string> {
  const payload = `${item.title}|${item.url}|${item.content ?? ''}|${item.summary ?? ''}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

/**
 * Apply the inline cap to each item and move every over-cap body (up to
 * MAX_STORED_BODY_BYTES) to R2. Returns the item to persist per entry: capped,
 * with `bodyStored: true` when R2 holds its current body.
 *
 * A body is only written when the archive doesn't already hold it: the proxy
 * delivers at least once and the subscribe-time pull-through re-ingests whole
 * feeds, so without this check every re-push of an unchanged long post would
 * cost an R2 write. "Already holds it" is the row's own record — same content
 * hash and `bodyStored` — so it costs one indexed D1 read per over-cap item.
 *
 * An edit whose new body doesn't reach R2 (the put failed, or it's over the
 * stored ceiling) deletes the old one, so the previous version can't outlive
 * the row that pointed at it. The serving route checks the hash as well
 * (routes/item-bodies.ts); this keeps the bucket from holding the stale copy.
 */
async function storeOversizedBodies(env: Env, entries: IngestItem[]): Promise<FeedItem[]> {
  const capped = entries.map((entry) => capItemContent(entry.item));
  // Every over-cap item is looked up — including ones over the stored ceiling,
  // which are never written but may be replacing a body that was.
  const overCap: number[] = [];
  const storable = new Set<number>();
  const encoder = new TextEncoder();
  for (const [index, item] of capped.entries()) {
    const content = entries[index].item.content;
    if (!item.contentTruncated || !content) continue;
    overCap.push(index);
    if (encoder.encode(content).length <= MAX_STORED_BODY_BYTES) storable.add(index);
  }
  if (overCap.length === 0 || !env.ITEM_BODIES) return capped;

  const existing = new Map<number, { content_hash: string; body_stored: number | null }>();
  const lookups = overCap.map((index) =>
    env.DB.prepare(
      `SELECT content_hash, json_extract(item_json, '$.bodyStored') AS body_stored
         FROM feed_items WHERE feed_url = ? AND guid = ?`
    ).bind(entries[index].feedUrl, entries[index].guid)
  );
  for (let i = 0; i < lookups.length; i += INGEST_BATCH_SIZE) {
    const results = await timedBatch<{ content_hash: string; body_stored: number | null }>(
      'ingest_body_lookup',
      env.DB,
      lookups.slice(i, i + INGEST_BATCH_SIZE)
    );
    results.forEach((result, offset) => {
      const row = result.results?.[0];
      if (row) existing.set(overCap[i + offset], row);
    });
  }

  const toWrite: number[] = [];
  for (const index of storable) {
    const row = existing.get(index);
    if (row && row.content_hash === entries[index].contentHash && row.body_stored === 1) {
      capped[index] = { ...capped[index], bodyStored: true };
    } else {
      toWrite.push(index);
    }
  }

  const writes: BodyWrite[] = toWrite.map((index) => ({
    feedUrl: entries[index].feedUrl,
    guid: entries[index].guid,
    content: entries[index].item.content as string,
    contentHash: entries[index].contentHash,
  }));
  const landed = await putItemBodies(env, writes);
  toWrite.forEach((index, i) => {
    if (landed[i]) capped[index] = { ...capped[index], bodyStored: true };
  });

  const stale = overCap
    .filter((index) => {
      const row = existing.get(index);
      return (
        row?.body_stored === 1 &&
        row.content_hash !== entries[index].contentHash &&
        !capped[index].bodyStored
      );
    })
    .map((index) => ({ feedUrl: entries[index].feedUrl, guid: entries[index].guid }));
  await deleteItemBodies(env, stale);
  return capped;
}

/**
 * The write itself, shared by the pushed-batch endpoint and the subscribe-time
 * pull-through in feeds-v2.ts. Idempotent: a re-pushed item with the same content
 * hash is a no-op, a changed one updates in place (seq unchanged → not
 * re-delivered to clients that already saw it). That makes the proxy's
 * at-least-once delivery safe.
 *
 * Throws on a D1 write failure so callers can surface a 5xx (which leaves the
 * pusher's outbox state untouched, so it retries).
 */
export async function ingestBatch(
  env: Env,
  feeds: IngestFeed[],
  items: IngestItem[]
): Promise<{ inserted: number; updated: number }> {
  const now = Math.floor(Date.now() / 1000);
  const statements: D1PreparedStatement[] = [];

  for (const feed of feeds) {
    if (!feed?.feedUrl) continue;
    statements.push(
      env.DB.prepare(
        `INSERT INTO feeds (feed_url, title, site_url, description, image_url, last_ingest_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(feed_url) DO UPDATE SET
           title          = COALESCE(excluded.title, feeds.title),
           site_url       = COALESCE(excluded.site_url, feeds.site_url),
           description    = COALESCE(excluded.description, feeds.description),
           image_url      = COALESCE(excluded.image_url, feeds.image_url),
           last_ingest_at = excluded.last_ingest_at`
      ).bind(
        feed.feedUrl,
        feed.title ?? null,
        feed.siteUrl ?? null,
        feed.description ?? null,
        feed.imageUrl ?? null,
        now
      )
    );
  }

  // Max seq before this batch: everything above it in the RETURNING rows below is
  // a fresh insert, everything at or below is an edit-in-place. Purely for the
  // response's counters — no correctness depends on it.
  const before = await env.DB.prepare('SELECT MAX(seq) AS max_seq FROM feed_items').first<{
    max_seq: number | null;
  }>();
  const maxSeqBefore = before?.max_seq ?? 0;

  const valid = items.filter(
    (entry) => entry?.feedUrl && entry.guid && entry.item && entry.contentHash
  );
  const storedItems = await storeOversizedBodies(env, valid);

  const touchedFeeds = new Set<string>();
  // Feed per item statement, by position in `statements`, so a fresh insert can
  // be traced back to its feed.
  const feedByStatement = new Map<number, string>();
  const feedsWithNewItems = new Set<string>();
  for (const [index, entry] of valid.entries()) {
    touchedFeeds.add(entry.feedUrl);
    feedByStatement.set(statements.length, entry.feedUrl);
    statements.push(
      env.DB.prepare(
        `INSERT INTO feed_items (feed_url, guid, item_json, published_at, first_seen_at, content_hash)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(feed_url, guid) DO UPDATE SET
           item_json    = excluded.item_json,
           content_hash = excluded.content_hash
         WHERE feed_items.content_hash <> excluded.content_hash
            -- Backfill: an unchanged item re-pushed after its body reached R2
            -- (a row archived before out-of-row storage existed). Edit-in-place,
            -- so its seq — and every client's copy — is untouched.
            OR (json_extract(excluded.item_json, '$.bodyStored') = 1
                AND json_extract(feed_items.item_json, '$.bodyStored') IS NOT 1)
            -- Same, for a truncated row archived before it kept a lead.
            OR (json_extract(excluded.item_json, '$.contentLead') IS NOT NULL
                AND json_extract(feed_items.item_json, '$.contentLead') IS NULL)
         RETURNING seq`
      ).bind(
        entry.feedUrl,
        entry.guid,
        JSON.stringify(storedItems[index]),
        entry.publishedAt ?? null,
        entry.firstSeenAt || Date.now(),
        entry.contentHash
      )
    );
  }

  let inserted = 0;
  let updated = 0;
  for (let i = 0; i < statements.length; i += INGEST_BATCH_SIZE) {
    // Timed: this is the write path the whole backfill runs through, and D1 is
    // shared with everything user-facing. `d1Ms` on this request's log line is
    // what says whether the drain rate is safe to raise (or must come down).
    const results = await timedBatch<{ seq: number }>(
      'ingest_items',
      env.DB,
      statements.slice(i, i + INGEST_BATCH_SIZE)
    );
    for (const [offset, result] of results.entries()) {
      for (const row of result.results ?? []) {
        if (row.seq > maxSeqBefore) {
          inserted++;
          const feedUrl = feedByStatement.get(i + offset);
          if (feedUrl) feedsWithNewItems.add(feedUrl);
        } else updated++;
      }
    }
  }

  await trimFeedsToSanityCap(env, [...touchedFeeds]);
  // A subscription made in the last day starts with only its newest few unread,
  // and this is where a new feed's back catalogue arrives (services/backlog-skip.ts).
  // Only feeds that gained items: an edit in place brings no back catalogue.
  // Best-effort, never fails the ingest.
  await skipBacklogForFeeds(env, [...feedsWithNewItems]);

  return { inserted, updated };
}

/**
 * The ONLY pruning that happens at ingest. Under the cap the OFFSET subquery
 * yields no row, so `seq <= NULL` matches nothing and the DELETE is a no-op
 * costing a bounded index scan — which is the expected case for every healthy
 * feed. `cap` is a parameter so tests can exercise the trim without writing
 * 5,000 rows.
 */
export async function trimFeedsToSanityCap(
  env: Env,
  feedUrls: string[],
  cap = SANITY_CAP
): Promise<void> {
  if (feedUrls.length === 0) return;
  const trims = feedUrls.map((feedUrl) =>
    env.DB.prepare(
      `DELETE FROM feed_items
         WHERE feed_url = ?1
           AND seq <= (SELECT seq FROM feed_items WHERE feed_url = ?1
                        ORDER BY seq DESC LIMIT 1 OFFSET ?2)
         RETURNING feed_url, guid,
                   (json_extract(item_json, '$.bodyStored') IS 1
                    OR json_extract(item_json, '$.contentTruncated') IS 1) AS may_have_body`
    ).bind(feedUrl, cap)
  );
  const orphaned: Array<{ feedUrl: string; guid: string }> = [];
  for (let i = 0; i < trims.length; i += INGEST_BATCH_SIZE) {
    // Separately labelled from the upserts: a feed churning GUIDs shows up as
    // trim time climbing while ingest time stays flat.
    const results = await timedBatch<{
      feed_url: string;
      guid: string;
      may_have_body: number;
    }>('ingest_trim', env.DB, trims.slice(i, i + INGEST_BATCH_SIZE));
    for (const result of results) {
      for (const row of result.results ?? []) {
        if (row.may_have_body === 1) orphaned.push({ feedUrl: row.feed_url, guid: row.guid });
      }
    }
  }
  // The trimmed rows' R2 bodies go with them. Any truncated row, not just a
  // stored one: a body left behind by a failed stale-delete goes here too.
  await deleteItemBodies(env, orphaned);
}

/**
 * Ingest a feed fetched straight from the proxy (the subscribe-time warm/ingest
 * and the pull-through in feeds-v2.ts). Hashes match what the crawler will push
 * later, so the first real push over these rows is a no-op rather than a phantom
 * edit.
 *
 * Order matters: a proxy feed is newest-first, and `seq` is assigned in insert
 * order, so we walk the array BACKWARDS — oldest first — exactly as the proxy's
 * own `writeFeedItems` does. Ingesting forward would give the newest item the
 * lowest seq, and since a re-push of an unchanged item is a no-op, that
 * inversion would never heal: every later per-feed cold start (`ORDER BY seq
 * DESC`) would serve the feed's OLDEST items, and the sanity-cap trim (deletes
 * the lowest seqs) would delete its newest.
 */
export async function ingestProxyFeed(
  env: Env,
  feedUrl: string,
  feed: {
    title?: string;
    description?: string;
    siteUrl?: string;
    imageUrl?: string;
    items: FeedItem[];
  }
): Promise<void> {
  const nowMs = Date.now();
  const oldestFirst = [...feed.items].reverse();
  const items: IngestItem[] = await Promise.all(
    oldestFirst.map(async (item) => {
      const publishedMs = new Date(item.publishedAt).getTime();
      return {
        feedUrl,
        guid: item.guid,
        item,
        publishedAt: Number.isNaN(publishedMs) ? null : publishedMs,
        firstSeenAt: nowMs,
        contentHash: await computeContentHash(item),
      };
    })
  );

  await ingestBatch(
    env,
    [
      {
        feedUrl,
        title: feed.title ?? null,
        siteUrl: feed.siteUrl ?? null,
        description: feed.description ?? null,
        imageUrl: feed.imageUrl ?? null,
      },
    ],
    items
  );
}

/**
 * Record that this environment's crawler just talked to us. Both internal
 * endpoints stamp it, so the signal survives a quiet period with no new items
 * (the crawl-set pull runs every 5 minutes regardless of what the feeds do).
 *
 * This is what makes "is ingest live here?" server-authoritative instead of
 * inferred from an empty archive: a Worker whose proxy has no INGEST_URL never
 * gets a stamp, so `/api/v2/timeline` reports `ingestActive: false` and clients
 * keep using the legacy batch path rather than committing a cursor against an
 * archive nothing is filling.
 */
export async function stampCrawlerHeartbeat(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(CRAWLER_HEARTBEAT_KEY, String(Math.floor(Date.now() / 1000)))
      .run();
  } catch (error) {
    // Observability only — never fail an ingest because the stamp didn't land.
    console.error('[ingest] Failed to stamp crawler heartbeat:', error);
  }
}

/**
 * Per-feed crawl health, as the crawler reports it. Unix SECONDS on this wire
 * (the proxy keeps milliseconds internally and converts on send); the timeline
 * converts back to milliseconds for the client.
 */
export interface FeedHealthReport {
  feedUrl: string;
  errorCount: number;
  lastError?: string | null;
  lastErrorAt?: number | null;
  nextRetryAt?: number | null;
  lastFetchAt?: number | null;
  // In the crawl set but going unfetched — starved, not failing. Independent of
  // `errorCount`, which can be 0 while this is true.
  crawlStale?: boolean;
}

// A report carries only the unhealthy feeds, so this is far above any plausible
// real number — an abuse guard, not a tuning knob.
const MAX_HEALTH_FEEDS = 2000;
// Error strings are rendered in a popover and matched against substrings; the
// crawler's messages are short, so anything longer is a runaway.
const MAX_HEALTH_ERROR_CHARS = 500;
// Feed URLs per recovery statement. Well under D1's per-statement bind limit,
// and the recovered set is normally a handful anyway.
const HEALTH_CLEAR_CHUNK = 50;

/**
 * A cheap fingerprint of the whole unhealthy set, used as the `feed_health_rev`
 * token. Clients echo the revision they last saw and the timeline re-sends the
 * health payload only when it differs, which keeps a steady-state poll at the
 * one query the architecture promises.
 *
 * Aggregates rather than a real hash: the partial index makes this a scan of the
 * handful of broken feeds, not of the archive. Two genuinely different sets can
 * alias only if they share a count, an error-count sum, and both timestamps — and
 * the cost of that is one poll showing yesterday's error, self-healing on the
 * next change.
 */
async function readFeedHealthRev(env: Env): Promise<string> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(error_count), 0) AS errors,
            COALESCE(MAX(last_error_at), 0) AS newest, COALESCE(MAX(next_retry_at), 0) AS retry
       FROM feeds WHERE error_count > 0`
  ).first<{ n: number; errors: number; newest: number; retry: number }>();
  return `${row?.n ?? 0}:${row?.errors ?? 0}:${row?.newest ?? 0}:${row?.retry ?? 0}`;
}

/**
 * Clear one feed's error state because we just fetched it successfully.
 *
 * The pull-through in `/api/v2/feeds/fetch` is the user's explicit "retry this
 * feed" action, and it is proof the feed works — but the crawler's next health
 * report is up to five minutes away, so without this the reader would keep
 * showing the error the user just cleared. Refreshes the revision so every other
 * client picks the recovery up too.
 */
export async function clearFeedHealth(env: Env, feedUrl: string): Promise<void> {
  try {
    const result = await env.DB.prepare(
      `UPDATE feeds
          SET error_count = 0, last_error = NULL, last_error_at = NULL, next_retry_at = NULL,
              crawl_stale = 0, last_fetch_at = ?
        WHERE feed_url = ? AND (error_count > 0 OR crawl_stale = 1)`
    )
      .bind(Math.floor(Date.now() / 1000), feedUrl)
      .run();
    if (!result.meta?.changes) return;

    await env.DB.prepare(
      `INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(FEED_HEALTH_REV_KEY, await readFeedHealthRev(env))
      .run();
  } catch (error) {
    // Health is observability, not the read itself — never fail a fetch over it.
    console.error('[ingest] Failed to clear feed health:', error);
  }
}

/**
 * POST /api/internal/feed-health
 *
 * The crawler's periodic report of every feed it currently considers broken.
 *
 * This is the timeline path's replacement for what the legacy batch response
 * carried inline: on `/api/v2/feeds/batch` a failing feed came back with
 * `status: 'error'` plus its error, count and retry time, which is what fed the
 * reader's per-feed error badge and popover. Reads no longer touch the proxy, and
 * a feed that fails to crawl pushes no items, so without this a broken feed is
 * indistinguishable from a quiet one and the user gets no signal at all.
 *
 * The payload is the COMPLETE unhealthy set, not a delta: recovery is inferred
 * from absence (see the sweep below), so a feed that starts working again clears
 * without the crawler having to say anything about it.
 */
export async function handleFeedHealth(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return badRequest('Method not allowed', 405);
  if (!isAuthorizedProxyRequest(request, env)) return unauthorized();

  const declaredLength = Number(request.headers.get('Content-Length') ?? '0');
  if (declaredLength > MAX_INGEST_BODY_BYTES) return badRequest('Payload too large', 413);

  let body: { feeds?: FeedHealthReport[] };
  try {
    body = await request.json();
  } catch {
    return badRequest('Invalid JSON body');
  }

  // A report entry means "something is wrong with this feed" — it is erroring,
  // or the crawler isn't reaching it, or both. An entry claiming neither is
  // noise and would keep the feed flagged forever.
  const reports = (Array.isArray(body.feeds) ? body.feeds : []).filter(
    (f) => f?.feedUrl && ((Number.isFinite(f.errorCount) && f.errorCount > 0) || f.crawlStale)
  );
  if (reports.length > MAX_HEALTH_FEEDS) return badRequest('Too many feeds');

  try {
    const before = await readFeedHealthRev(env);

    // Which feeds are flagged right now. Read BEFORE the upserts so the
    // difference against this report is exactly "was in trouble, isn't any more".
    // Small by construction (the partial index covers only flagged feeds), so the
    // chunked IN list below can never approach the bound-parameter limit.
    const flagged = await env.DB.prepare(
      `SELECT feed_url FROM feeds WHERE error_count > 0 OR crawl_stale = 1`
    ).all<{ feed_url: string }>();

    const stillTroubled = new Set(reports.map((r) => r.feedUrl));
    const recovered = flagged.results
      .map((r) => r.feed_url)
      .filter((url) => !stillTroubled.has(url));

    // A feed can be broken from its very first crawl, in which case it has never
    // been ingested and has no `feeds` row at all — so this inserts rather than
    // assuming one exists. Such a row carries health only (NULL title/site_url),
    // which the metadata backfill already skips.
    const upserts = reports.map((report) =>
      env.DB.prepare(
        `INSERT INTO feeds (feed_url, error_count, last_error, last_error_at, next_retry_at,
                            last_fetch_at, crawl_stale)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(feed_url) DO UPDATE SET
           error_count   = excluded.error_count,
           last_error    = excluded.last_error,
           last_error_at = excluded.last_error_at,
           next_retry_at = excluded.next_retry_at,
           last_fetch_at = COALESCE(excluded.last_fetch_at, feeds.last_fetch_at),
           crawl_stale   = excluded.crawl_stale`
      ).bind(
        report.feedUrl,
        Number.isFinite(report.errorCount) ? Math.max(report.errorCount, 0) : 0,
        report.lastError ? report.lastError.slice(0, MAX_HEALTH_ERROR_CHARS) : null,
        report.lastErrorAt ?? null,
        report.nextRetryAt ?? null,
        report.lastFetchAt ?? null,
        report.crawlStale ? 1 : 0
      )
    );
    for (let i = 0; i < upserts.length; i += INGEST_BATCH_SIZE) {
      await env.DB.batch(upserts.slice(i, i + INGEST_BATCH_SIZE));
    }

    // Recovery: a feed the crawler stopped listing is fine again. Absence is the
    // entire signal, which is why the report has to be the complete set.
    // Chunked well under D1's per-statement bind limit — the same limit a
    // subscription-sized IN list walked into once already.
    for (let i = 0; i < recovered.length; i += HEALTH_CLEAR_CHUNK) {
      const chunk = recovered.slice(i, i + HEALTH_CLEAR_CHUNK);
      await env.DB.prepare(
        `UPDATE feeds
            SET error_count = 0, last_error = NULL, last_error_at = NULL, next_retry_at = NULL,
                crawl_stale = 0
          WHERE feed_url IN (${chunk.map(() => '?').join(',')})`
      )
        .bind(...chunk)
        .run();
    }

    const after = await readFeedHealthRev(env);
    if (after !== before) {
      await env.DB.prepare(
        `INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, unixepoch())
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
        .bind(FEED_HEALTH_REV_KEY, after)
        .run();
    }

    await stampCrawlerHeartbeat(env);
    return new Response(JSON.stringify({ ok: true, unhealthy: reports.length, rev: after }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[ingest] Feed-health write error:', error);
    return new Response(JSON.stringify({ error: 'Feed health update failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * POST /api/internal/ingest
 *
 * Upsert a batch of feed metadata + items pushed by the crawler. Any 5xx leaves
 * the proxy's outbox state untouched — the idempotent upsert above makes
 * at-least-once delivery safe.
 */
export async function handleIngest(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return badRequest('Method not allowed', 405);
  if (!isAuthorizedProxyRequest(request, env)) return unauthorized();

  const declaredLength = Number(request.headers.get('Content-Length') ?? '0');
  if (declaredLength > MAX_INGEST_BODY_BYTES) {
    // The proxy retries this exact batch until it fits, so the whole push stalls
    // behind it; its own `ingest-push-failing` alert is the page, this is the
    // Worker-side trace (docs/RUNBOOK.md → ingest_push_failing).
    log.warn('ingest_payload_too_large', {
      bytes: declaredLength,
      limitBytes: MAX_INGEST_BODY_BYTES,
    });
    return badRequest('Payload too large', 413);
  }

  let body: { feeds?: IngestFeed[]; items?: IngestItem[] };
  try {
    body = await request.json();
  } catch {
    return badRequest('Invalid JSON body');
  }

  const feeds = Array.isArray(body.feeds) ? body.feeds : [];
  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length > MAX_INGEST_ITEMS) return badRequest('Too many items');

  try {
    const { inserted, updated } = await ingestBatch(env, feeds, items);
    await stampCrawlerHeartbeat(env);
    return new Response(JSON.stringify({ ok: true, inserted, updated }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('[ingest] D1 WRITE ERROR:', error);
    return new Response(JSON.stringify({ error: 'Ingest failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * How recently a subscriber must have used the app for their subscriptions to
 * count as crawl demand. `users.last_active_at` is stamped by
 * authenticated requests, at most every 10 minutes (updateUserActivity), so this is "opened the app within the
 * window", not any finer-grained read signal. `created_at` is the fallback for
 * accounts that predate their first stamped request.
 *
 * This gate exists because the crawl-set pull replaced read traffic as what
 * keeps a feed warm (see below), which silently changed "active feed" from
 * "somebody reads this" to "somebody is subscribed to this" and grew the prod
 * crawl set ~4x past what the crawler was sized for (2026-08-20 incident; see
 * feed-proxy/fly.toml). A returning dormant user is re-included by their first
 * authenticated request: the next 5-minutely pull re-registers their feeds,
 * which are then fresh within one warm cycle.
 */
export const CRAWL_ACTIVE_USER_WINDOW_SECONDS = 30 * 24 * 60 * 60;

/**
 * GET /api/internal/crawl-set
 *
 * The feeds this environment wants crawled. Replaces the proxy's request-driven
 * warmth: once clients stop reading through Fly, nothing stamps
 * `last_requested_at`, so every feed would silently age out of the warm loop.
 * The proxy polls this and stamps the rows itself.
 *
 * Scoped to feeds with at least one recently-active subscriber
 * (CRAWL_ACTIVE_USER_WINDOW_SECONDS), so crawl load tracks reading rather than
 * accumulated signups. Feeds that drop out of this set stop being stamped and
 * age out of the proxy's warm loop via its own WARM_ACTIVE_WINDOW.
 */
export async function handleCrawlSet(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') return badRequest('Method not allowed', 405);
  if (!isAuthorizedProxyRequest(request, env)) return unauthorized();

  // The crawl-set pull is the crawler's liveness signal (it runs every 5 minutes
  // whether or not any feed produced an item).
  await stampCrawlerHeartbeat(env);

  // Timed: this runs every 5 minutes forever and is the heaviest query on the
  // ingest path. `idx_subscriptions_cache_active_feed` (migration 0072) keeps the
  // subscription scan a covering index search; the activity gate adds one `users`
  // primary-key probe per subscription row on top of it, so `d1RowsRead` counts
  // both. The `d1Ms`/`d1RowsRead` fields on this request's log line are how you
  // confirm the shape held as the tables grow.
  const rows = await timedAll<{ feed_url: string; subscribers: number }>(
    'crawl_set',
    env.DB.prepare(
      `SELECT sc.feed_url, COUNT(*) AS subscribers
         FROM subscriptions_cache sc
         JOIN users u ON u.did = sc.user_did
        WHERE sc.active = 1
          AND sc.feed_url IS NOT NULL AND sc.feed_url <> ''
          AND ${rssSubscriptionPredicate('sc')}
          -- Newsletters arrive by email and Bluesky likes/bookmarks are pulled
          -- per reader; neither feed URL is fetchable.
          AND ${notLocalOnlySql('sc')}
          AND (u.last_active_at >= unixepoch() - ${CRAWL_ACTIVE_USER_WINDOW_SECONDS}
               OR u.created_at >= unixepoch() - ${CRAWL_ACTIVE_USER_WINDOW_SECONDS})
        GROUP BY sc.feed_url`
    )
  );

  const feeds = rows.results.map((row) => ({
    feedUrl: row.feed_url,
    subscribers: row.subscribers,
  }));

  return new Response(JSON.stringify({ feeds, count: feeds.length }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
