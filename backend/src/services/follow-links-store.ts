// From your follows: the D1 half. Refreshes a reader's link shares from their
// Following timeline and serves them grouped by article.
// See docs/plans/FOLLOWS_LINKS_PLAN.md; extraction rules live in follow-links.ts.

import type { Env, Session } from '../types';
import { createPDSClient } from './pds-client';
import {
  extractLinkShare,
  type LinkShare,
  type ShareKind,
  type TimelineItem,
} from './follow-links';
import { fetchPostLikeCounts } from './bsky-appview';
import { log } from '../utils/logger';

/** A refresh is due once the last one is this old. */
export const FOLLOW_LINKS_GATE_MS = 10 * 60 * 1000;
/** How long a share is kept, and the widest window the surface serves. */
export const FOLLOW_LINKS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Page caps. A first refresh walks back up to the retention window; a later one
 * only back to the high-water mark, which is usually a page or two. ~470ms a
 * page (Phase 0), so a full first walk is ~10s: fine under waitUntil.
 */
export const FIRST_REFRESH_MAX_PAGES = 20;
export const REFRESH_MAX_PAGES = 10;
const PAGE_SIZE = 100;
/**
 * One upsert per share, and D1 allows 1,000 queries plus subrequests per
 * invocation. A link-heavy timeline could otherwise spend it all; stop paging
 * once this many shares are written.
 */
export const MAX_SHARES_PER_REFRESH = 600;
/**
 * Like counts pick whose words a link's card quotes, so they're only worth
 * reading where there's a choice: a link two or more follows shared with words.
 * The timeline gives each post's count when it's first seen, usually minutes
 * old; a refresh then re-reads the stale ones (public appview getPosts, 25 a
 * call), up to this many.
 */
export const MAX_LIKE_CHECKS = 100;
/** How old a like count gets before a refresh reads it again. */
export const LIKES_STALE_MS = 60 * 60 * 1000;
/** Rows read to build the served list; enough for a heavy week. */
const SERVE_ROW_LIMIT = 3000;
/** Articles served per request. The list ends; that is part of the calm. */
export const SERVE_LINK_LIMIT = 60;
/** Articles per page of every link (readAllFollowLinks), and the most one page may ask for. */
export const ALL_LINKS_PAGE_SIZE = 50;
export const ALL_LINKS_MAX_PAGE_SIZE = 100;

/**
 * Stored as `last_error` when the PDS refused getTimeline for want of scope,
 * rather than failing to answer. Retrying won't help; granting again might (see
 * FOLLOWS_LINKS_SCOPES), so the route turns it into a permission ask.
 */
export const FOLLOW_LINKS_SCOPE_DENIED = 'scope_denied';

/** A 403 whose XRPC error (rsky: InsufficientScope; reference: "Missing required scope") names a scope. */
export function isScopeDenial(res: { status?: number; code?: string; error: string }): boolean {
  if (res.status !== 403) return false;
  return (
    res.code === 'InsufficientScope' ||
    res.code === 'ScopeMissingError' ||
    /\bscope\b/i.test(res.error)
  );
}

export type FollowLinksWindow = '24h' | '3d' | '7d';
export const FOLLOW_LINKS_WINDOWS: Record<FollowLinksWindow, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '3d': 3 * 24 * 60 * 60 * 1000,
  '7d': FOLLOW_LINKS_RETENTION_MS,
};

interface SyncRow {
  last_poll_at: number;
  newest_seen_at: number | null;
  complete: number;
  last_error: string | null;
  gap_cursor: string | null;
  gap_stop_at: number | null;
  gap_at: number | null;
}

const SYNC_COLUMNS =
  'last_poll_at, newest_seen_at, complete, last_error, gap_cursor, gap_stop_at, gap_at';

export interface FollowLinksSync {
  lastPollAt: number;
  complete: boolean;
  error: string | null;
  /** When the reader last opened follows links (follow-links-background.ts). */
  lastSeenAt?: number | null;
}

export interface FollowLinksSettings {
  /** Whether follows links show in Everything; null = never set, which reads as off. */
  inEverything: boolean | null;
  /** The river shows every link, newest first, instead of the week's most-shared. */
  allLinks: boolean;
}

export async function readFollowLinksSettings(env: Env, did: string): Promise<FollowLinksSettings> {
  const row = await env.DB.prepare(
    'SELECT in_everything, all_links FROM follow_link_sync WHERE user_did = ?'
  )
    .bind(did)
    .first<{ in_everything: number | null; all_links: number | null }>();
  return toSettings(row);
}

function toSettings(
  row: { in_everything: number | null; all_links: number | null } | null
): FollowLinksSettings {
  return {
    inEverything: row?.in_everything == null ? null : row.in_everything === 1,
    allLinks: row?.all_links === 1,
  };
}

/** Saves whichever settings are given; the others keep their value. Returns both as saved. */
export async function setFollowLinksSettings(
  env: Env,
  did: string,
  settings: { inEverything?: boolean; allLinks?: boolean }
): Promise<FollowLinksSettings> {
  const inEverything = settings.inEverything === undefined ? null : settings.inEverything ? 1 : 0;
  const allLinks = settings.allLinks === undefined ? null : settings.allLinks ? 1 : 0;
  const row = await env.DB.prepare(
    `INSERT INTO follow_link_sync (user_did, in_everything, all_links) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_did) DO UPDATE SET
       in_everything = COALESCE(?2, in_everything),
       all_links = COALESCE(?3, all_links)
     RETURNING in_everything, all_links`
  )
    .bind(did, inEverything, allLinks)
    .first<{ in_everything: number | null; all_links: number | null }>();
  return toSettings(row);
}

export async function readFollowLinksSync(env: Env, did: string): Promise<FollowLinksSync | null> {
  const row = await env.DB.prepare(
    'SELECT last_poll_at, newest_seen_at, complete, last_error, last_seen_at FROM follow_link_sync WHERE user_did = ?'
  )
    .bind(did)
    .first<SyncRow & { last_seen_at: number | null }>();
  if (!row) return null;
  return {
    lastPollAt: row.last_poll_at,
    complete: !!row.complete,
    error: row.last_error,
    lastSeenAt: row.last_seen_at,
  };
}

export function followLinksNeedRefresh(sync: FollowLinksSync | null, now: number): boolean {
  return !sync || now - sync.lastPollAt >= FOLLOW_LINKS_GATE_MS;
}

/** When a timeline item landed in the feed: the repost's time for a repost. */
function itemTime(item: TimelineItem): number | null {
  const at = item.reason?.indexedAt ?? item.post?.indexedAt;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export type RefreshResult =
  | { refreshed: false; reason: 'gated' | 'locked' }
  | { refreshed: true; pages: number; shares: number; reachedEnd: boolean; error?: string };

/** Pages and upserts left in this refresh, shared by the walks it makes. */
interface WalkBudget {
  pages: number;
  shares: number;
}

interface WalkResult {
  pages: number;
  written: number;
  /** Newest and oldest item times seen, or null if no page came back. */
  newest: number | null;
  oldest: number | null;
  /** Where to carry on from: the next page to fetch, or the one that failed. */
  cursor: string | undefined;
  /** The walk got down to `stopAt` (or the end of the timeline). */
  reachedStop: boolean;
  error?: string;
  /** The failure was the PDS refusing the call's scope. */
  scopeDenied?: boolean;
}

/**
 * Walk the timeline newest-first from `cursor` down to `stopAt`, upserting the
 * link shares on the way, until the budget runs out. Pages are written whole:
 * the share cap stops the walk before a page rather than part-way through one,
 * so `cursor` is always a clean place to resume.
 */
async function walkTimeline(
  env: Env,
  pds: ReturnType<typeof createPDSClient>,
  did: string,
  cursor: string | undefined,
  stopAt: number,
  budget: WalkBudget,
  now: number
): Promise<WalkResult> {
  const out: WalkResult = {
    pages: 0,
    written: 0,
    newest: null,
    oldest: null,
    cursor,
    reachedStop: false,
  };

  // A page carries at most PAGE_SIZE shares, so this never overshoots the cap.
  while (budget.pages > 0 && budget.shares >= PAGE_SIZE) {
    const res = await pds.getTimeline<TimelineItem>(out.cursor, PAGE_SIZE);
    if (!res.success) {
      out.error = res.error;
      if (isScopeDenial(res)) out.scopeDenied = true;
      break;
    }
    budget.pages--;
    out.pages++;
    const feed = res.data.feed ?? [];

    const shares: LinkShare[] = [];
    let pageOldest = Infinity;
    for (const item of feed) {
      const at = itemTime(item);
      if (at === null) continue;
      if (out.newest === null || at > out.newest) out.newest = at;
      if (out.oldest === null || at < out.oldest) out.oldest = at;
      pageOldest = Math.min(pageOldest, at);
      if (at < stopAt) continue;
      const share = extractLinkShare(item, did);
      if (share) shares.push(share);
    }

    if (shares.length > 0) {
      await env.DB.batch(shares.map((s) => upsertShare(env, did, s, now)));
      out.written += shares.length;
      budget.shares -= shares.length;
    }

    const next = res.data.cursor;
    if (!next || feed.length === 0 || pageOldest < stopAt) {
      out.reachedStop = true;
      break;
    }
    out.cursor = next;
  }
  return out;
}

/**
 * Pull new link shares from the reader's Following timeline into D1.
 *
 * Safe to run from `waitUntil` and from several requests at once: the claim is
 * a compare-and-set on `last_poll_at`, so only one caller walks.
 *
 * The walk goes newest-first down to the high-water mark (or, the first time,
 * the retention window). Nothing between the top of the timeline and where a
 * walk stopped is ever skipped:
 *  - An error leaves the high-water mark where it was, so the next refresh
 *    walks the same ground again (upserts make that harmless).
 *  - Running out of pages or shares first leaves a gap. Its cursor is saved,
 *    the high-water mark moves to the top (which is now covered), and later
 *    refreshes finish the gap once they have caught up on new posts. A second
 *    gap folds into the first: the one saved walk runs from the newer cursor
 *    down to the older stop, re-walking the covered ground in between.
 */
export async function refreshFollowLinks(
  env: Env,
  session: Session,
  opts: { force?: boolean; now?: number } = {}
): Promise<RefreshResult> {
  const did = session.did;
  const now = opts.now ?? Date.now();
  const existing = await env.DB.prepare(
    `SELECT ${SYNC_COLUMNS} FROM follow_link_sync WHERE user_did = ?`
  )
    .bind(did)
    .first<SyncRow>();

  if (
    existing &&
    !opts.force &&
    !followLinksNeedRefresh(
      { lastPollAt: existing.last_poll_at, complete: !!existing.complete, error: null },
      now
    )
  ) {
    return { refreshed: false, reason: 'gated' };
  }

  const claim = existing
    ? await env.DB.prepare(
        'UPDATE follow_link_sync SET last_poll_at = ? WHERE user_did = ? AND last_poll_at = ?'
      )
        .bind(now, did, existing.last_poll_at)
        .run()
    : await env.DB.prepare(
        'INSERT INTO follow_link_sync (user_did, last_poll_at) VALUES (?, ?) ON CONFLICT(user_did) DO NOTHING'
      )
        .bind(did, now)
        .run();
  if (!claim.meta.changes) return { refreshed: false, reason: 'locked' };

  const firstRun = !existing?.complete;
  const retentionCutoff = now - FOLLOW_LINKS_RETENTION_MS;
  const budget: WalkBudget = {
    pages: firstRun ? FIRST_REFRESH_MAX_PAGES : REFRESH_MAX_PAGES,
    shares: MAX_SHARES_PER_REFRESH,
  };
  const pds = createPDSClient(session);

  let newestSeen = existing?.newest_seen_at ?? null;
  // A saved gap whose walk has already passed its stop (or aged out of the
  // window) has nothing left to fetch.
  let gap =
    existing?.gap_cursor &&
    !(
      existing.gap_at !== null &&
      existing.gap_at < Math.max(existing.gap_stop_at ?? 0, retentionCutoff)
    )
      ? { cursor: existing.gap_cursor, stopAt: existing.gap_stop_at ?? 0, at: existing.gap_at }
      : null;

  // The top of the timeline, down to the high-water mark.
  const topStop = Math.max(newestSeen ?? 0, retentionCutoff);
  const top = await walkTimeline(env, pds, did, undefined, topStop, budget, now);
  let error = top.error;
  let scopeDenied = !!top.scopeDenied;
  if (!error && top.newest !== null) {
    if (!top.reachedStop) {
      gap = { cursor: top.cursor!, stopAt: gap?.stopAt ?? topStop, at: top.oldest };
    }
    newestSeen = Math.max(newestSeen ?? 0, top.newest);
  }

  // Then an older gap, with whatever budget is left.
  let gapWalk: WalkResult | null = null;
  if (!error && top.reachedStop && gap) {
    gapWalk = await walkTimeline(
      env,
      pds,
      did,
      gap.cursor,
      Math.max(gap.stopAt, retentionCutoff),
      budget,
      now
    );
    if (gapWalk.reachedStop) {
      gap = null;
    } else {
      // Keep what it covered, whether it ran out or hit an error.
      gap = { cursor: gapWalk.cursor!, stopAt: gap.stopAt, at: gapWalk.oldest ?? gap.at };
      error = gapWalk.error;
      scopeDenied = !!gapWalk.scopeDenied;
    }
  }

  const pages = top.pages + (gapWalk?.pages ?? 0);
  const written = top.written + (gapWalk?.written ?? 0);
  const reachedEnd = !error && top.reachedStop && gap === null;

  await env.DB.prepare(
    `UPDATE follow_link_sync
        SET newest_seen_at = ?1, gap_cursor = ?2, gap_stop_at = ?3, gap_at = ?4,
            complete = CASE WHEN ?5 THEN 1 ELSE complete END,
            last_error = ?6
      WHERE user_did = ?7`
  )
    .bind(
      newestSeen,
      gap?.cursor ?? null,
      gap?.stopAt ?? null,
      gap?.at ?? null,
      top.error ? 0 : 1,
      scopeDenied ? FOLLOW_LINKS_SCOPE_DENIED : (error ?? null),
      did
    )
    .run();

  // An adornment: a failure here leaves the counts as they were.
  let likesChecked = 0;
  try {
    likesChecked = await refreshShareLikes(env, did, now);
  } catch (e) {
    log.warn('follow_links_likes_failed', { did, error: String(e) });
  }

  if (error) {
    log.warn('follow_links_refresh_failed', { did, pages, written, error, scopeDenied });
  } else {
    log.info('follow_links_refreshed', {
      did,
      pages,
      written,
      reachedEnd,
      firstRun,
      likesChecked,
    });
  }
  return { refreshed: true, pages, shares: written, reachedEnd, ...(error ? { error } : {}) };
}

/**
 * Re-read stale like counts where they decide something: the worded shares of
 * links that two or more follows shared with words. Newest first, capped, so a
 * heavy week costs a few getPosts calls. Returns how many posts were asked about.
 */
export async function refreshShareLikes(env: Env, did: string, now: number): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT post_uri FROM follow_link_shares
      WHERE user_did = ?1 AND kind != 'repost' AND post_text IS NOT NULL AND shared_at >= ?2
        AND (likes_checked_at IS NULL OR likes_checked_at < ?3)
        AND url_normalized IN (
          SELECT url_normalized FROM follow_link_shares
           WHERE user_did = ?1 AND kind != 'repost' AND post_text IS NOT NULL AND shared_at >= ?2
           GROUP BY url_normalized HAVING COUNT(DISTINCT sharer_did) > 1)
      ORDER BY shared_at DESC
      LIMIT ?4`
  )
    .bind(did, now - FOLLOW_LINKS_RETENTION_MS, now - LIKES_STALE_MS, MAX_LIKE_CHECKS)
    .all<{ post_uri: string }>();
  const uris = rows.results.map((r) => r.post_uri);
  if (uris.length === 0) return 0;

  const counts = await fetchPostLikeCounts(uris);
  // Every uri asked about is marked checked, found or not, so a deleted post
  // isn't asked about again every refresh; its last count stands.
  await env.DB.batch(
    uris.map((uri) =>
      env.DB.prepare(
        `UPDATE follow_link_shares
            SET like_count = COALESCE(?1, like_count), likes_checked_at = ?2
          WHERE user_did = ?3 AND post_uri = ?4`
      ).bind(counts.get(uri) ?? null, now, did, uri)
    )
  );
  return uris.length;
}

function upsertShare(env: Env, did: string, s: LinkShare, now: number) {
  const sharedAt = Date.parse(s.sharedAt);
  return env.DB.prepare(
    `INSERT INTO follow_link_shares
       (user_did, post_uri, sharer_did, kind, url, url_normalized, post_text,
        card_title, card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar, shared_at,
        like_count, likes_checked_at, first_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_did, post_uri, sharer_did) DO UPDATE SET
       like_count = COALESCE(excluded.like_count, like_count),
       likes_checked_at = COALESCE(excluded.likes_checked_at, likes_checked_at),
       post_text = excluded.post_text,
       card_title = COALESCE(excluded.card_title, card_title),
       card_description = COALESCE(excluded.card_description, card_description),
       card_thumb = COALESCE(excluded.card_thumb, card_thumb),
       sharer_handle = excluded.sharer_handle,
       sharer_name = excluded.sharer_name,
       sharer_avatar = excluded.sharer_avatar`
  ).bind(
    did,
    s.postUri,
    s.sharer.did,
    s.kind,
    s.url,
    s.urlNormalized,
    s.text,
    s.card?.title ?? null,
    s.card?.description ?? null,
    s.card?.thumb ?? null,
    s.sharer.handle ?? null,
    s.sharer.displayName ?? null,
    s.sharer.avatar ?? null,
    Number.isFinite(sharedAt) ? sharedAt : Date.now(),
    s.likeCount,
    s.likeCount === null ? null : now,
    // When the row was written, not when the refresh started: the saved-search
    // matcher walks new shares by it, a little behind the clock.
    Date.now()
  );
}

// ---------------------------------------------------------------------------
// Serving

interface ShareRow {
  post_uri: string;
  sharer_did: string;
  kind: ShareKind;
  url: string;
  url_normalized: string;
  post_text: string | null;
  card_title: string | null;
  card_description: string | null;
  card_thumb: string | null;
  sharer_handle: string | null;
  sharer_name: string | null;
  sharer_avatar: string | null;
  shared_at: number;
  like_count: number | null;
}

export interface FollowLinkSharer {
  did: string;
  handle: string | null;
  name: string | null;
  avatar: string | null;
  kind: ShareKind;
  postUri: string;
  text: string | null;
  sharedAt: number;
  /** Likes on their post, as last read; null for a repost or when unknown. */
  likeCount: number | null;
}

export interface FollowLink {
  /** The link to open: the posted URL behind the best card, tracking and all. */
  url: string;
  urlNormalized: string;
  /** Host, for the byline and as the title of last resort. */
  site: string;
  title: string | null;
  description: string | null;
  thumb: string | null;
  sharers: FollowLinkSharer[];
  sharerCount: number;
  firstSharedAt: number;
  lastSharedAt: number;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Group rows (newest first) into one entry per article, ranked by how many
 * distinct people shared it, then by the latest share; or, with `byRecency`, by
 * first share, newest first, the order the river shows them in. Pure, for testing.
 *
 * Each sharer appears once per article, at their latest share of it. The card
 * is the freshest share that has one, since a bare-facet share has none and
 * another follow's post of the same link usually does.
 */
export function groupFollowLinks(
  rows: ShareRow[],
  limit = SERVE_LINK_LIMIT,
  byRecency = false
): FollowLink[] {
  const byUrl = new Map<string, { rows: ShareRow[]; sharers: Map<string, ShareRow> }>();
  for (const row of rows) {
    let group = byUrl.get(row.url_normalized);
    if (!group) {
      group = { rows: [], sharers: new Map() };
      byUrl.set(row.url_normalized, group);
    }
    group.rows.push(row);
    const prior = group.sharers.get(row.sharer_did);
    if (!prior || row.shared_at > prior.shared_at) group.sharers.set(row.sharer_did, row);
  }

  const links: FollowLink[] = [];
  for (const [urlNormalized, group] of byUrl) {
    const byTime = [...group.rows].sort((a, b) => b.shared_at - a.shared_at);
    const carded = byTime.find((r) => r.card_title) ?? byTime[0];
    const sharers = [...group.sharers.values()]
      .sort((a, b) => b.shared_at - a.shared_at)
      .map((r) => ({
        did: r.sharer_did,
        handle: r.sharer_handle,
        name: r.sharer_name,
        avatar: r.sharer_avatar,
        kind: r.kind,
        postUri: r.post_uri,
        text: r.post_text,
        sharedAt: r.shared_at,
        likeCount: r.like_count ?? null,
      }));
    links.push({
      url: carded.url,
      urlNormalized,
      site: hostOf(urlNormalized),
      title: carded.card_title,
      description: carded.card_description,
      thumb: carded.card_thumb,
      sharers,
      sharerCount: sharers.length,
      firstSharedAt: byTime[byTime.length - 1].shared_at,
      lastSharedAt: byTime[0].shared_at,
    });
  }

  links.sort(
    byRecency
      ? (a, b) => compareByFirstShare(b, a)
      : (a, b) => b.sharerCount - a.sharerCount || b.lastSharedAt - a.lastSharedAt
  );
  return links.slice(0, limit);
}

/** The week's most-shared links, capped: Home's lane and the default river. */
export async function readFollowLinks(
  env: Env,
  did: string,
  window: FollowLinksWindow,
  now = Date.now()
): Promise<FollowLink[]> {
  const since = now - FOLLOW_LINKS_WINDOWS[window];
  const rows = await env.DB.prepare(
    `SELECT post_uri, sharer_did, kind, url, url_normalized, post_text, card_title,
            card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar, shared_at, like_count
       FROM follow_link_shares
      WHERE user_did = ? AND shared_at >= ?
      ORDER BY shared_at DESC
      LIMIT ?`
  )
    .bind(did, since, SERVE_ROW_LIMIT)
    .all<ShareRow>();
  return groupFollowLinks(rows.results);
}

/** Oldest-to-newest by first share, the URL breaking a tie: the order pages walk in reverse. */
function compareByFirstShare(
  a: { firstSharedAt: number; urlNormalized: string },
  b: { firstSharedAt: number; urlNormalized: string }
): number {
  return a.firstSharedAt - b.firstSharedAt || compareCodePoints(a.urlNormalized, b.urlNormalized);
}

/**
 * Strings in code point order, which is UTF-8 byte order: what SQLite's BINARY
 * collation sorts the keyset by. JS `<` compares UTF-16 units, which disagrees
 * once a string holds a character past U+FFFF.
 */
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return codePointRank(x) - codePointRank(y);
  }
  return a.length - b.length;
}

/** Surrogates (U+D800–DFFF) above the rest of the BMP, as their code points sort. */
function codePointRank(unit: number): number {
  return unit < 0xd800 ? unit : unit < 0xe000 ? unit + 0x2000 : unit - 0x800;
}

/**
 * Where a page of every link ends: the last link's first share and URL, and
 * where the walk's window starts. Opaque to the client. The window start is
 * fixed by the first page and carried along: recomputed per request, a link
 * whose oldest share aged out between pages would jump to a later first share,
 * above the cursor, and never be served.
 */
export interface AllLinksCursor {
  since: number;
  firstSharedAt: number;
  urlNormalized: string;
}

export function encodeAllLinksCursor(c: AllLinksCursor): string {
  return `${c.since}~${c.firstSharedAt}~${c.urlNormalized}`;
}

export function decodeAllLinksCursor(raw: string): AllLinksCursor | null {
  const m = /^(\d+)~(\d+)~(.+)$/s.exec(raw);
  if (!m) return null;
  const since = Number(m[1]);
  const firstSharedAt = Number(m[2]);
  if (!Number.isSafeInteger(since) || !Number.isSafeInteger(firstSharedAt)) return null;
  return { since, firstSharedAt, urlNormalized: m[3] };
}

/**
 * Every link in the window, newest by first share, a page at a time. The page
 * is picked in SQL (one row per URL, keyset on first share then URL, so new
 * links arriving at the top don't shift later pages), then only its rows are
 * read and grouped. `nextCursor` is null on the last page.
 */
export async function readAllFollowLinks(
  env: Env,
  did: string,
  window: FollowLinksWindow,
  options: { cursor?: AllLinksCursor | null; limit?: number; now?: number } = {}
): Promise<{ links: FollowLink[]; nextCursor: string | null }> {
  const now = options.now ?? Date.now();
  const limit = Math.min(
    Math.max(options.limit ?? ALL_LINKS_PAGE_SIZE, 1),
    ALL_LINKS_MAX_PAGE_SIZE
  );
  const cursor = options.cursor ?? null;
  const since = cursor?.since ?? now - FOLLOW_LINKS_WINDOWS[window];

  // One more than the page, to know whether another follows.
  const page = await env.DB.prepare(
    `SELECT url_normalized, MIN(shared_at) AS first_shared_at
       FROM follow_link_shares
      WHERE user_did = ?1 AND shared_at >= ?2
      GROUP BY url_normalized
     HAVING ?3 IS NULL OR first_shared_at < ?3 OR (first_shared_at = ?3 AND url_normalized < ?4)
      ORDER BY first_shared_at DESC, url_normalized DESC
      LIMIT ?5`
  )
    .bind(did, since, cursor?.firstSharedAt ?? null, cursor?.urlNormalized ?? null, limit + 1)
    .all<{ url_normalized: string; first_shared_at: number }>();
  const picked = page.results.slice(0, limit);
  if (picked.length === 0) return { links: [], nextCursor: null };

  const rows = await env.DB.prepare(
    `SELECT post_uri, sharer_did, kind, url, url_normalized, post_text, card_title,
            card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar, shared_at, like_count
       FROM follow_link_shares
      WHERE user_did = ?1 AND shared_at >= ?2
        AND url_normalized IN (SELECT value FROM json_each(?3))
      ORDER BY shared_at DESC`
  )
    .bind(did, since, JSON.stringify(picked.map((p) => p.url_normalized)))
    .all<ShareRow>();
  const links = groupFollowLinks(rows.results, limit, true);

  const last = picked[picked.length - 1];
  const nextCursor =
    page.results.length > limit
      ? encodeAllLinksCursor({
          since,
          firstSharedAt: last.first_shared_at,
          urlNormalized: last.url_normalized,
        })
      : null;
  return { links, nextCursor };
}

/**
 * Who among the reader's follows shared this one article, newest first, across
 * the whole retention window. Feeds the "People you follow" group in the
 * reader's Discussion panel, for any article however it was opened.
 */
export async function readFollowLinkSharers(
  env: Env,
  did: string,
  urlNormalized: string,
  now = Date.now()
): Promise<FollowLinkSharer[]> {
  const rows = await env.DB.prepare(
    `SELECT post_uri, sharer_did, kind, url, url_normalized, post_text, card_title,
            card_description, card_thumb, sharer_handle, sharer_name, sharer_avatar, shared_at, like_count
       FROM follow_link_shares
      WHERE user_did = ? AND url_normalized = ? AND shared_at >= ?
      ORDER BY shared_at DESC`
  )
    .bind(did, urlNormalized, now - FOLLOW_LINKS_RETENTION_MS)
    .all<ShareRow>();
  const [link] = groupFollowLinks(rows.results, 1);
  return link?.sharers ?? [];
}

/** Hourly cron: drop shares past retention. */
export async function purgeFollowLinks(env: Env, now = Date.now()): Promise<number> {
  const res = await env.DB.prepare('DELETE FROM follow_link_shares WHERE shared_at < ?')
    .bind(now - FOLLOW_LINKS_RETENTION_MS)
    .run();
  return res.meta?.changes ?? 0;
}
