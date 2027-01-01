import { Hono } from 'hono';
import { Database } from 'bun:sqlite';
import { Defuddle } from 'defuddle/node';
import { parseFeed } from './feed-parser';
import type { ParsedFeed, FeedItem } from './types';
import {
  fetchDocumentsForAuthor,
  fetchSingleDocument,
  filterByPublication,
  digestScope,
  isValidDid,
  MAX_DOCUMENTS_PER_AUTHOR,
  type ProxyDocument,
  type ArticlePageMeta,
} from './standard-site';
import type { FirehoseStatus } from './jetstream';
import { getSocialContext, type SocialContext, type SocialContextQuery } from './constellation';
import { getLinkblogRegistry } from './linkblog-registry';
import { getConstellationStats } from './constellation-client';
import { readCachedMentions, enrichMentions } from './mentions';
import { createPageTitles, initPageTitles, PAGE_TITLES_MAX_URLS } from './page-titles';
import {
  getMentionLaneItems,
  MentionLaneUnavailableError,
  resolveProfile,
  type MentionLaneEntry,
  type MentionLaneItemsResult,
} from './mention-lane';
import { getMarginHighlights } from './margin-highlights';
import type { LaneId } from './lanes';
import type { LinkSembleConnections, SembleContextWire } from './semble-client';
import { normalizeArticleUrl } from './url-normalize';
import { Semaphore, OverloadError } from './semaphore';
import { safeFetch } from './ssrf-guard';
import type { RobotsPolicy } from './robots';
import { parseYouTubeFeedUrl, type YouTubeFeedSource } from './youtube-api';
import { signRequestHeaders, signedDirectory, type WebBotAuth } from './web-bot-auth';
import { reportError, VERSION } from './instrument';
import { siteSourceHtml } from './site-sources';
import { isBskyPostUrl } from './bsky-thread';
import { doiFromMetaTags } from './citation-ids';
import {
  isDeclaredEpub,
  isDeclaredPdf,
  isEpub,
  isEpubResponse,
  isPdf,
  PdfUnreadableError,
  type PdfExtractor,
} from './pdf-extract';

export interface AppConfig {
  proxySecret?: string;
  cacheTtlMs: number;
  staleTtlMs: number;
  defaultLimit: number;
  // Max time a single feed/author may block a batch on an inline upstream fetch
  // before we serve stale (or nothing) and let the fetch finish in the
  // background. Optional; defaults to BATCH_INLINE_FETCH_BUDGET_MS in createApp.
  batchInlineFetchBudgetMs?: number;
  // How long a firehose-covered author may go without a full PDS re-list. The
  // stream keeps the cache current for anything written while we were watching;
  // this floor is what recovers the rest. Optional; defaults to
  // FIREHOSE_RELIST_MS in createApp.
  firehoseRelistMs?: number;
  /** Reads one page's metadata for /page-titles; tests swap it for a stub. */
  fetchArticlePage?: (url: string) => Promise<{ meta: ArticlePageMeta | null }>;
  // Self-warming loop (optional; defaults applied in createApp).
  // Refresh any cached feed older than this so user requests always land in the
  // fresh window (a HIT) instead of triggering a blocking upstream fetch.
  warmRefreshThresholdMs?: number;
  // Only warm feeds requested by a client within this window, so abandoned feeds
  // age out of the working set (and eventually get cleaned up) instead of being
  // polled forever.
  warmActiveWindowMs?: number;
  // Max feeds to refresh per warm tick (bounds work regardless of cache size).
  warmBatchCap?: number;
  // Max concurrent upstream fetches during a warm tick.
  warmConcurrency?: number;
  // How often a warm tick fires. Passed in only so the warmer can report its own
  // crawl cycle in terms an operator can act on; the timer itself lives in
  // index.ts. Optional; defaults to WARM_INTERVAL_MS in createApp.
  warmIntervalMs?: number;
  // Crawl cycle we are willing to accept — how long a full pass over the active
  // feed set may take before it is worth telling someone. NOT a target the warmer
  // tries to hit; it is purely the threshold for the warning.
  //
  // Post-D1-timeline this is the number that matters, replacing "how many feeds
  // are inside the 300s fresh window". Reads are served from D1 and never touch
  // this proxy, so a feed falling out of the fresh window costs nobody a blocking
  // fetch — it only means newly published items reach readers up to one cycle
  // late. Optional; defaults to DEFAULT_WARM_TARGET_CYCLE_MS.
  warmTargetCycleMs?: number;
  // Pre-warm Phase 5 mention counts for a refreshed feed's items (extra
  // Constellation load). Off by default; enabled in production via index.ts.
  warmMentionsEnabled?: boolean;
  // Max concurrent /extract fetch+DOM-build operations (the proxy's heaviest,
  // most memory-hungry request). Excess callers queue up to extractQueueMax, then
  // are shed with a 503 rather than risking OOM on the single machine.
  extractConcurrency?: number;
  extractQueueMax?: number;
  // Of those, how many a BACKGROUND /extract may take (a backfill of imported
  // saves, `background: true`), and how many may wait for one. Background work
  // holds one of these before it queues for a main permit, so it never takes
  // more than this many of the main ones, and with these full it is shed at
  // once — the reader's own saves keep the rest of the capacity.
  extractBackgroundConcurrency?: number;
  extractBackgroundQueueMax?: number;
  // Max concurrent DEMAND-DRIVEN feed fetches (batch inline misses and the
  // background refreshes a STALE read fires). Unset = unbounded, which is the
  // historical behaviour.
  //
  // Why this exists: per-URL coalescing dedupes the same feed, but nothing caps
  // how many DISTINCT feeds are fetched at once. One batch request carries up to
  // 50 feeds and fans out with Promise.all, so a few readers polling a mostly
  // stale cache can put hundreds of upstream fetches in flight. The warm loop was
  // implicitly acting as the governor here (warmConcurrency); pausing it removes
  // that, which is exactly when this is worth turning on.
  //
  // Does NOT apply to the warm loop (which has warmConcurrency) or to the
  // single-feed inline fetch (one per request, and the "retry this feed" action
  // is expected to block).
  feedFetchConcurrency?: number;
  feedFetchQueueMax?: number;
  // Live status of the Jetstream document firehose. When it's healthy and
  // watching an author, the /documents serve path trusts the cache regardless of
  // age (the stream keeps it current) instead of triggering an age-based re-list.
  // Defaults to "unhealthy / nothing subscribed" so behavior is unchanged when
  // the firehose isn't wired in.
  getFirehoseStatus?: () => FirehoseStatus;
  // Whether this proxy pushes its item log into a paired Worker's D1 (INGEST_URL
  // is set). Reported by /stats; the loops themselves live in index.ts.
  ingestEnabled?: boolean;
  // Parses a PDF /extract fetched: the pdf-extractor Worker in production
  // (remotePdfExtractor). Unset = PDFs are reported as unsupported, which is what
  // a dev proxy without PDF_EXTRACTOR_URL gets.
  extractPdf?: PdfExtractor;
  // robots.txt policy for the crawl path (fetchParseAndCache). Unset = the crawl
  // ignores robots.txt — the historical behaviour, and what unit tests get.
  // index.ts wires a RobotsPolicy in unless ROBOTS_ENABLED=false. See robots.ts
  // for scope (crawl only; /extract and /discover are user-initiated and exempt).
  robots?: RobotsPolicy | null;
  // The crawler's Web Bot Auth identity (web-bot-auth.ts). Set ⇒ every honest-UA
  // upstream fetch is signed and GET /http-message-signatures-directory serves
  // the public key. Unset ⇒ unsigned (local/dev, or before the key is provisioned).
  webBotAuth?: WebBotAuth | null;
  // YouTube feeds via the Data API (youtube-api.ts). Set ⇒ youtube.com/feeds
  // URLs are answered by the API instead of fetched, since YouTube 404s those
  // to datacenter IPs. Unset ⇒ fetched directly like any feed. index.ts wires
  // one in when YOUTUBE_API_KEY is set.
  youtube?: YouTubeFeedSource | null;
}

export interface CacheRow {
  url_hash: string;
  url: string;
  parsed_json: string;
  parser_version: number;
  parser_upgrade_attempted_version: number;
  etag: string | null;
  last_modified: string | null;
  cached_at: number;
  fetched_at: number;
  error_count: number;
  last_error: string | null;
  last_error_at: number | null;
  next_retry_at: number | null;
  last_requested_at: number | null;
  /** SHA-256 of the last successfully parsed raw body. NULL on rows written
   *  before the column existed — those take the full parse path once, which
   *  populates it. Drives the no-change fast path in fetchParseAndCache. */
  body_hash: string | null;
}

/**
 * What fetchParseAndCache needs from the existing cache row. `parsed_json` is
 * optional: the warm loop passes a row WITHOUT the blob (and wantParsed=false),
 * because reading + JSON.parsing a whole serialised feed per refresh, only to
 * discard it, was most of the warm loop's steady-state CPU. Serve paths pass a
 * full CacheRow, which satisfies this shape.
 */
export type CachedFeedState = Omit<CacheRow, 'parsed_json'> & { parsed_json?: string };

interface FilterResult {
  items: FeedItem[];
  filter: 'MATCHED' | 'FULL' | 'LIMITED' | 'NONE';
  matchedGuid?: string;
}

// Cache row for an author's resolved standard.site documents. Mirrors `cache`'s
// freshness/backoff columns so documents reuse the same TTL / stale-while-
// revalidate / circuit-breaker machinery, keyed by the author DID.
export interface DocumentCacheRow {
  did: string;
  documents_json: string;
  cached_at: number;
  fetched_at: number;
  error_count: number;
  last_error: string | null;
  last_error_at: number | null;
  next_retry_at: number | null;
  last_requested_at: number | null;
  /** Last full re-list from the author's PDS; NULL on rows written before the
   *  column existed. Unlike `fetched_at`, a firehose splice does not bump it. */
  listed_at: number | null;
}

interface DocumentRequestEntry {
  did: string;
  siteUri?: string;
  // The per-scope content digest the client last saw. When it matches the proxy's
  // freshly-computed digest, the scope is unchanged and the response is bodyless.
  since_digest?: string;
  // Legacy incremental-trim field. The current client sends `since_digest`
  // instead; kept accepted-but-ignored so an un-upgraded client (which sends
  // neither) still receives the full blob. Retire once nothing sends it.
  since_uris?: string[];
}

// Outcome of feed discovery, shared between concurrent callers (coalesced) and
// mapped to an HTTP response by the route. A clean upstream block is its own kind
// so the route can answer 200 (the proxy worked; the site refused us) rather than
// 502 (our gateway failed).
type DiscoverResult =
  | { kind: 'ok'; feeds: string[]; standardSites: string[] }
  | { kind: 'blocked'; error: string }
  | { kind: 'error'; error: string };

// Our fetcher identity, sent on EVERY upstream fetch — there is no other one.
// Some CDN bot managers (Akamai on cbc.ca, verified) gate on the UA's *shape*: a
// parenthetical, an embedded URL, or the token "bot" all read as non-browser and
// get a 403. We used to retry those with a spoofed Chrome UA; that was removed
// (2026-09) because it is exactly the "evading website owner preferences" that
// costs a crawler its Verified Bot standing, and the browser extension is the
// honest path for a page a reader wants that a site won't serve to us. What
// makes the honest identity *recognisable* instead of merely honest is the Web
// Bot Auth signature every fetch now carries (web-bot-auth.ts); as more
// verifiers adopt the standard, more of these 403s go away on their own.
export const HONEST_UA = 'Skyreader/1.0 (+https://skyreader.app)';

const FETCH_HEADERS = {
  'User-Agent': HONEST_UA,
  Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'gzip, deflate',
  'Cache-Control': 'no-cache',
  Connection: 'keep-alive',
};

export function hashUrl(url: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(url);
  return hasher.digest('hex').slice(0, 16);
}

// Fingerprint of a feed's raw response body, stored as cache.body_hash. Full
// digest (unlike hashUrl's truncation): this decides whether to skip a parse,
// so collisions must stay cryptographically improbable.
export function hashFeedBody(content: string): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(content);
  return hasher.digest('hex');
}

// ---------------------------------------------------------------------------
// Hot periodic scans, exported so tests can pin their EXPLAIN QUERY PLAN to the
// covering indexes below. These run every tick/interval against whole tables
// whose rows carry multi-hundred-KB blobs; if a plan regresses to touching row
// pages the box goes disk-bound — sustained ~1.3 GB/min of reads and an
// event-loop starved on synchronous SQLite (the 2026-08-21 iowait incident).
// Every column these queries touch must stay inside their covering index.
// ---------------------------------------------------------------------------

/** Warm loop due-scan (every WARM_INTERVAL): covered by idx_cache_warm. */
export const WARM_DUE_FEEDS_SQL = `SELECT url_hash, url FROM cache
				WHERE (
						(parser_version <> ? AND parser_upgrade_attempted_version <> ?)
						OR (fetched_at < ? AND (next_retry_at IS NULL OR next_retry_at < ?))
					)
					AND last_requested_at IS NOT NULL
					AND last_requested_at > ?
				ORDER BY fetched_at ASC
				LIMIT ?`;

/**
 * Crawl-cycle stat behind /stats and the saturation warning: idx_cache_warm.
 *
 * Healthy feeds only (`next_retry_at IS NULL`). A failed fetch never moves
 * `fetched_at`, so a feed that has been broken for a month carries a month-old
 * stamp; letting it in the moment its backoff lapses made the cycle read as a
 * month for the minute it waited to be retried. Broken feeds are counted by the
 * error stats instead. (A YouTube Data API feed parks its next refresh in
 * `next_retry_at` after a success, so it sits out too: its cadence is the quota's.)
 */
export const CRAWL_CYCLE_SQL = `SELECT MIN(fetched_at) AS oldest, COUNT(*) AS active
				   FROM cache
				  WHERE last_requested_at IS NOT NULL
				    AND last_requested_at > ?
				    AND fetched_at > 0
				    AND next_retry_at IS NULL`;

/** Document warm due-scan: covered by idx_document_cache_warm. */
export const WARM_DUE_DOCUMENTS_SQL = `SELECT did FROM document_cache
				WHERE fetched_at < ?
					AND (next_retry_at IS NULL OR next_retry_at < ?)
					AND last_requested_at IS NOT NULL
					AND last_requested_at > ?
				ORDER BY fetched_at ASC
				LIMIT ?`;

/**
 * The /stats document counts: covered by idx_document_cache_active.
 *
 * Exported so query-plans.test.ts pins the plans against the queries /stats
 * actually runs. These filter past last_requested_at onto columns a narrower
 * index doesn't carry, and document_cache rows hold documents_json blobs — off
 * the covering index, a COUNT here reads hundreds of MB of row pages.
 */
/**
 * The /stats parked-feed count (errors.permanent): covered by idx_cache_parked.
 * A failed fetch leaves the feed's last good parsed_json in place, so reading
 * these columns off the row would page in every broken feed's blob each call.
 */
export const STATS_PARKED_SQL = `SELECT COUNT(*) as count FROM cache
				  WHERE error_count > 0 AND next_retry_at - last_error_at >= ?`;

export const STATS_DOCUMENTS_ACTIVE_SQL = `SELECT COUNT(*) as count FROM document_cache
				  WHERE last_requested_at > ?`;

export const STATS_DOCUMENTS_FROZEN_SQL = `SELECT COUNT(*) as count FROM document_cache
				  WHERE last_requested_at > ? AND listed_at > 0 AND listed_at < ?`;

export const STATS_DOCUMENTS_BACKOFF_SQL = `SELECT COUNT(*) as count FROM document_cache
				  WHERE last_requested_at > ? AND error_count > 0 AND next_retry_at > ?`;

/**
 * The /stats outbox backlog. Same shape as ingest-push.ts's DIRTY_COUNT_SQL,
 * inlined because importing it here would be circular (that module imports
 * hashUrl/itemContentHash from this one) — pinned in query-plans.test.ts so the
 * copy can't drift off its plan.
 *
 * This walks the whole item log, which is inherent: a row is dirty when it has
 * no push_state or a stale hash, so "is anything pending" can't be answered
 * without the scan. It stays cheap only while fi rides idx_feed_items_push and
 * both joins resolve through covering indexes / the rowid. Don't add an index
 * on push_state to "help" it — a covering (seq, pushed_hash) index flips the
 * planner to lead with cache and costs 10x (measured: 31ms -> 320ms).
 */
export const STATS_PENDING_PUSH_SQL = `SELECT COUNT(*) AS count
				   FROM feed_items fi
				   JOIN cache c ON c.url_hash = fi.url_hash
				   LEFT JOIN push_state ps ON ps.seq = fi.seq
				  WHERE ps.seq IS NULL OR ps.pushed_hash <> COALESCE(fi.content_hash, '')`;

export type ErrorType = 'transient' | 'permanent' | 'recoverable';

export function classifyError(status: number): ErrorType {
  if ([429, 500, 502, 503, 504].includes(status)) return 'transient';
  if ([401, 403, 404, 410].includes(status)) return 'permanent';
  return 'recoverable';
}

// A bare 403 from the target site means the server is explicitly refusing our
// automated fetcher — bot filters / CDNs like Cloudflare and Akamai answer 403
// to clients they don't recognize. This is a property of the *target site*, not
// a failure of our proxy, so we label it distinctly instead of folding it into
// a generic gateway error.
export function isBlockedStatus(status: number): boolean {
  return status === 403;
}

// Canonical phrase used in every "blocked" message so downstream layers can
// recognize the condition by substring without threading a flag through every
// cache row. Keep it stable if you reword the surrounding text.
export const BLOCKED_MESSAGE_MARKER = 'blocking automated access';

export function describeFetchFailure(
  status: number,
  url: string
): { error: string; blocked: boolean } {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    host = url;
  }
  if (isBlockedStatus(status)) {
    return {
      error: `${host} is ${BLOCKED_MESSAGE_MARKER} (HTTP ${status}). The site likely uses a bot filter or CDN (e.g. Cloudflare, Akamai) that rejects non-browser clients.`,
      blocked: true,
    };
  }
  return { error: `Failed to fetch ${host}: HTTP ${status}`, blocked: false };
}

// robots.txt said no. Carries the same marker as a 403 block so the reader UI
// ("Blocked by site") and the admin feed-health view treat it alike — from the
// reader's side both are "this site doesn't want automated fetching".
export function describeRobotsDisallow(url: string, pattern?: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    host = url;
  }
  const rule = pattern ? ` via "Disallow: ${pattern}"` : '';
  return `${host} is ${BLOCKED_MESSAGE_MARKER} (its robots.txt disallows Skyreader${rule})`;
}

// robots.txt said no to a *redirect target*, mid-fetch. The pre-fetch check can
// only speak for the URL we hold; where that URL points is a separate site's
// decision, so the verdict arrives as a throw from inside fetchUpstream and is
// caught back into the same disallow bookkeeping as the pre-fetch case.
export class RobotsDisallowedError extends Error {
  constructor(
    readonly url: string,
    readonly matchedPattern?: string
  ) {
    super(describeRobotsDisallow(url, matchedPattern));
    this.name = 'RobotsDisallowedError';
  }
}

const BASE_DELAY_MS = 5 * 60 * 1000; // 5 minutes
const MAX_DELAY_MS = 24 * 60 * 60 * 1000; // 24 hours
const PERMANENT_ERROR_DELAY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
// A robots.txt disallow is re-tried daily rather than weekly: that is the
// RobotsPolicy's own cache TTL, so a lifted rule takes effect on the next retry.
const ROBOTS_DISALLOW_RETRY_MS = 24 * 60 * 60 * 1000;
// Longest a crawl worker will park waiting for its Crawl-delay turn on a host.
// Past this the fetch is deferred to the next cycle instead (see
// RobotsPolicy.reserveSlot) so one slow-walking host can't hold warm slots.
const CRAWL_DELAY_MAX_WAIT_MS = 15 * 1000;
const MAX_RECOVERABLE_ERRORS = 5;
const FETCH_TIMEOUT_MS = 30 * 1000; // 30 seconds
// Tighter budget for /extract's upstream fetch. The route is interactive (a
// reader is watching a save spin) and its worst case has to fit under the
// server's idleTimeout with room for the parse: permit wait + this fetch +
// Defuddle or the PDF extractor call (PDF_EXTRACT_TIMEOUT_MS). Raising it means
// raising idleTimeout in index.ts first.
const EXTRACT_FETCH_TIMEOUT_MS = 20 * 1000; // 20 seconds
// How long an /extract may wait for a permit before it is shed. The semaphore's
// queue bounds how MANY callers wait, not how long — without a deadline, a caller
// behind four slow extractions waits past the server's idleTimeout and dies as a
// bare edge 502, the exact failure the rest of this budget exists to prevent.
const EXTRACT_QUEUE_WAIT_MS = 5 * 1000;
// An /extract slower than this is logged even when it succeeds: it is the near
// miss for the socket-level cutoff that a silent 502 gives no other warning of.
const SLOW_EXTRACT_LOG_MS = 8 * 1000;
// How long a single feed may block a /feeds batch on an inline upstream fetch
// (cache miss / past-stale). The batch fans out with Promise.all and waits for
// the slowest feed, so without this cap one new-or-cold feed drags the whole
// response toward FETCH_TIMEOUT_MS. On budget expiry we leave the fetch running
// in the background (it warms the cache for the next poll) and return what we
// have. Much shorter than FETCH_TIMEOUT_MS on purpose.
const BATCH_INLINE_FETCH_BUDGET_MS = 6 * 1000; // 6 seconds
// How long POST /link waits for a lane's people before answering without them.
// The link page's server gives the whole API call 8 s, and a cold lane is a
// Constellation query plus a PDS fetch per author.
const LINK_LANE_BUDGET_MS = 5 * 1000;
// How much longer the Semble lane waits on its curators' profiles once its
// savers are checked, before answering without the connections.
const LINK_CONNECTIONS_GRACE_MS = 500;

// Default acceptable crawl cycle: half the crawler's own CRAWL_STALE_MS (2h, in
// ingest-push.ts — deliberately NOT imported, since the dependency runs one way,
// ingest-push -> app). Half, because this log line is the EARLY signal and
// `crawl_stale` (with the admin tile it feeds) is the escalation: this must fire
// first, with an hour of margin, or it tells you nothing you did not already know.
const DEFAULT_WARM_TARGET_CYCLE_MS = 60 * 60 * 1000;
// How long a firehose-covered author may go without a full PDS re-list. Long,
// because the stream really does carry everything written while it is connected
// — this only has to close the gaps it can't see (a reconnect, a cursor reset,
// a record that predates the cache row). One list per author per day is a
// rounding error against the warm loop's ordinary volume.
const FIREHOSE_RELIST_MS = 24 * 60 * 60 * 1000; // 24 hours
const ACTIVE_DOCUMENT_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
const MAX_RESPONSE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
// A PDF saved by link may be bigger than a page: it is only relayed to the
// extractor Worker (which takes up to this; pdf-extractor MAX_PDF_BYTES), never
// built into a DOM, so it costs about twice its bytes while it's read rather
// than Defuddle's several times over.
const MAX_PDF_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
// Extracted article content is effectively immutable per URL; cache it for a long
// time so repeat (and cross-user) saves of the same article are free.
const EXTRACT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
// A PDF the extractor Worker failed on (timed out, password, unreadable) is
// remembered this long, so a reader retrying, or several readers saving the same
// paper, don't each pay for another parse. Short, since a timeout can be load.
const PDF_FAILURE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PDF_FAILURE_CACHE_MAX = 1000;
// Sent when the caller passed `allowPdf: false` (the reader is out of their daily
// PDF allowance, which the backend keeps) and the URL turned out to be a PDF.
export const PDF_QUOTA_MESSAGE = "You've saved a lot of PDFs today. Try this one again tomorrow.";

// Version tag for parseFeed's durable output. A mismatch forces an unconditional
// upstream fetch and re-delivers the source feed's current items, so parser
// improvements repair both the proxy cache and clients that already advanced
// past those items in the monotonic feed cursor.
//   0: cache rows created before parser output was versioned
//   1: TeX feed delimiters converted to native MathML
//   2: summary derived from an over-cap body when the feed supplies none —
//      without the re-parse, items already in the archive keep the empty body
//      they were stored with, since an unchanged hash is never re-pushed
//   3: YouTube entries get a body (embedded player + description), summary and
//      thumbnail from <media:group>; they had only a title before
export const FEED_PARSER_VERSION = 3;

// Version tag for extractArticle's output. A cached extraction is only reused
// when its stored version matches this constant, so bumping it here retires
// every prior extraction: a row from an older extractor reads as a miss and is
// re-extracted (then overwritten) on the next request. Bump this whenever a
// change to extractArticle — the Defuddle call, restoreCollapsedMathML, any
// post-processing — can change the output for an unchanged source URL.
//   1: pre-MathML
//   2: restoreCollapsedMathML added
//   3: PDFs extracted as text (previously decoded as UTF-8 and fed to Defuddle,
//      which cached mojibake for every PDF URL)
//   4: a body with nothing to read reported as null (it was cached as an empty
//      `<body></body>`), and site sources for script-rendered pages (attie.ai)
//   5: EPUBs handed back to the backend (`epub: true`) instead of decoded as
//      text and cached as mojibake
//   6: a bot filter's interstitial ("Just a moment…", "JavaScript is disabled")
//      reported as blocked instead of cached as the article
//   7: lazy-loaded iframes (`data-src`, `data-lazy-src`…) get their real src
//      before Defuddle runs, so an embedded video survives into the reader
//   8: the DOI a page declares in its <head> (`doi`, citation-ids.ts)
//   9: where the URL's redirects ended (`finalUrl`), and relative links resolved
//      against it rather than the first URL
//  10: a Bluesky post read as its author's thread (bsky-thread.ts) instead of
//      bsky.app's empty app shell
export const EXTRACTOR_VERSION = 10;

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// The crawler's Web Bot Auth identity, if provisioned (see web-bot-auth.ts).
// Module-level: fetchUpstream is called from module-level helpers (runDiscover)
// as well as from inside createApp, so a config field alone can't reach every
// caller. createApp sets it from AppConfig.webBotAuth; tests use the setter.
let webBotAuth: WebBotAuth | null = null;
export function configureWebBotAuth(auth: WebBotAuth | null): void {
  webBotAuth = auth;
}

// Fetch an upstream URL as ourselves: HONEST_UA (already in `headers`, along
// with any conditional-request headers) plus the Web Bot Auth signature when an
// identity is configured. One attempt, one identity — a 403 is returned as-is
// for the caller to classify as a block, never retried under another name.
// A timeout or connection error propagates (classified as a network error by
// the callers). `opts.now` is an injectable clock for deterministic signatures.
//
// Redirects (followed by safeFetch, which re-validates each hop) are signed
// per hop, not once: the signature covers @authority, so replaying the first
// hop's headers at the redirect target would arrive as a *failed* signature —
// strictly worse than an unsigned request. `opts.onRedirect` lets a caller
// re-apply its own per-URL policy (the crawl uses it for robots.txt) to each
// target before it is fetched; throwing from it aborts the chain.
export async function fetchUpstream(
  url: string,
  headers: Record<string, string>,
  opts: {
    fetchTimeoutMs?: number;
    now?: Date;
    onRedirect?: (url: string) => Promise<void> | void;
  } = {}
): Promise<Response> {
  const fetchTimeoutMs = opts.fetchTimeoutMs ?? FETCH_TIMEOUT_MS;
  // The signature covers only @authority and signature-agent, so the caller's
  // headers pass through untouched.
  return safeFetch(
    url,
    { headers, signal: AbortSignal.timeout(fetchTimeoutMs) },
    {
      beforeHop: async (hopUrl, hop) => {
        if (hop > 0 && opts.onRedirect) await opts.onRedirect(hopUrl);
        if (!webBotAuth) return;
        return signRequestHeaders(webBotAuth, hopUrl, { now: opts.now });
      },
    }
  );
}

export interface ExtractedArticle {
  title: string | null;
  author: string | null;
  description: string | null;
  content: string | null;
  domain: string | null;
  image: string | null;
  published: string | null;
  wordCount: number;
  /** Set when the source was a PDF; absent for a web page. */
  contentType?: 'pdf';
  /** The DOI the page named in its <head>, if any (citation-ids.ts). */
  doi?: string | null;
  /**
   * Where the URL's redirects ended, when that's somewhere else: the backend
   * swaps a newsletter's click-tracking link for it.
   */
  finalUrl?: string;
}

// Coerce a Defuddle date string to a valid ISO timestamp, rejecting obviously
// bogus values (pre-1990 or future-dated) the same way the old client did.
function toValidISODate(value: string | undefined | null): string | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  if (isNaN(ms)) return null;
  if (ms < 631152000000 || ms > Date.now() + 86400000) return null;
  return new Date(ms).toISOString();
}

const MATH_ELEMENT_RE = /<math\b[\s\S]*?<\/math>/g;

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// A <math> whose inner markup is just LaTeX text, with no child elements.
function isCollapsedMath(mathEl: string): boolean {
  const inner = mathEl.replace(/^<math\b[^]*?>/, '').replace(/<\/math>$/, '');
  return !/<[a-zA-Z]/.test(inner);
}

// Defuddle normalizes math toward a LaTeX round-trip: it rewrites each <math>
// to `<math data-latex="…">`, and for LaTeXML display equations (arXiv et al,
// which wrap the equation in an .ltx_equation container) it matches the wrapper,
// loses the inner presentation MathML, and its LaTeX→MathML fallback fails —
// leaving `<math data-latex="…">\raw latex\</math>` that a browser renders as
// literal backslash source instead of an equation.
//
// The original HTML still holds the real presentation MathML, and the collapsed
// element's data-latex is a verbatim copy of the source <math>'s alttext. Key
// the source elements by alttext and splice the originals back in. This is more
// faithful than re-rendering the LaTeX (it preserves arXiv's own intent /
// columnalign / class attributes) and needs no math-typesetting dependency.
export function restoreCollapsedMathML(sourceHtml: string, content: string): string {
  if (!content.includes('data-latex')) return content;

  const byAlttext = new Map<string, string>();
  for (const el of sourceHtml.match(MATH_ELEMENT_RE) || []) {
    const alt = el.match(/\balttext="([^"]*)"/);
    if (!alt) continue;
    const key = decodeBasicEntities(alt[1]);
    // First occurrence wins; duplicate equations serialize identically anyway.
    if (!byAlttext.has(key)) byAlttext.set(key, el);
  }
  if (byAlttext.size === 0) return content;

  return content.replace(MATH_ELEMENT_RE, (el) => {
    if (!isCollapsedMath(el)) return el;
    const dataLatex = el.match(/\bdata-latex="([^"]*)"/);
    if (!dataLatex) return el;
    return byAlttext.get(decodeBasicEntities(dataLatex[1])) ?? el;
  });
}

// An opening <iframe> tag; quoted attribute values may contain `>`.
const IFRAME_TAG_RE = /<iframe\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
// Where lazy-load scripts (lazysizes, WP Rocket, LiteSpeed, a3 Lazy Load…) park
// an iframe's real URL until it scrolls into view.
const LAZY_SRC_ATTRS = ['data-src', 'data-lazy-src', 'data-litespeed-src', 'data-original'];
// An attribute's start: after whitespace, outside any quoted value.
const ATTR_RE = /\s([^\s"'>\/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

function attrValue(tag: string, name: string): string | null {
  for (const m of tag.matchAll(ATTR_RE)) {
    if (m[1].toLowerCase() !== name) continue;
    const v = m[0].slice(m[0].indexOf('=') + 1).trim();
    return m[0].includes('=') ? v.replace(/^(["'])([\s\S]*)\1$/, '$2') : '';
  }
  return null;
}

// Lazy-loaded iframes ship a placeholder `src` (a 1px data: SVG, about:blank)
// or none, with the real embed URL in a data attribute. Defuddle drops an
// iframe with no real src, and strips every lazy attribute but `data-src`, so
// an embedded video vanishes and the article reads as just its intro. Put the
// real URL in `src` on the source page, before Defuddle sees it.
export function promoteLazyIframes(html: string): string {
  if (!/<iframe\b/i.test(html)) return html;
  return html.replace(IFRAME_TAG_RE, (tag) => {
    const src = attrValue(tag, 'src');
    if (src && /^\s*(https?:)?\/\//i.test(src)) return tag;
    const lazy = LAZY_SRC_ATTRS.map((a) => attrValue(tag, a)).find(
      (v) => v && /^\s*(https?:)?\/\//i.test(v)
    );
    if (!lazy) return tag;
    const url = lazy.trim().replace(/^\/\//, 'https://').replace(/"/g, '&quot;');
    const withoutSrc = tag.replace(ATTR_RE, (attr, name: string) =>
      name.toLowerCase() === 'src' ? '' : attr
    );
    return withoutSrc.replace(/^<iframe\b/i, `<iframe src="${url}"`);
  });
}

// Whether an extracted body has anything to read: text, or media standing in
// for it (an image post, an embedded video). A page that builds its article
// with scripts extracts as an empty shell (`<body></body>`), which is no article.
export function hasReadableContent(html: string | null | undefined): html is string {
  if (!html) return false;
  if (/<(img|picture|video|audio|iframe|svg|math|canvas|object|embed)\b/i.test(html)) return true;
  return /\S/.test(
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;|&#160;/g, ' ')
  );
}

// Titles of the interstitials bot filters serve with a 200 in place of the page
// (Cloudflare, Akamai, Imperva, DataDome, Amazon, a bare "enable JavaScript"
// shell). Matched against the whole title, so an article that merely mentions
// one of these phrases is left alone.
const BOT_CHECK_TITLES = [
  /^(javascript is disabled|please enable javascript|enable javascript( and cookies)? to continue|javascript (is )?required)$/,
  /^just a moment$/,
  /^attention required!? \| cloudflare$/,
  /^access denied$/,
  /^(you have been blocked|request blocked|blocked)$/,
  /^(are you a (robot|human)|robot check|bot verification|human verification|security check|captcha)$/,
  /^(checking your browser( before accessing .*)?|verifying (that )?you are (a )?human)$/,
  /^pardon our interruption$/,
  /^ddos-guard$/,
];

// The most words an interstitial runs to. A real article whose title happens to
// match is far longer, so it still saves.
const BOT_CHECK_MAX_WORDS = 150;

// Whether an extraction is a bot filter's interstitial rather than the article:
// the site answered 200 but sent a challenge page. Reported as `blocked`, like
// a 403, so the save keeps the link (not "Just a moment…" as its title) and the
// reader is offered the extension.
export function isBotCheckPage(article: Pick<ExtractedArticle, 'title' | 'wordCount'>): boolean {
  if (!article.title || article.wordCount > BOT_CHECK_MAX_WORDS) return false;
  const title = article.title
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.…!?]+$/, '');
  return BOT_CHECK_TITLES.some((re) => re.test(title));
}

export function describeBotCheck(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    host = url;
  }
  return `${host} is ${BLOCKED_MESSAGE_MARKER} (it served a bot check instead of the page)`;
}

export async function extractArticle(html: string, url: string): Promise<ExtractedArticle> {
  // Defuddle's node entry builds a DOM from the HTML string via linkedom and
  // resolves relative URLs against `url`.
  const result = await Defuddle(promoteLazyIframes(html), url, { url });
  // Nothing to read is reported as no body, so every caller sees one shape for
  // it — the reader is told the text couldn't be found, never shown a blank page.
  const content = hasReadableContent(result.content)
    ? restoreCollapsedMathML(html, result.content)
    : null;
  return {
    title: result.title || null,
    author: result.author || null,
    description: result.description || null,
    content,
    domain: result.domain || null,
    image: result.image || null,
    published: toValidISODate(result.published),
    wordCount: result.wordCount || 0,
    doi: doiFromMetaTags(result.metaTags),
  };
}

// A page whose text is served apart from its HTML (see site-sources.ts),
// extracted from that source. Null when the URL has no source, or the source
// failed or held no article: the caller then fetches the page as usual, so a
// source that changes shape costs one request, never the save.
async function extractFromSiteSource(url: string): Promise<ExtractedArticle | null> {
  try {
    const doc = await siteSourceHtml(url, async (sourceUrl, accept) => {
      const response = await fetchUpstream(
        sourceUrl,
        { ...FETCH_HEADERS, Accept: accept },
        { fetchTimeoutMs: EXTRACT_FETCH_TIMEOUT_MS }
      );
      if (!response.ok) {
        console.warn(`[Proxy] /extract ${url}: site source answered HTTP ${response.status}`);
        return null;
      }
      return readResponseWithLimit(response, MAX_RESPONSE_SIZE_BYTES);
    });
    if (!doc) return null;
    const extracted = await extractArticle(doc.html, url);
    if (!extracted.content) return null;
    if (doc.title) extracted.title = doc.title;
    if (doc.description) extracted.description = doc.description;
    if (doc.image) extracted.image = doc.image;
    return extracted;
  } catch (err) {
    console.warn(
      `[Proxy] /extract ${url}: site source failed: ${err instanceof Error ? err.message : err}`
    );
    return null;
  }
}

// The answer for a page with no text to read: the same shape a page whose body
// came out empty gets from extractArticle.
function nothingToRead(url: string): ExtractedArticle {
  return {
    title: null,
    author: null,
    description: null,
    content: null,
    domain: new URL(url).hostname,
    image: null,
    published: null,
    wordCount: 0,
  };
}

// An EPUB: not read here, but answered `epub: true` so the backend fetches and
// reads it (backend/src/services/epub.ts). Never cached: there is nothing of
// ours to keep, and the backend owns the book's size cap.
class EpubHandOff extends Error {
  constructor() {
    super('EPUBs are read by the Skyreader API');
    this.name = 'EpubHandOff';
  }
}

// A PDF the proxy recognised but couldn't turn into text: too large, password-
// protected, a parse that timed out or failed, or no extractor configured.
// Reported with `pdf: true` so the reader isn't sent to the extension, which
// extracts a PDF tab through this same route and would fail the same way.
class PdfExtractError extends Error {
  // True for a failure of the extractor Worker itself (outage, bad secret, 5xx),
  // which says nothing about the PDF: neither cached nor charged to the reader.
  transient: boolean;
  constructor(message: string, transient = false) {
    super(message);
    this.transient = transient;
    this.name = 'PdfExtractError';
  }
}

// A PDF reflowed into reader HTML by the extractor Worker (see pdf-extract.ts),
// in the same shape a web page's extraction has. Its domain comes from the URL;
// a PDF has no lead image. `onCall` runs just before the Worker is called: that
// call is what a reader's daily PDF allowance counts.
/** Why no PDF can be parsed for this caller, or null when one can. */
function pdfRefusal(pdfOpts: {
  extractPdf: PdfExtractor | undefined;
  allowPdf: boolean;
}): PdfExtractError | null {
  if (!pdfOpts.extractPdf) return new PdfExtractError('Saving PDFs is not set up on this server');
  if (!pdfOpts.allowPdf) return new PdfExtractError(PDF_QUOTA_MESSAGE);
  return null;
}

async function extractPdfArticle(
  pdfOpts: { extractPdf: PdfExtractor | undefined; allowPdf: boolean; onCall: () => void },
  bytes: Uint8Array<ArrayBuffer>,
  url: string
): Promise<ExtractedArticle> {
  const { extractPdf, onCall } = pdfOpts;
  const refusal = pdfRefusal(pdfOpts);
  if (refusal) throw refusal;
  let pdf: Awaited<ReturnType<PdfExtractor>>;
  try {
    onCall();
    pdf = await extractPdf!(bytes);
  } catch (err) {
    // Unreadable stays as it is: on the sniff-only path it means "not a PDF
    // after all", and the caller falls back to the article extractor.
    if (err instanceof PdfUnreadableError) throw err;
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new PdfExtractError('This PDF took too long to read');
    }
    throw new PdfExtractError(err instanceof Error ? err.message : String(err), true);
  }
  const article: ExtractedArticle = {
    title: pdf.title,
    author: pdf.author,
    description: pdf.description,
    content: pdf.content,
    domain: hostOf(url)?.replace(/^www\./, '') ?? null,
    image: null,
    published: pdf.published,
    wordCount: pdf.wordCount,
    contentType: 'pdf',
  };
  return article;
}

export class ResponseTooLargeError extends Error {
  constructor(
    size: number,
    limit: number,
    /** The body's first bytes, when any were read (absent on a Content-Length reject). */
    readonly head?: Uint8Array
  ) {
    super(`Response size ${size} exceeds limit of ${limit} bytes`);
    this.name = 'ResponseTooLargeError';
  }
}

// Carries an upstream-fetch failure (with the proxy's HTTP status + blocked flag)
// out of the async extraction closure so the route can render the right response.
class FetchHtmlError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly blocked: boolean
  ) {
    super(message);
    this.name = 'FetchHtmlError';
  }
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  // Decode as the chunks arrive rather than buffering them: this is the crawl's
  // hot path, and a joined copy would hold the body in memory twice over.
  const decoder = new TextDecoder();
  let out = '';
  await streamWithLimit(response, maxBytes, (chunk) => {
    out += decoder.decode(chunk, { stream: true });
  });
  return out + decoder.decode();
}

async function readBytesWithLimit(
  response: Response,
  maxBytes: number
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  const total = await streamWithLimit(response, maxBytes, (chunk) => chunks.push(chunk));
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

// Feeds the body to `onChunk` a chunk at a time and returns its length.
async function streamWithLimit(
  response: Response,
  maxBytes: number,
  onChunk: (chunk: Uint8Array) => void
): Promise<number> {
  // Content-Length is only a fast-reject hint: when the body is gzip/deflate-encoded
  // it reports the COMPRESSED size, so a tiny compressed body can still expand to
  // gigabytes (a decompression / "gzip bomb" OOM vector). We therefore also bound
  // the DECOMPRESSED bytes as we stream them, aborting the moment we cross the limit
  // instead of buffering the whole expanded body via arrayBuffer() first.
  const contentLength = response.headers.get('Content-Length');
  if (contentLength) {
    const size = parseInt(contentLength, 10);
    if (!isNaN(size) && size > maxBytes) {
      throw new ResponseTooLargeError(size, maxBytes);
    }
  }

  const body = response.body;
  if (!body) return 0;

  // fetch transparently decompresses gzip/deflate, so the reader yields decompressed
  // bytes — counting them here catches a bomb after ~maxBytes, not after full expansion.
  const reader = body.getReader();
  let total = 0;
  let head: Uint8Array | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      head ??= value.subarray(0, 1024);
      total += value.byteLength;
      if (total > maxBytes) {
        throw new ResponseTooLargeError(total, maxBytes, head);
      }
      onChunk(value);
    }
  } finally {
    // Release the connection promptly whether we finished or bailed early.
    reader.cancel().catch(() => {});
  }
  return total;
}

export function calculateBackoff(errorCount: number): number {
  return Math.min(BASE_DELAY_MS * Math.pow(2, errorCount), MAX_DELAY_MS);
}

export function filterItems(
  items: FeedItem[],
  sinceGuids: Set<string>,
  limit: number
): FilterResult {
  if (sinceGuids.size === 0) {
    return {
      items: items.slice(0, limit),
      filter: 'LIMITED',
    };
  }

  for (let i = 0; i < items.length; i++) {
    if (sinceGuids.has(items[i].guid)) {
      return {
        items: items.slice(0, i),
        filter: 'MATCHED',
        matchedGuid: items[i].guid,
      };
    }
  }

  return {
    items: items.slice(0, limit),
    filter: 'FULL',
  };
}

export function parseSinceGuids(param: string | undefined): Set<string> {
  if (!param) return new Set();
  return new Set(
    param
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean)
  );
}

// Parse a client cursor (`since_seq`). Returns undefined for absent/garbage so
// the caller falls through to the since_guids/cold-start path. Accepts 0 (a valid
// "drain from the very beginning" cursor).
export function parseSinceSeq(param: string | number | undefined): number | undefined {
  if (param === undefined || param === null || param === '') return undefined;
  const n = typeof param === 'number' ? param : parseInt(param, 10);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

// --- Durable item log: read/write helpers ------------------------------------

// Per-feed retention cap (the hard bound on growth). Total storage <= K × active
// feeds. Sized above MAX_ITEMS_TO_PARSE (100) so retention accumulates across
// parses, and it also defuses GUID-mutating feeds (they churn within budget).
export const FEED_ITEMS_CAP = 200;

// Stable hash of an item's mutable content, used to detect edits without
// re-delivering. Always populated on insert — a NULL content_hash would make the
// edit-in-place predicate (`<>`, NULL-unsafe) silently never match.
export function itemContentHash(item: FeedItem): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(`${item.title}|${item.url}|${item.content ?? ''}|${item.summary ?? ''}`);
  return hasher.digest('hex').slice(0, 16);
}

// Persist a parse's items into the durable log, then enforce the per-feed cap.
// Feeds are newest-first, so insert oldest→newest to keep seq order aligned with
// feed order. A re-seen GUID updates item_json/content_hash in place (seq
// unchanged → not re-delivered); an unchanged GUID is a no-op.
export function writeFeedItems(
  db: Database,
  urlHash: string,
  items: FeedItem[],
  now: number,
  redeliver = false
): void {
  if (items.length === 0) return;

  const insert = db.query(
    `INSERT INTO feed_items (url_hash, guid, item_json, published_at, first_seen_at, content_hash)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(url_hash, guid) DO UPDATE SET
			 item_json    = excluded.item_json,
			 content_hash = excluded.content_hash
		 WHERE feed_items.content_hash <> excluded.content_hash`
  );

  // One transaction for the whole parse (up to MAX_ITEMS_TO_PARSE inserts + the cap
  // delete) instead of an implicit commit per statement — a single fsync rather
  // than ~100 every warm-refresh per feed. Single-writer SQLite makes it safe.
  const deleteForRedelivery = db.query('DELETE FROM feed_items WHERE url_hash = ? AND guid = ?');
  // Cascade for the two deletes below. push_state is keyed by seq, so a seq that
  // disappears from feed_items would otherwise leave an orphan row forever.
  const dropPushStateForItem = db.query(
    'DELETE FROM push_state WHERE seq IN (SELECT seq FROM feed_items WHERE url_hash = ? AND guid = ?)'
  );
  const writeBatch = db.transaction(() => {
    if (redeliver) {
      // Keep retained history that has aged out of the source feed, but remove
      // every item in this parse so it receives a fresh seq and reaches clients
      // that already consumed its pre-upgrade representation.
      for (const item of items) {
        dropPushStateForItem.run(urlHash, item.guid);
        deleteForRedelivery.run(urlHash, item.guid);
      }
    }

    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      const ms = new Date(item.publishedAt).getTime();
      insert.run(
        urlHash,
        item.guid,
        JSON.stringify(item),
        Number.isNaN(ms) ? null : ms,
        now,
        itemContentHash(item)
      );
    }

    // Cheaper-than-anti-join cap: compute the (K+1)-th-newest seq once, range-delete
    // below it. The OFFSET subquery yields nothing when the feed has <= K rows, so
    // `seq <= NULL` matches nothing — a no-op.
    //
    // NOTE: this cap bounds the *outbox*, not the archive. Items trimmed here that
    // already reached D1 stay there permanently (D1 does not prune); items trimmed
    // before ever being pushed simply drop out of the dirty set — the same K-window
    // bound the proxy has always had.
    db.run(
      `DELETE FROM push_state
			 WHERE seq IN (
				 SELECT seq FROM feed_items
				  WHERE url_hash = ?
				    AND seq <= (SELECT seq FROM feed_items WHERE url_hash = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)
			 )`,
      [urlHash, urlHash, FEED_ITEMS_CAP]
    );
    db.run(
      `DELETE FROM feed_items
			 WHERE url_hash = ?
				 AND seq <= (SELECT seq FROM feed_items WHERE url_hash = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
      [urlHash, urlHash, FEED_ITEMS_CAP]
    );
  });

  writeBatch();
}

export interface FeedItemsQuery {
  // The live DB generation. Compared against the client's stored generation; a
  // mismatch (or an absent client generation) forces a cold start.
  generation: string;
  clientGeneration?: string;
  // Client cursor for the incremental "catch everything since last visit" path.
  sinceSeq?: number;
  // Compat / migration path: the client's newest GUIDs (resolved to a boundary
  // seq) when it has no cursor yet.
  sinceGuids?: Set<string>;
  limit: number;
}

export interface FeedItemsResult {
  items: FeedItem[];
  // Max seq the client has now seen for this feed — it stores this and sends it
  // back as since_seq. Derived from the returned rows (never a separate MAX(seq),
  // which would race the warm loop and skip rows permanently). `null` signals the
  // result did NOT come from the durable log (blob fallback, see readFeedItems):
  // the caller must then omit cursor+generation so the client stays on the
  // since_guids path rather than storing a bogus cursor.
  cursor: number | null;
  hasMore: boolean;
}

// Read the durable log for one feed. Implements the three cases from the plan:
// incremental (drain oldest-unseen first), since_guids compat (resolve a boundary
// seq, then drain), and cold start (newest slice, jump cursor past it).
export function queryFeedItems(db: Database, urlHash: string, q: FeedItemsQuery): FeedItemsResult {
  const parse = (rows: Array<{ item_json: string; seq: number }>): FeedItem[] =>
    rows.map((r) => JSON.parse(r.item_json) as FeedItem);

  // Drain forward from a known boundary seq (shared by the incremental and
  // since_guids paths): oldest-unseen first so a backlog larger than `limit` is
  // paged across polls, never skipped.
  const drainFrom = (boundary: number): FeedItemsResult => {
    const rows = db
      .query<{ item_json: string; seq: number }, [string, number, number]>(
        `SELECT item_json, seq FROM feed_items WHERE url_hash = ? AND seq > ? ORDER BY seq ASC LIMIT ?`
      )
      .all(urlHash, boundary, q.limit);
    const cursor = rows.length > 0 ? rows[rows.length - 1].seq : boundary;
    let hasMore = false;
    if (rows.length >= q.limit) {
      const more = db
        .query<{ seq: number }, [string, number]>(
          `SELECT seq FROM feed_items WHERE url_hash = ? AND seq > ? LIMIT 1`
        )
        .get(urlHash, cursor);
      hasMore = more != null;
    }
    return { items: parse(rows), cursor, hasMore };
  };

  // Cold start: newest `limit`, jump cursor to the max among the returned rows
  // (NOT a separate MAX(seq), which races the warm loop). Older retained items are
  // intentionally not delivered — catch-up is for returning readers, not new ones.
  const coldStart = (): FeedItemsResult => {
    const rows = db
      .query<{ item_json: string; seq: number }, [string, number]>(
        `SELECT item_json, seq FROM feed_items WHERE url_hash = ? ORDER BY seq DESC LIMIT ?`
      )
      .all(urlHash, q.limit);
    const cursor = rows.length > 0 ? rows[0].seq : 0;
    // Returned newest-first; client merges by GUID and re-sorts by date anyway.
    return { items: parse(rows), cursor, hasMore: false };
  };

  // Incremental: a cursor whose generation still matches the live DB.
  if (q.sinceSeq !== undefined && q.clientGeneration === q.generation) {
    // Volume-snapshot-restore guard. The generation token catches a full wipe
    // (empty DB → new token), but NOT a restore-to-an-older-state: the DB returns
    // with the *same* persisted generation yet *rewound* seqs. A client holding a
    // cursor above the restored max would then hit `seq > cursor` → silently
    // nothing, until each feed organically re-accumulates past the old cursor —
    // the exact failure the cursor exists to kill. But a client cursor can never
    // legitimately exceed the global high-water mark in `sqlite_sequence` (it only
    // ever lags the live max). So if it does, the DB was restored under us: cold-
    // start this client instead of silently starving it. Self-healing per-client —
    // we deliberately do NOT re-mint the generation, which would needlessly cold-
    // start clients whose (lower) cursors are still valid. The high-water row is
    // absent until the first insert; treat that as 0 so a wiped-but-same-generation
    // table (seqs reset to 1) also cold-starts any client carrying a stale cursor.
    const hw = db
      .query<{ seq: number }, []>(`SELECT seq FROM sqlite_sequence WHERE name = 'feed_items'`)
      .get();
    if (q.sinceSeq <= (hw?.seq ?? 0)) {
      return drainFrom(q.sinceSeq);
    }
    // else fall through to cold start
  }

  // Compat: resolve the client's newest GUIDs to a boundary seq, then drain.
  // Bounded over-delivery only (out-of-order publishes), never loss — fine for a
  // transitional path. No match → treat as cold start.
  if (q.sinceGuids && q.sinceGuids.size > 0) {
    const guids = [...q.sinceGuids];
    const placeholders = guids.map(() => '?').join(',');
    const boundary = db
      .query<{ boundary: number | null }, string[]>(
        `SELECT MAX(seq) AS boundary FROM feed_items WHERE url_hash = ? AND guid IN (${placeholders})`
      )
      .get(urlHash, ...guids);
    if (boundary?.boundary != null) {
      return drainFrom(boundary.boundary);
    }
  }

  return coldStart();
}

export function initDatabase(db: Database): void {
  db.run('PRAGMA journal_mode = WAL');
  db.run(`
		CREATE TABLE IF NOT EXISTS cache (
			url_hash TEXT PRIMARY KEY,
			url TEXT NOT NULL,
			parsed_json TEXT NOT NULL,
			parser_version INTEGER NOT NULL DEFAULT ${FEED_PARSER_VERSION},
			parser_upgrade_attempted_version INTEGER NOT NULL DEFAULT 0,
			etag TEXT,
			last_modified TEXT,
			cached_at INTEGER NOT NULL,
			fetched_at INTEGER NOT NULL,
			error_count INTEGER DEFAULT 0,
			last_error TEXT,
			last_error_at INTEGER,
			next_retry_at INTEGER
		)
	`);

  // Migration: add error tracking columns if they don't exist
  const columns = db.query<{ name: string }, []>(`PRAGMA table_info(cache)`).all();
  const columnNames = new Set(columns.map((c) => c.name));

  if (!columnNames.has('parser_version')) {
    // Existing rows contain output from the unversioned parser. Mark them 0 so
    // their next request bypasses conditional headers and reparses a 200 body.
    db.run(`ALTER TABLE cache ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0`);
  }
  if (!columnNames.has('parser_upgrade_attempted_version')) {
    // A parser mismatch gets one immediate attempt even when an older fetch
    // failure left the feed in backoff. Persist the attempted version so a
    // failed upgrade resumes normal backoff instead of retrying every request.
    db.run(
      `ALTER TABLE cache ADD COLUMN parser_upgrade_attempted_version INTEGER NOT NULL DEFAULT 0`
    );
  }
  if (!columnNames.has('error_count')) {
    db.run(`ALTER TABLE cache ADD COLUMN error_count INTEGER DEFAULT 0`);
  }
  if (!columnNames.has('last_error')) {
    db.run(`ALTER TABLE cache ADD COLUMN last_error TEXT`);
  }
  if (!columnNames.has('last_error_at')) {
    db.run(`ALTER TABLE cache ADD COLUMN last_error_at INTEGER`);
  }
  if (!columnNames.has('next_retry_at')) {
    db.run(`ALTER TABLE cache ADD COLUMN next_retry_at INTEGER`);
  }
  // Tracks the last time a client actually asked for this feed. Drives the
  // self-warming loop's "active feed" window so we stop polling abandoned feeds.
  if (!columnNames.has('last_requested_at')) {
    db.run(`ALTER TABLE cache ADD COLUMN last_requested_at INTEGER`);
  }
  db.run(`CREATE INDEX IF NOT EXISTS idx_cache_last_requested_at ON cache(last_requested_at)`);
  // Raw-body fingerprint for the no-change fast path. Pre-existing rows read as
  // NULL, which never matches, so their next fetch takes the full parse path and
  // stores the hash.
  if (!columnNames.has('body_hash')) {
    db.run(`ALTER TABLE cache ADD COLUMN body_hash TEXT`);
  }

  // Covering index for every periodic scan over `cache` (warm due-scan, crawl
  // cycle, /stats freshness counts, cleanup's eviction subqueries). The table's
  // rows are dominated by the parsed_json blob, so any plan that touches row
  // pages to evaluate these queries re-reads the whole cache from disk each
  // tick once the DB outgrows the page cache — the 2026-08-21 iowait incident.
  // Column set = exactly what WARM_DUE_FEEDS_SQL / CRAWL_CYCLE_SQL reference;
  // keep them in sync (the query-plan tests enforce this). Subsumes the old
  // idx_cache_fetched_at (same leading column), which is dropped below.
  db.run(`CREATE INDEX IF NOT EXISTS idx_cache_warm ON cache(
	    fetched_at, last_requested_at, next_retry_at,
	    parser_version, parser_upgrade_attempted_version, url_hash, url)`);
  db.run(`DROP INDEX IF EXISTS idx_cache_fetched_at`);
  // Tiny partial indexes for the error-side counts (/stats, feed-health
  // report): only broken feeds have entries, so these stay a few hundred rows
  // and spare those queries a full-table (= full-blob) scan.
  db.run(`CREATE INDEX IF NOT EXISTS idx_cache_errors ON cache(error_count) WHERE error_count > 0`);
  db.run(
    `CREATE INDEX IF NOT EXISTS idx_cache_backoff ON cache(next_retry_at, error_count)
	    WHERE next_retry_at IS NOT NULL`
  );
  db.run(
    `CREATE INDEX IF NOT EXISTS idx_cache_parked ON cache(error_count, next_retry_at, last_error_at)
	    WHERE error_count > 0`
  );

  // Durable item log. Unlike `cache` (which mirrors the source feed and is
  // replaced wholesale on each parse), this *retains* every item the proxy has
  // observed, bounded by a per-feed row cap, so a returning reader catches items
  // that aged out of the source between polls. `seq` (AUTOINCREMENT rowid) is a
  // global monotonic cursor never reused after deletes — a client cursor can only
  // ever lag the live max, never exceed it (within a DB lifetime).
  db.run(`
		CREATE TABLE IF NOT EXISTS feed_items (
			seq           INTEGER PRIMARY KEY AUTOINCREMENT,
			url_hash      TEXT    NOT NULL,
			guid          TEXT    NOT NULL,
			item_json     TEXT    NOT NULL,
			published_at  INTEGER,
			first_seen_at INTEGER NOT NULL,
			content_hash  TEXT,
			UNIQUE(url_hash, guid)
		)
	`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_feed_items_feed_seq ON feed_items(url_hash, seq)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_feed_items_first_seen ON feed_items(first_seen_at)`);
  // For the pusher's dirty-scan (ingest-push.ts DIRTY_*_SQL and the /stats
  // pending count): a seq-ordered walk that needs content_hash for the
  // push_state comparison and url_hash for the cache join. With all three in
  // the index, the every-cycle scan over the whole log never touches a row's
  // item_json pages — only actually-dirty rows (normally zero) are fetched.
  db.run(
    `CREATE INDEX IF NOT EXISTS idx_feed_items_push ON feed_items(seq, content_hash, url_hash)`
  );

  // Ingest delivery state (ingest-push.ts): which seqs, at which content hash,
  // have reached the paired Worker's D1. A row is dirty when it's missing here or
  // the hashes differ — race-free against a concurrent edit. Created
  // unconditionally, even with pushing disabled, so the cascade deletes that keep
  // this table bounded (writeFeedItems, cleanupCache) always have a table to hit.
  db.run(`
		CREATE TABLE IF NOT EXISTS push_state (
			seq         INTEGER PRIMARY KEY,
			pushed_hash TEXT NOT NULL
		)
	`);

  // Extracted article content (Defuddle output), keyed by source URL. Separate
  // from the feed cache: article content is effectively immutable per URL, so it
  // has its own long TTL and is not touched by the feed self-warming loop.
  db.run(`
		CREATE TABLE IF NOT EXISTS extract_cache (
			url_hash TEXT PRIMARY KEY,
			url TEXT NOT NULL,
			extracted_json TEXT NOT NULL,
			cached_at INTEGER NOT NULL,
			extractor_version INTEGER NOT NULL DEFAULT 0
		)
	`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_extract_cache_cached_at ON extract_cache(cached_at)`);

  // Migration: add the extractor version tag to pre-existing caches. Rows created
  // before this column default to version 0, which never matches EXTRACTOR_VERSION,
  // so they read as misses and get re-extracted rather than serving stale output.
  const extractColumns = db.query<{ name: string }, []>(`PRAGMA table_info(extract_cache)`).all();
  if (!extractColumns.some((c) => c.name === 'extractor_version')) {
    db.run(`ALTER TABLE extract_cache ADD COLUMN extractor_version INTEGER NOT NULL DEFAULT 0`);
  }

  // DID → PDS URL resolution cache (used by standard.site document fetching).
  db.run(`
		CREATE TABLE IF NOT EXISTS did_cache (
			did TEXT PRIMARY KEY,
			pds_url TEXT,
			cached_at INTEGER NOT NULL
		)
	`);
  // Migration: add the handle column for DID caches predating Phase 3.
  const didColumns = db.query<{ name: string }, []>(`PRAGMA table_info(did_cache)`).all();
  if (!didColumns.some((c) => c.name === 'handle')) {
    db.run(`ALTER TABLE did_cache ADD COLUMN handle TEXT`);
  }

  // Assembled Constellation social context per link post (recommend/quote counts
  // + "also linked by"), keyed by the query bundle. Short TTL — the Constellation
  // index is firehose-fresh.
  db.run(`
		CREATE TABLE IF NOT EXISTS constellation_cache (
			cache_key TEXT PRIMARY KEY,
			context_json TEXT NOT NULL,
			cached_at INTEGER NOT NULL
		)
	`);
  db.run(
    `CREATE INDEX IF NOT EXISTS idx_constellation_cache_cached_at ON constellation_cache(cached_at)`
  );

  // The Skyreader linkblog registry (Phase 6): a single cached row holding every
  // DID that has a linkblog, derived from one Constellation marker query. Global
  // and slowly-changing, so one row serves all users. Self-refreshing in place
  // (upsert on the fixed `marker` key) — no cleanup branch needed.
  db.run(`
		CREATE TABLE IF NOT EXISTS linkblog_registry_cache (
			marker TEXT PRIMARY KEY,
			dids_json TEXT NOT NULL,
			cached_at INTEGER NOT NULL
		)
	`);

  // Resolved standard.site publication metadata (base URL + icon), mirroring the
  // backend's former D1 publications_cache.
  db.run(`
		CREATE TABLE IF NOT EXISTS publication_cache (
			publication_uri TEXT PRIMARY KEY,
			base_url TEXT,
			icon TEXT,
			cached_at INTEGER NOT NULL
		)
	`);
  // Migration: add name + theme + fonts columns, all consumed by the optional
  // magazine view of a curated Collection. `name` is the publication title,
  // `theme` is the JSON `basicTheme` palette (colors), and `fonts` is the JSON
  // `publicationTheme` typography (Google Font family names).
  const pubColumns = db.query<{ name: string }, []>(`PRAGMA table_info(publication_cache)`).all();
  const pubColNames = new Set(pubColumns.map((c) => c.name));
  if (!pubColNames.has('name')) db.run(`ALTER TABLE publication_cache ADD COLUMN name TEXT`);
  if (!pubColNames.has('theme')) db.run(`ALTER TABLE publication_cache ADD COLUMN theme TEXT`);
  if (!pubColNames.has('fonts')) db.run(`ALTER TABLE publication_cache ADD COLUMN fonts TEXT`);

  // Per-author resolved standard.site documents. Same freshness/backoff shape as
  // `cache`, keyed by the author DID. Documents are stored unfiltered (full
  // author list); the publication scope filter is applied per-request.
  db.run(`
		CREATE TABLE IF NOT EXISTS document_cache (
			did TEXT PRIMARY KEY,
			documents_json TEXT NOT NULL,
			cached_at INTEGER NOT NULL,
			fetched_at INTEGER NOT NULL,
			error_count INTEGER DEFAULT 0,
			last_error TEXT,
			last_error_at INTEGER,
			next_retry_at INTEGER,
			last_requested_at INTEGER
		)
	`);
  // Covering index for the document warm due-scan (WARM_DUE_DOCUMENTS_SQL) —
  // same reasoning as idx_cache_warm: documents_json rows are blobs, so the
  // periodic scan must be answerable from the index alone. Subsumes the old
  // idx_document_cache_fetched_at (same leading column), dropped below.
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_cache_warm ON document_cache(
	    fetched_at, next_retry_at, last_requested_at, did)`);
  db.run(`DROP INDEX IF EXISTS idx_document_cache_fetched_at`);
  // Migration: `listed_at` is when we last re-listed the author from their PDS,
  // as distinct from `fetched_at`, which a firehose splice also bumps. Only a
  // real list discovers documents that were never spliced — records written
  // while the stream was down, or (the common case) records that predate this
  // cache row entirely, which is every document of a publication the client has
  // only just subscribed to. Staleness has to be measured against the list, or a
  // steady trickle of splices keeps an incomplete blob looking permanently
  // fresh. NULL on pre-migration rows; readers fall back to `fetched_at`.
  const docColumns = db.query<{ name: string }, []>(`PRAGMA table_info(document_cache)`).all();
  if (!new Set(docColumns.map((c) => c.name)).has('listed_at')) {
    db.run(`ALTER TABLE document_cache ADD COLUMN listed_at INTEGER`);
  }
  // Preserve the pre-migration freshness rather than forcing every cached
  // author to re-list at once. From here on listed_at is the sole list clock;
  // firehose splices may safely continue bumping fetched_at.
  db.run(`UPDATE document_cache SET listed_at = fetched_at WHERE listed_at IS NULL`);

  // The /stats document counts, covering. All three filter on last_requested_at
  // and then test listed_at / error_count / next_retry_at — columns the old
  // single-column idx_document_cache_last_requested_at didn't carry, so every
  // active author's row page got loaded to answer a COUNT, and those pages hold
  // documents_json blobs. Same failure mode as the 2026-08-21 iowait incident,
  // and the reason recordProxyStats was timing out on ~13% of its 5-minute
  // samples. Created after the listed_at migration above, which the index needs.
  // Subsumes the single-column index (same leading column), dropped below.
  db.run(`CREATE INDEX IF NOT EXISTS idx_document_cache_active ON document_cache(
	    last_requested_at, listed_at, error_count, next_retry_at)`);
  db.run(`DROP INDEX IF EXISTS idx_document_cache_last_requested_at`);

  // Small key/value store for sync bookkeeping (e.g. the Jetstream document
  // firehose cursor), so the stream resumes across restarts without replaying
  // from the beginning.
  db.run(`
		CREATE TABLE IF NOT EXISTS sync_state (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		)
	`);

  // Generation token for the durable item log (volume-wipe guard). Minted once,
  // returned in every feed response; the client stores it with its cursors and
  // cold-starts on mismatch. A fresh DB (e.g. a wiped Fly volume) restarts
  // `sqlite_sequence` at 1, so a distinct random token signals "discard cursors".
  // (Restore-to-older-state is NOT covered — bump this in any restore runbook.)
  db.run(`INSERT OR IGNORE INTO sync_state (key, value) VALUES ('items_generation', ?)`, [
    crypto.randomUUID(),
  ]);

  // Network-wide article mentions (Phase 5), keyed by the *normalized* article
  // URL so the same article dedups across every user and every feed it appears
  // in. `total_dids` is the distinct-DID union across all lanes (the threshold +
  // "+N more"); `lanes_json` is the per-lane breakdown in priority order. The row
  // has its own decay-based freshness (see mentions.ts), decoupled from the feed
  // TTL — `first_seen_at` anchors the curve, `checked_at` gates re-polling.
  db.run(`
		CREATE TABLE IF NOT EXISTS mention_cache (
			url_hash TEXT PRIMARY KEY,
			url TEXT NOT NULL,
			total_dids INTEGER NOT NULL DEFAULT 0,
			lanes_json TEXT NOT NULL DEFAULT '[]',
			first_seen_at INTEGER NOT NULL,
			checked_at INTEGER NOT NULL
		)
	`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_mention_cache_checked_at ON mention_cache(checked_at)`);
  const mentionColumns = db.query<{ name: string }, []>(`PRAGMA table_info(mention_cache)`).all();
  if (!mentionColumns.some((column) => column.name === 'doc_uri')) {
    db.run(`ALTER TABLE mention_cache ADD COLUMN doc_uri TEXT`);
  }
  // When the article origin was last asked which standard.site document it
  // advertises. NULL means never asked, which is what makes an existing row
  // eligible for one document lookup on the next read (see mentions.ts).
  if (!mentionColumns.some((column) => column.name === 'doc_checked_at')) {
    db.run(`ALTER TABLE mention_cache ADD COLUMN doc_checked_at INTEGER`);
  }
  // The article's title, site name and description for its link page, captured
  // during the document lookup's origin fetch (see mentions.ts).
  if (!mentionColumns.some((column) => column.name === 'page_meta')) {
    db.run(`ALTER TABLE mention_cache ADD COLUMN page_meta TEXT`);
  }
  // YouTube titles once came from the watch page, which a datacenter IP gets as a
  // bot-check page, so those rows hold '{}' or the bot-check's title. Clearing
  // them makes the next link-page visit ask oEmbed (see fetchArticlePage). Rows
  // oEmbed has filled carry siteName "YouTube" and are left alone.
  db.run(
    `UPDATE mention_cache SET page_meta = NULL
      WHERE page_meta IS NOT NULL
        AND page_meta NOT LIKE '%"siteName":"YouTube"%'
        AND (url LIKE 'https://youtube.com/%' OR url LIKE 'https://www.youtube.com/%'
          OR url LIKE 'https://m.youtube.com/%' OR url LIKE 'https://music.youtube.com/%'
          OR url LIKE 'https://youtu.be/%')`
  );

  initPageTitles(db);
}

// A link's last path segment that names a feed: /blog/atom.xml, /rss, /feed/,
// /index.rss. Anything else ending in .xml counts only alongside a feed word in
// the path (/feeds/posts.xml), so a sitemap or a post about RSS doesn't.
const FEED_SEGMENT = /^(rss2?|atom|feeds?)(\.(xml|rss|atom))?$|\.(rss|atom)$/i;
const FEED_WORD = /(^|[^a-z])(rss|atom|feeds?)([^a-z]|$)/i;
const FEED_CLASS = /^(rss|atom|feed)$/i;
// Probes per discover, body links and root-path guesses together, so a site with
// neither costs what it did before body links were read. Body links get at most
// MAX_FEED_ANCHOR_PROBES of them, leaving the /feed guess its turn.
const MAX_DISCOVER_PROBES = 3;
const MAX_FEED_ANCHOR_PROBES = 2;
const COMMON_FEED_PATHS = ['/feed', '/rss', '/atom.xml', '/feed.xml', '/rss.xml', '/index.xml'];

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

/**
 * Same-site links in a page's HTML that look like they point at a feed, in page
 * order, resolved and deduped, at most MAX_FEED_ANCHOR_PROBES. For pages with no
 * feed link tags; each candidate still has to answer as a feed (looksLikeFeed).
 * Comment feeds are skipped: a site's comments aren't what a reader subscribes to.
 */
export function feedAnchorCandidates(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  base.hash = '';
  const site = base.hostname.replace(/^www\./, '');
  const pagePath = base.pathname.replace(/\/?$/, '/');
  const pageIsDeep = pagePath.split('/').filter(Boolean).length >= 2;
  const candidates: string[] = [];
  const anchorRegex = /<a\s[^>]*>/gi;
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  let anchor;
  while ((anchor = anchorRegex.exec(body)) !== null && candidates.length < MAX_FEED_ANCHOR_PROBES) {
    const href = attr(anchor[0], 'href');
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href.replace(/&amp;/g, '&'), base);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    if (url.hostname.replace(/^www\./, '') !== site) continue;
    const path = url.pathname;
    if (/(^|\/)comments?(\/|$)/i.test(path)) continue;
    // A post's own feed (/2026/11/post/feed/) is its comments on WordPress.
    if (pageIsDeep && path.replace(/\/?$/, '/') === `${pagePath}feed/`) continue;
    const segment = path.split('/').filter(Boolean).pop() ?? '';
    const classes = (attr(anchor[0], 'class') ?? '').split(/\s+/);
    const named =
      FEED_SEGMENT.test(segment) ||
      (/\.xml$/i.test(segment) && !/sitemap/i.test(segment) && FEED_WORD.test(path)) ||
      classes.some((c) => FEED_CLASS.test(c));
    if (!named) continue;
    url.hash = '';
    const resolved = url.toString();
    if (resolved !== base.toString() && !candidates.includes(resolved)) {
      candidates.push(resolved);
    }
  }
  return candidates;
}

/**
 * Whether a URL answers a HEAD with a feed content type. Never throws. XML types
 * that are something else (an XHTML page, a stylesheet, an OPML blogroll) don't count.
 */
async function looksLikeFeed(url: string): Promise<boolean> {
  try {
    const response = await safeFetch(url, {
      method: 'HEAD',
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
    if (/xhtml|xslt|opml/.test(contentType)) return false;
    return (
      contentType.includes('xml') || contentType.includes('rss') || contentType.includes('atom')
    );
  } catch {
    return false;
  }
}

// Discover RSS/Atom feeds and advertised standard.site URIs for a site URL.
// Pure work (no db); the route coalesces concurrent calls and maps the result to
// an HTTP response. Never throws — failures return an 'error'/'blocked' kind.
async function runDiscover(siteUrl: string): Promise<DiscoverResult> {
  try {
    const response = await fetchUpstream(siteUrl, FETCH_HEADERS);

    if (!response.ok) {
      const { error, blocked } = describeFetchFailure(response.status, siteUrl);
      return blocked ? { kind: 'blocked', error } : { kind: 'error', error };
    }

    const contentType = response.headers.get('Content-Type') || '';
    const text = await readResponseWithLimit(response, MAX_RESPONSE_SIZE_BYTES);

    // If it's already a feed, return the URL
    if (
      contentType.includes('xml') ||
      contentType.includes('rss') ||
      contentType.includes('atom')
    ) {
      return { kind: 'ok', feeds: [siteUrl], standardSites: [] };
    }

    // Parse HTML to find link tags
    const feeds: string[] = [];
    const maxFeedsFromHtml = 10;
    const linkRegex =
      /<link[^>]*type=["'](application\/rss\+xml|application\/atom\+xml)["'][^>]*>/gi;
    let match;

    while ((match = linkRegex.exec(text)) !== null && feeds.length < maxFeedsFromHtml) {
      const hrefMatch = match[0].match(/href=["']([^"']+)["']/i);
      if (hrefMatch) {
        let feedUrl = hrefMatch[1];
        // Handle relative URLs
        if (!feedUrl.startsWith('http')) {
          const baseUrl = new URL(siteUrl);
          feedUrl = new URL(feedUrl, baseUrl).toString();
        }
        // Dedup after resolving: a site that serves one file under both the RSS
        // and Atom link tags (brennan.day advertises feed.xml as both) would
        // otherwise offer the reader the same URL twice with nothing to choose
        // between. Relative and absolute spellings of one href collapse here too.
        if (!feeds.includes(feedUrl)) {
          feeds.push(feedUrl);
        }
      }
    }

    // Detect standard.site (AT Protocol) advertisements. Sites expose these as
    // <link> tags whose href is an at:// URI pointing to either a
    // site.standard.document record (article pages) or a site.standard.publication
    // record (publication homepages), e.g.
    // <link rel="site.standard.publication" href="at://did/site.standard.publication/rkey">.
    // The at:// href (regardless of rel) is the reliable signal.
    const standardSites: string[] = [];
    const maxStandardSites = 5;
    const linkTagRegex = /<link\b[^>]*>/gi;
    let linkTag;
    while (
      (linkTag = linkTagRegex.exec(text)) !== null &&
      standardSites.length < maxStandardSites
    ) {
      const href = linkTag[0].match(/href=["']([^"']+)["']/i)?.[1];
      if (
        href &&
        href.startsWith('at://') &&
        (href.includes('/site.standard.document/') ||
          href.includes('/site.standard.publication/')) &&
        !standardSites.includes(href)
      ) {
        standardSites.push(href);
      }
    }

    // No feed link tags: probe links in the page body that point at a feed
    // (timkellogg.me links /blog/atom.xml only from its body), then guess common
    // root paths, MAX_DISCOVER_PROBES in all, stopping at the first that answers
    // as a feed. A link the site shows comes first: it's better evidence than a
    // guess. Body links resolve against where redirects ended.
    if (feeds.length === 0) {
      const pageUrl = response.url || siteUrl;
      const probes = feedAnchorCandidates(text, pageUrl);
      for (const path of COMMON_FEED_PATHS) {
        const guess = new URL(path, siteUrl).toString();
        if (!probes.includes(guess)) probes.push(guess);
      }
      for (const probe of probes.slice(0, MAX_DISCOVER_PROBES)) {
        if (await looksLikeFeed(probe)) {
          feeds.push(probe);
          break;
        }
      }
    }

    return { kind: 'ok', feeds, standardSites };
  } catch (error) {
    const isTimeout = error instanceof Error && error.name === 'TimeoutError';
    const msg = isTimeout
      ? `Timeout after ${FETCH_TIMEOUT_MS / 1000}s`
      : error instanceof Error
        ? error.message
        : 'Unknown error';
    return { kind: 'error', error: msg };
  }
}

// Marks a failure the YouTube Data API path recorded, as opposed to one from a
// direct fetch of youtube.com/feeds (which 404s from datacenter IPs).
const YOUTUBE_API_ERROR_PREFIX = 'YouTube API: ';

/**
 * Lift the backoff on YouTube feeds whose last failure came from fetching
 * youtube.com directly (a 404, or the old robots.txt disallow), so they're due
 * again now that the Data API answers them, instead of after a backoff of up to
 * 7 days. Failures the API path recorded keep their backoff. Run once at boot
 * when the API is configured; a no-op after the first.
 */
export function releaseYouTubeBackoffs(db: Database): number {
  const result = db.run(
    `UPDATE cache SET next_retry_at = NULL
      WHERE url LIKE '%youtube.com/feeds/videos.xml%'
        AND next_retry_at IS NOT NULL
        AND error_count > 0
        AND (last_error IS NULL OR last_error NOT LIKE ?)`,
    [`${YOUTUBE_API_ERROR_PREFIX}%`]
  );
  if (result.changes > 0) {
    console.log(
      `[Proxy] YouTube API: released ${result.changes} feed(s) from direct-fetch backoff`
    );
  }
  return result.changes;
}

export function createApp(db: Database, config: AppConfig) {
  const { proxySecret, cacheTtlMs, staleTtlMs, defaultLimit } = config;
  const batchInlineFetchBudgetMs = config.batchInlineFetchBudgetMs ?? BATCH_INLINE_FETCH_BUDGET_MS;
  const firehoseRelistMs = config.firehoseRelistMs ?? FIREHOSE_RELIST_MS;
  const robots = config.robots ?? null;
  const youtube = config.youtube ?? null;
  if (youtube) releaseYouTubeBackoffs(db);
  if (config.webBotAuth !== undefined) configureWebBotAuth(config.webBotAuth);

  // The durable-log generation token, read once (minted in initDatabase). Stable
  // for the process lifetime; returned in every feed response so clients can
  // detect a DB recreation and discard stale cursors.
  const itemsGeneration =
    db
      .query<{ value: string }, []>(`SELECT value FROM sync_state WHERE key = 'items_generation'`)
      .get()?.value ?? '';

  // Default: firehose absent → unhealthy, nothing subscribed (serve path keeps
  // its existing age-based refresh behavior).
  const getFirehoseStatus =
    config.getFirehoseStatus ??
    (() => ({
      healthy: false,
      connected: false,
      subscribedDids: 0,
      lastEventAt: null,
      reconnectAttempts: 0,
      cursor: null,
      isSubscribed: () => false,
    }));

  // Track in-flight fetches to avoid duplicate requests
  const inFlight = new Map<string, Promise<ParsedFeed | null>>();
  // Same idea for /extract: collapse concurrent extractions of the same URL.
  const inFlightExtract = new Map<string, Promise<ExtractedArticle>>();
  // PDFs the extractor Worker failed on, by url hash (see PDF_FAILURE_CACHE_TTL_MS).
  // In memory: losing it on a restart costs one more parse per failing PDF.
  const pdfFailures = new Map<string, { error: string; expiresAt: number }>();
  // And for standard.site document fetches, keyed by author DID.
  const inFlightDocs = new Map<string, Promise<ProxyDocument[] | null>>();
  // Collapse concurrent social-context lookups for the same link post.
  const inFlightContext = new Map<string, Promise<SocialContext>>();
  // Collapse concurrent mention enrichments for the same normalized URL.
  const inFlightMentions = new Map<string, Promise<void>>();
  // Which of those in-flight enrichments will resolve the article's document
  // target (see triggerMentionEnrich).
  const inFlightResolvesDoc = new Set<string>();
  // Collapse concurrent feed-discovery probes for the same site URL (uncached:
  // each call fetches the site + HEAD-probes common paths).
  const inFlightDiscover = new Map<string, Promise<DiscoverResult>>();
  // Collapse concurrent lane expansions for the same (url, lane): each does a
  // full Constellation + per-author PDS fan-out before the result is cached.
  const inFlightLane = new Map<string, Promise<MentionLaneItemsResult>>();

  // Bound the heaviest request (fetch + Defuddle DOM build). Per-URL coalescing
  // (inFlightExtract) dedups identical extractions; this caps the number of
  // *distinct* heavy extractions in flight so a burst can't OOM the machine.
  const extractSemaphore = new Semaphore(
    config.extractConcurrency ?? 4,
    config.extractQueueMax ?? 20
  );
  // Background extraction's own, smaller gate, taken before the one above.
  const extractBackgroundSemaphore = new Semaphore(
    config.extractBackgroundConcurrency ?? 1,
    config.extractBackgroundQueueMax ?? 2
  );

  // Opt-in governor on demand-driven feed fetches — see AppConfig. Null means
  // unbounded (the default), so enabling this is a config change, not a code
  // change, and the deploy that introduces it changes nothing on its own.
  const feedFetchSemaphore = config.feedFetchConcurrency
    ? new Semaphore(config.feedFetchConcurrency, config.feedFetchQueueMax ?? 500)
    : null;

  // Fire-and-forget background enrichment of an article's mention breakdown,
  // deduped per normalized URL. The decay gate inside enrichMentions makes most
  // of these no-ops (fresh/settled rows), so callers can trigger liberally.
  //
  // Dedup is by URL *and strength*: a read-path trigger resolves the article's
  // document target while a warm-loop one doesn't, so plain URL dedup would let
  // an in-flight warm enrich swallow the only request that can find a Leaflet
  // comment. A stronger request chains behind the weaker one instead of racing
  // it on the same row.
  function triggerMentionEnrich(
    normUrl: string,
    options: {
      docUri?: string;
      resolveDocument?: boolean;
      wantMeta?: boolean;
      maxAgeMs?: number;
    } = {}
  ): void {
    const pending = inFlightMentions.get(normUrl);
    if (pending && (!options.resolveDocument || inFlightResolvesDoc.has(normUrl))) return;
    if (options.resolveDocument) inFlightResolvesDoc.add(normUrl);
    const run = () => enrichMentions(db, normUrl, options);
    const promise: Promise<void> = (pending ? pending.then(run, run) : run()).finally(() => {
      if (inFlightMentions.get(normUrl) === promise) {
        inFlightMentions.delete(normUrl);
        inFlightResolvesDoc.delete(normUrl);
      }
    });
    inFlightMentions.set(normUrl, promise);
  }

  // Pre-warm mention breakdowns for a freshly refreshed feed's newest items so
  // counts are ready before a reader opens them. Decay-gated + deduped; capped
  // per feed to bound Constellation load.
  const WARM_MENTION_ITEM_CAP = 25;
  function warmFeedItemMentions(feed: ParsedFeed): void {
    for (const item of feed.items.slice(0, WARM_MENTION_ITEM_CAP)) {
      const normUrl = normalizeArticleUrl(item.url);
      // No `resolveDocument`: pre-warming a whole feed must stay Constellation-only.
      // Resolving document targets costs an origin fetch per URL, which the read
      // path pays for the handful of articles someone actually opens.
      if (normUrl) triggerMentionEnrich(normUrl);
    }
  }

  // Write a failed fetch onto the feed's cache row: bump error_count, store the
  // message the reader UI shows, set the backoff. A feed never fetched
  // successfully gets a content-less placeholder row so the failure is still
  // tracked (and reported to the admin's feed health) without any content.
  function recordFetchFailure(
    url: string,
    urlHash: string,
    cached: CachedFeedState | undefined,
    failure: { errorCount: number; errorMessage: string; nextRetryAt: number; now: number }
  ): void {
    const { errorCount, errorMessage, nextRetryAt, now } = failure;
    if (cached) {
      db.run(
        'UPDATE cache SET error_count = ?, last_error = ?, last_error_at = ?, next_retry_at = ? WHERE url_hash = ?',
        [errorCount, errorMessage, now, nextRetryAt, urlHash]
      );
      return;
    }
    const emptyFeed: ParsedFeed = { title: '', items: [], fetchedAt: now };
    db.run(
      `INSERT INTO cache (url_hash, url, parsed_json, cached_at, fetched_at, error_count, last_error, last_error_at, next_retry_at, last_requested_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        urlHash,
        url,
        JSON.stringify(emptyFeed),
        now,
        now,
        errorCount,
        errorMessage,
        now,
        nextRetryAt,
        now,
      ]
    );
  }

  // What a failed (or skipped) fetch hands back: the cached feed if it holds
  // real content, never an error placeholder, and nothing when the caller
  // didn't want the blob anyway.
  function contentIfReal(
    cached: CachedFeedState | undefined,
    wantParsed: boolean
  ): ParsedFeed | null {
    if (!wantParsed || !cached?.parsed_json) return null;
    const cachedFeed = JSON.parse(cached.parsed_json) as ParsedFeed;
    return cachedFeed.items.length > 0 || cachedFeed.title !== '' ? cachedFeed : null;
  }

  /**
   * `wantParsed=false` (warm loop only) means the caller will discard the
   * return value: every path that would JSON.parse the cached blob purely to
   * return it resolves null instead, and `cached` may omit `parsed_json`
   * entirely. All cache side effects are identical in both modes. A demand
   * caller that joins a warm fetch via the inFlight map can therefore see null
   * from a healthy refresh — every such caller already treats null as "serve
   * prior content", which the refresh has just updated.
   */
  async function fetchParseAndCache(
    url: string,
    urlHash: string,
    cached?: CachedFeedState,
    wantParsed = true
  ): Promise<ParsedFeed | null> {
    const now = Date.now();
    const parserIsCurrent = cached?.parser_version === FEED_PARSER_VERSION;
    const parserUpgradeNeedsAttempt =
      cached !== undefined &&
      !parserIsCurrent &&
      cached.parser_upgrade_attempted_version !== FEED_PARSER_VERSION;

    // A parser upgrade gets one unconditional attempt even if the previous
    // parser's last fetch put this feed in backoff. Once attempted, any failure
    // below writes a new backoff and subsequent requests respect it.
    if (cached?.next_retry_at && now < cached.next_retry_at && !parserUpgradeNeedsAttempt) {
      console.log(
        `[Proxy] ${url}: in backoff until ${new Date(cached.next_retry_at).toISOString()}, skipping fetch`
      );
      return wantParsed && cached.parsed_json
        ? (JSON.parse(cached.parsed_json) as ParsedFeed)
        : null;
    }

    if (parserUpgradeNeedsAttempt) {
      db.run('UPDATE cache SET parser_upgrade_attempted_version = ? WHERE url_hash = ?', [
        FEED_PARSER_VERSION,
        urlHash,
      ]);
    }

    // A YouTube feed answered by the Data API spends quota on every refresh, so
    // a success parks it until youtube.minRefreshMs from now (next_retry_at with
    // error_count 0): the warm loop's due-scan and the backoff check above both
    // already honour that, so neither the crawl nor a reader's request re-asks
    // sooner, and the feed doesn't sit at the front of every due-scan.
    const youtubeTarget = youtube ? parseYouTubeFeedUrl(url) : null;
    const scheduleYouTubeRefresh = (): void => {
      if (!youtube || !youtubeTarget) return;
      db.run('UPDATE cache SET next_retry_at = ? WHERE url_hash = ?', [
        now + youtube.minRefreshMs,
        urlHash,
      ]);
    };

    // robots.txt: the crawl is Skyreader acting on its own schedule, so it asks
    // first. A disallow is recorded like a site-side block (same marker the
    // reader UI keys on) and re-checked after ROBOTS_DISALLOW_RETRY_MS. The
    // user-initiated fetches (/extract, /discover) don't come through here.
    const recordRobotsDisallow = (errorMessage: string): void => {
      console.error(`[Proxy] ${url}: ${errorMessage} (retry in 24h)`);
      recordFetchFailure(url, urlHash, cached, {
        errorCount: (cached?.error_count || 0) + 1,
        errorMessage,
        nextRetryAt: now + ROBOTS_DISALLOW_RETRY_MS,
        now,
      });
    };

    // (An API-backed YouTube feed fetches nothing from youtube.com.)
    if (robots && !youtubeTarget) {
      const verdict = await robots.check(url);
      if (!verdict.allowed) {
        recordRobotsDisallow(describeRobotsDisallow(url, verdict.matchedPattern));
        return contentIfReal(cached, wantParsed);
      }
      if (verdict.crawlDelayMs > 0) {
        const host = hostOf(url) ?? url;
        const wait = robots.reserveSlot(host, verdict.crawlDelayMs, CRAWL_DELAY_MAX_WAIT_MS);
        if (wait === null) {
          // Our turn on this host is too far off to hold a worker for. Not an
          // error: nothing is written, the next cycle simply tries again.
          console.log(
            `[Proxy] ${url}: crawl-delay ${verdict.crawlDelayMs / 1000}s, host busy — deferring to next cycle`
          );
          return contentIfReal(cached, wantParsed);
        }
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }

    const headers: Record<string, string> = { ...FETCH_HEADERS };

    if (parserIsCurrent && cached?.etag) headers['If-None-Match'] = cached.etag;
    if (parserIsCurrent && cached?.last_modified) {
      headers['If-Modified-Since'] = cached.last_modified;
    }

    try {
      const response = youtubeTarget
        ? await youtube!.fetchFeed(youtubeTarget, url)
        : await fetchUpstream(url, headers, {
            // A redirect leaves the URL robots.txt was consulted for, and the
            // target's own rules are the ones that govern it — without this a feed
            // that 301s into a disallowed path (or onto another host entirely) is
            // crawled anyway, which is exactly the standing this whole path exists
            // to keep. Crawl-delay is deliberately not re-applied per hop: the slot
            // for this fetch is already reserved, and sleeping mid-redirect would
            // hold a warm worker well past the budget that reservation bought.
            onRedirect: robots
              ? async (target) => {
                  const verdict = await robots.check(target);
                  if (!verdict.allowed) {
                    throw new RobotsDisallowedError(target, verdict.matchedPattern);
                  }
                }
              : undefined,
          });

      if (response.status === 304 && cached) {
        // Success: reset error tracking
        db.run(
          'UPDATE cache SET fetched_at = ?, error_count = 0, last_error = NULL, last_error_at = NULL, next_retry_at = NULL WHERE url_hash = ?',
          [now, urlHash]
        );
        return wantParsed && cached.parsed_json
          ? (JSON.parse(cached.parsed_json) as ParsedFeed)
          : null;
      }

      if (!response.ok) {
        const errorType = classifyError(response.status);
        const newErrorCount = (cached?.error_count || 0) + 1;
        // A 403 means the site is blocking our fetcher — store the explanatory
        // message so the reader UI can say so. Other statuses keep the compact
        // "HTTP n" form (downstream classifies them by code).
        const failure = describeFetchFailure(response.status, url);
        const errorMessage = youtubeTarget
          ? `${YOUTUBE_API_ERROR_PREFIX}HTTP ${response.status}`
          : failure.blocked
            ? failure.error
            : `HTTP ${response.status}`;

        let nextRetryAt: number;
        if (errorType === 'permanent') {
          nextRetryAt = now + PERMANENT_ERROR_DELAY_MS;
          console.error(`[Proxy] ${url}: ${errorMessage} (permanent error, retry in 7 days)`);
        } else if (errorType === 'recoverable' && newErrorCount >= MAX_RECOVERABLE_ERRORS) {
          nextRetryAt = now + PERMANENT_ERROR_DELAY_MS;
          console.error(`[Proxy] ${url}: ${errorMessage} (max errors reached, retry in 7 days)`);
        } else {
          nextRetryAt = now + calculateBackoff(newErrorCount);
          console.error(
            `[Proxy] ${url}: ${errorMessage} (${errorType}, retry at ${new Date(nextRetryAt).toISOString()})`
          );
        }

        recordFetchFailure(url, urlHash, cached, {
          errorCount: newErrorCount,
          errorMessage,
          nextRetryAt,
          now,
        });
        return contentIfReal(cached, wantParsed);
      }

      const content = await readResponseWithLimit(response, MAX_RESPONSE_SIZE_BYTES);
      const etag = response.headers.get('ETag');
      const lastModified = response.headers.get('Last-Modified');

      // No-change fast path: a 200 whose bytes are identical to the last parse
      // (common for the many feeds that send no validators, so never 304). Skip
      // parse/serialize/rewrite/retention entirely — items can't have changed —
      // and just bump freshness + validators + error state, mirroring the 304
      // branch. Requires a current parser: a version bump must re-parse even an
      // unchanged body, and NULL body_hash (pre-migration rows) never matches.
      const bodyHash = hashFeedBody(content);
      if (cached && parserIsCurrent && cached.body_hash === bodyHash) {
        db.run(
          `UPDATE cache SET fetched_at = ?, etag = ?, last_modified = ?,
                  error_count = 0, last_error = NULL, last_error_at = NULL, next_retry_at = NULL
            WHERE url_hash = ?`,
          [now, etag, lastModified, urlHash]
        );
        scheduleYouTubeRefresh();
        return wantParsed && cached.parsed_json
          ? (JSON.parse(cached.parsed_json) as ParsedFeed)
          : null;
      }

      let parsed: ParsedFeed;
      try {
        parsed = parseFeed(content, url);
      } catch (parseError) {
        console.error(`[Proxy] ${url}: parse error - ${parseError}`);
        // Track parse errors as recoverable
        const newErrorCount = (cached?.error_count || 0) + 1;
        const nextRetryAt = now + calculateBackoff(newErrorCount);
        const errorMessage = `Parse error: ${parseError}`;

        if (cached) {
          db.run(
            'UPDATE cache SET error_count = ?, last_error = ?, last_error_at = ?, next_retry_at = ? WHERE url_hash = ?',
            [newErrorCount, errorMessage, now, nextRetryAt, urlHash]
          );
        }

        return contentIfReal(cached, wantParsed);
      }

      const parsedJson = JSON.stringify(parsed);

      // Success: save feed and reset error tracking.
      // last_requested_at is set only on insert (a fresh user-request miss) and
      // deliberately NOT in DO UPDATE, so warm-loop refreshes preserve the real
      // last-requested time rather than keeping abandoned feeds alive forever.
      db.run(
        `INSERT INTO cache (url_hash, url, parsed_json, parser_version, parser_upgrade_attempted_version, etag, last_modified, cached_at, fetched_at, error_count, last_error, last_error_at, next_retry_at, last_requested_at, body_hash)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)
				ON CONFLICT(url_hash) DO UPDATE SET
					parsed_json = excluded.parsed_json,
					parser_version = excluded.parser_version,
					parser_upgrade_attempted_version = excluded.parser_upgrade_attempted_version,
					etag = excluded.etag,
					last_modified = excluded.last_modified,
					cached_at = excluded.cached_at,
					fetched_at = excluded.fetched_at,
					error_count = 0,
					last_error = NULL,
					last_error_at = NULL,
					next_retry_at = NULL,
					body_hash = excluded.body_hash`,
        [
          urlHash,
          url,
          parsedJson,
          FEED_PARSER_VERSION,
          FEED_PARSER_VERSION,
          etag,
          lastModified,
          now,
          now,
          now,
          bodyHash,
        ]
      );

      // Retain the parsed items in the durable log (write → cap). Every parse
      // path funnels through here — fresh MISS, REVALIDATED, and the warm-loop
      // refresh — so retention accumulates continuously while the feed is warm.
      // (The 304 path above writes nothing new, preserving existing seqs.)
      writeFeedItems(
        db,
        urlHash,
        parsed.items,
        now,
        cached !== undefined && cached.parser_version !== FEED_PARSER_VERSION
      );
      scheduleYouTubeRefresh();

      return parsed;
    } catch (error) {
      // A disallowed redirect target is a robots verdict, not a network fault:
      // same marker and same daily re-check as the pre-fetch disallow.
      if (error instanceof RobotsDisallowedError) {
        recordRobotsDisallow(error.message);
        return contentIfReal(cached, wantParsed);
      }

      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      const isTooLarge = error instanceof ResponseTooLargeError;
      const msg = isTimeout
        ? `Timeout after ${FETCH_TIMEOUT_MS / 1000}s`
        : error instanceof Error
          ? error.message
          : 'Unknown error';
      console.error(`[Proxy] ${url}: fetch error - ${msg}`);

      // Response too large is treated as permanent (feed unlikely to shrink)
      // Network/timeout errors are transient, apply backoff
      const newErrorCount = (cached?.error_count || 0) + 1;
      const nextRetryAt = isTooLarge
        ? now + PERMANENT_ERROR_DELAY_MS
        : now + calculateBackoff(newErrorCount);
      const errorMessage = isTooLarge
        ? msg
        : `${youtubeTarget ? YOUTUBE_API_ERROR_PREFIX : ''}Network error: ${msg}`;

      recordFetchFailure(url, urlHash, cached, {
        errorCount: newErrorCount,
        errorMessage,
        nextRetryAt,
        now,
      });
      return contentIfReal(cached, wantParsed);
    }
  }

  /** Fetch and parse a feed, keeping nothing of it. */
  async function readForPreview(url: string): Promise<ParsedFeed | null> {
    try {
      const youtubeTarget = youtube ? parseYouTubeFeedUrl(url) : null;
      const response = youtubeTarget
        ? await youtube!.fetchFeed(youtubeTarget, url)
        : await fetchUpstream(url, { ...FETCH_HEADERS });
      if (!response.ok) return null;
      return parseFeed(await readResponseWithLimit(response, MAX_RESPONSE_SIZE_BYTES), url);
    } catch (error) {
      console.error(`[Proxy] ${url}: preview error - ${error}`);
      return null;
    }
  }

  // Start (or join) a coalesced fetch for this feed and return the shared
  // in-flight promise. Concurrent callers for the same urlHash reuse one
  // upstream fetch instead of each firing their own. fetchParseAndCache never
  // throws and writes its own cache side effects, so the returned promise is
  // safe to either await or leave running.
  function startCoalescedFetch(
    url: string,
    urlHash: string,
    cached?: CacheRow
  ): Promise<ParsedFeed | null> {
    const existing = inFlight.get(urlHash);
    if (existing) return existing;

    const promise = (
      feedFetchSemaphore
        ? fetchWithFeedPermit(url, urlHash, cached)
        : fetchParseAndCache(url, urlHash, cached)
    ).finally(() => {
      inFlight.delete(urlHash);
    });

    inFlight.set(urlHash, promise);
    return promise;
  }

  /**
   * `fetchParseAndCache` behind the demand-driven fetch governor.
   *
   * Shedding here returns null rather than throwing, because every caller
   * already has a correct answer for "no fresh content": the batch path serves
   * the prior cached feed as STALE, and a background refresh simply doesn't
   * happen this round. Critically it records NO error and sets NO backoff — the
   * feed is fine, we just declined to fetch it right now, and marking it broken
   * would surface a bogus error badge to every subscriber.
   */
  async function fetchWithFeedPermit(
    url: string,
    urlHash: string,
    cached?: CacheRow
  ): Promise<ParsedFeed | null> {
    try {
      await feedFetchSemaphore!.acquire();
    } catch (err) {
      if (err instanceof OverloadError) return null;
      throw err;
    }
    try {
      return await fetchParseAndCache(url, urlHash, cached);
    } finally {
      feedFetchSemaphore!.release();
    }
  }

  function triggerBackgroundRefresh(url: string, urlHash: string, cached?: CacheRow): void {
    startCoalescedFetch(url, urlHash, cached);
  }

  // Resolve to the promise's value, or to null if it doesn't settle within ms.
  // The underlying promise keeps running after a timeout — callers rely on that
  // to let a background fetch warm the cache. The timer is always cleared so we
  // don't leak it once the promise settles.
  function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        }
      );
    });
  }

  // Mark that a client just asked for this feed, so the warm loop knows it's
  // still part of the active working set. No-op if the row doesn't exist yet
  // (a cold miss) — fetchParseAndCache seeds last_requested_at on insert.
  function recordRequest(urlHash: string, now: number): void {
    db.run('UPDATE cache SET last_requested_at = ? WHERE url_hash = ?', [now, urlHash]);
  }

  // Warm loop config (defaults keep the active set fresh well inside cacheTtlMs).
  // Mirror index.ts's production default: leave a ~2-interval margin (assuming the
  // default 60s tick) below the TTL, but never less than half the TTL. For a 300s
  // TTL this is 180s, giving ~120s of headroom before a refreshed feed could expire.
  const warmRefreshThresholdMs =
    config.warmRefreshThresholdMs ?? Math.max(cacheTtlMs - 120_000, Math.floor(cacheTtlMs / 2));
  const warmActiveWindowMs = config.warmActiveWindowMs ?? 14 * 24 * 60 * 60 * 1000;
  const warmBatchCap = config.warmBatchCap ?? 200;
  const warmConcurrency = config.warmConcurrency ?? 8;
  const warmIntervalMs = config.warmIntervalMs ?? 60_000;
  const warmTargetCycleMs = config.warmTargetCycleMs ?? DEFAULT_WARM_TARGET_CYCLE_MS;
  const warmMentionsEnabled = config.warmMentionsEnabled ?? false;

  // Surface silent warm-loop saturation: when a tick fills the batch cap there
  // may be more feeds/authors due for refresh than we can cover, so the oldest
  // can go stale before their turn. Warn (throttled) with the real backlog so the
  // degradation isn't invisible — the fix is raising the cap/concurrency.
  const WARM_SATURATION_WARN_THROTTLE_MS = 5 * 60 * 1000;
  let lastFeedSaturationWarn = 0;
  let lastDocSaturationWarn = 0;

  // Proactively re-fetch feeds that are about to go stale so user requests land
  // on a fresh cache (a HIT) instead of triggering a blocking upstream fetch.
  // Reuses the on-demand fetch path (and its circuit breaker / conditional
  // requests) and dedups against in-flight refreshes via the same inFlight map.
  /**
   * Observed crawl cycle: how far behind the warmer actually is, measured rather
   * than modelled.
   *
   * The warmer takes the oldest feeds first (`ORDER BY fetched_at ASC`), so the
   * age of the OLDEST still-eligible feed is, by construction, how long a full
   * pass is currently taking. That beats computing `feeds x interval / cap`,
   * because the real number absorbs everything the formula ignores: ticks that
   * overran, slow upstreams holding concurrency slots, feeds skipped this pass.
   *
   * Two exclusions, both deliberate:
   *   - Anything with a pending retry (see CRAWL_CYCLE_SQL): a broken feed's
   *     fetched_at is its last SUCCESS, so it would read as weeks behind both
   *     while in backoff and in the minute after it lapses. Erroring feeds are
   *     the error stats' to count, not the cycle's.
   *   - `fetched_at = 0`, i.e. never fetched. A feed the crawl set registered
   *     seconds ago starts at 0, which would read as "infinitely behind" the
   *     moment anyone subscribes to something new.
   */
  function crawlCycle(now: number): { cycleMs: number; active: number } {
    const row = db
      .query<{ oldest: number | null; active: number }, [number]>(CRAWL_CYCLE_SQL)
      .get(now - warmActiveWindowMs);
    return {
      cycleMs: row?.oldest ? now - row.oldest : 0,
      active: row?.active ?? 0,
    };
  }

  async function warmStaleFeeds(): Promise<number> {
    const now = Date.now();
    // Deliberately NOT `SELECT *`: the batch is up to WARM_BATCH_CAP rows and
    // `parsed_json` is a whole serialised feed (up to K=200 items with bodies).
    // Selecting it here held the entire batch's feed content live for the whole
    // tick — hundreds of MB on a large crawl set, and the OOM that took the prod
    // box down on 2026-08-20. The worker re-reads the one row it needs instead,
    // so at most WARM_CONCURRENCY blobs are resident at a time.
    const rows = db
      .query<Pick<CacheRow, 'url_hash' | 'url'>, [number, number, number, number, number, number]>(
        WARM_DUE_FEEDS_SQL
      )
      .all(
        FEED_PARSER_VERSION,
        FEED_PARSER_VERSION,
        now - warmRefreshThresholdMs,
        now,
        now - warmActiveWindowMs,
        warmBatchCap
      );

    if (rows.length === 0) return 0;

    if (now - lastFeedSaturationWarn > WARM_SATURATION_WARN_THROTTLE_MS) {
      const cycle = crawlCycle(now);
      if (cycle.cycleMs > warmTargetCycleMs) {
        lastFeedSaturationWarn = now;
        console.warn(
          `[Proxy] Crawl cycle ${Math.round(cycle.cycleMs / 60000)}m exceeds the ` +
            `${Math.round(warmTargetCycleMs / 60000)}m target: ${cycle.active} active feed(s) at ` +
            `${warmBatchCap}/tick every ${warmIntervalMs / 1000}s. New items reach readers up to a ` +
            `cycle late. Cycle ~= feeds x interval / cap, so raise WARM_BATCH_CAP to ` +
            `~${Math.ceil((cycle.active * warmIntervalMs) / warmTargetCycleMs)} to hit the target, ` +
            `or raise WARM_TARGET_CYCLE_SECONDS if this cadence is acceptable.`
        );
      }
    }

    const queue = [...rows];
    let refreshed = 0;

    // One prepared statement shared by the workers. `.get()` is synchronous and
    // returns before any await, so concurrent workers never interleave inside it.
    // parsed_json is read ONLY when mention warming will consume the parsed
    // result — otherwise the warm path never touches the blob: fetchParseAndCache
    // with wantParsed=false skips every JSON.parse whose output would be
    // discarded, which together with the body-hash fast path is what makes a
    // no-change refresh cheap.
    const readCacheRow = db.query<CachedFeedState, [string]>(
      warmMentionsEnabled
        ? 'SELECT * FROM cache WHERE url_hash = ?'
        : `SELECT url_hash, url, parser_version, parser_upgrade_attempted_version,
                  etag, last_modified, cached_at, fetched_at, error_count,
                  last_error, last_error_at, next_retry_at, last_requested_at, body_hash
             FROM cache WHERE url_hash = ?`
    );

    async function worker(): Promise<void> {
      for (let row = queue.shift(); row; row = queue.shift()) {
        // Skip feeds an on-demand request is already refreshing.
        if (inFlight.has(row.url_hash)) continue;
        // Read the row for THIS feed only, at the moment it is about to be
        // fetched — see the note on the query above.
        const cached = readCacheRow.get(row.url_hash) ?? undefined;
        const promise = fetchParseAndCache(
          row.url,
          row.url_hash,
          cached,
          /* wantParsed */ warmMentionsEnabled
        ).finally(() => {
          inFlight.delete(row.url_hash);
        });
        inFlight.set(row.url_hash, promise);
        try {
          const feed = await promise;
          refreshed++;
          // Pre-warm Phase 5 mention counts for this feed's items (decay-gated).
          if (feed && warmMentionsEnabled) warmFeedItemMentions(feed);
        } catch {
          // fetchParseAndCache already records errors/backoff; never let one
          // bad feed abort the warm tick.
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(warmConcurrency, queue.length) }, worker));

    return refreshed;
  }

  // --- standard.site documents -------------------------------------------------
  // Mirrors fetchParseAndCache for an author's resolved document list: circuit
  // breaker on backoff, fetch + resolve via fetchDocumentsForAuthor, persist, and
  // fall back to stale-but-real content on error.

  async function fetchAndCacheDocuments(
    did: string,
    cached?: DocumentCacheRow
  ): Promise<ProxyDocument[] | null> {
    const now = Date.now();

    // Circuit breaker: respect backoff window.
    if (cached?.next_retry_at && now < cached.next_retry_at) {
      // Rows may already carry the old seven-day tier from before this guard
      // shipped. A current reader is itself the signal to shorten that freeze;
      // persist the clamp so a later poll can retry even if this process exits.
      if (
        cached.last_requested_at &&
        cached.last_requested_at > now - warmActiveWindowMs &&
        cached.next_retry_at > now + ACTIVE_DOCUMENT_BACKOFF_MAX_MS
      ) {
        cached.next_retry_at = now + ACTIVE_DOCUMENT_BACKOFF_MAX_MS;
        db.run('UPDATE document_cache SET next_retry_at = ? WHERE did = ?', [
          cached.next_retry_at,
          did,
        ]);
      }
      return cached.documents_json ? (JSON.parse(cached.documents_json) as ProxyDocument[]) : null;
    }

    try {
      const documents = await fetchDocumentsForAuthor(db, did);
      const documentsJson = JSON.stringify(documents);

      // last_requested_at only set on insert (a real client miss), not on the
      // warm-loop refresh path — same rationale as the feed cache.
      db.run(
        `INSERT INTO document_cache (did, documents_json, cached_at, fetched_at, listed_at, error_count, last_error, last_error_at, next_retry_at, last_requested_at)
				VALUES (?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?)
				ON CONFLICT(did) DO UPDATE SET
					documents_json = excluded.documents_json,
					cached_at = excluded.cached_at,
					fetched_at = excluded.fetched_at,
					listed_at = excluded.listed_at,
					error_count = 0,
					last_error = NULL,
					last_error_at = NULL,
					next_retry_at = NULL`,
        [did, documentsJson, now, now, now, now]
      );

      return documents;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      const newErrorCount = (cached?.error_count || 0) + 1;
      let nextRetryAt =
        newErrorCount >= MAX_RECOVERABLE_ERRORS
          ? now + PERMANENT_ERROR_DELAY_MS
          : now + calculateBackoff(newErrorCount);
      if (cached?.last_requested_at && cached.last_requested_at > now - warmActiveWindowMs) {
        nextRetryAt = Math.min(nextRetryAt, now + ACTIVE_DOCUMENT_BACKOFF_MAX_MS);
      }
      console.error(
        `[Proxy] documents ${did}: ${msg} (retry at ${new Date(nextRetryAt).toISOString()})`
      );

      if (cached) {
        db.run(
          'UPDATE document_cache SET error_count = ?, last_error = ?, last_error_at = ?, next_retry_at = ? WHERE did = ?',
          [newErrorCount, msg, now, nextRetryAt, did]
        );
      } else {
        db.run(
          `INSERT INTO document_cache (did, documents_json, cached_at, fetched_at, listed_at, error_count, last_error, last_error_at, next_retry_at, last_requested_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [did, '[]', now, now, now, newErrorCount, msg, now, nextRetryAt, now]
        );
      }

      // Serve stale-but-real documents if we have them.
      if (cached?.documents_json) {
        const stale = JSON.parse(cached.documents_json) as ProxyDocument[];
        if (stale.length > 0) return stale;
      }
      return null;
    }
  }

  // Start (or join) a coalesced document fetch for this author and return the
  // shared in-flight promise. Mirrors startCoalescedFetch for feeds: concurrent
  // callers for the same DID reuse one upstream list instead of each firing
  // their own. Safe to await or leave running.
  function startCoalescedDocumentFetch(
    did: string,
    cached?: DocumentCacheRow
  ): Promise<ProxyDocument[] | null> {
    const existing = inFlightDocs.get(did);
    if (existing) return existing;

    const promise = fetchAndCacheDocuments(did, cached).finally(() => {
      inFlightDocs.delete(did);
    });

    inFlightDocs.set(did, promise);
    return promise;
  }

  function triggerBackgroundDocumentRefresh(did: string, cached?: DocumentCacheRow): void {
    startCoalescedDocumentFetch(did, cached);
  }

  function recordDocumentRequest(did: string, now: number): void {
    db.run('UPDATE document_cache SET last_requested_at = ? WHERE did = ?', [now, did]);
  }

  // Proactively refresh active authors' documents before they go stale, mirroring
  // warmStaleFeeds.
  async function warmStaleDocuments(): Promise<number> {
    const now = Date.now();
    // Same reasoning as warmStaleFeeds: `SELECT *` would hold every author's
    // whole serialised document set live for the tick.
    const rows = db
      .query<Pick<DocumentCacheRow, 'did'>, [number, number, number, number]>(
        WARM_DUE_DOCUMENTS_SQL
      )
      .all(now - warmRefreshThresholdMs, now, now - warmActiveWindowMs, warmBatchCap);

    if (rows.length === 0) return 0;

    if (
      rows.length >= warmBatchCap &&
      now - lastDocSaturationWarn > WARM_SATURATION_WARN_THROTTLE_MS
    ) {
      lastDocSaturationWarn = now;
      const eligible = db
        .query<{ count: number }, [number, number, number]>(
          `SELECT COUNT(*) as count FROM document_cache
					WHERE fetched_at < ?
						AND (next_retry_at IS NULL OR next_retry_at < ?)
						AND last_requested_at IS NOT NULL
						AND last_requested_at > ?`
        )
        .get(now - warmRefreshThresholdMs, now, now - warmActiveWindowMs);
      const total = eligible?.count ?? rows.length;
      if (total > warmBatchCap) {
        const ticks = Math.ceil(total / warmBatchCap);
        console.warn(
          `[Proxy] Document warm cycle: ${total} author set(s) due at ${warmBatchCap}/tick ` +
            `every ${warmIntervalMs / 1000}s — a full pass takes ~${ticks} tick(s), so ` +
            `documents missed by the firehose surface up to that late. This lane only ` +
            `carries the load while the firehose is down; raise WARM_BATCH_CAP only if ` +
            `that staleness is actually hurting readers.`
        );
      }
    }

    const queue = [...rows];
    let refreshed = 0;

    const readDocumentRow = db.query<DocumentCacheRow, [string]>(
      'SELECT * FROM document_cache WHERE did = ?'
    );

    async function worker(): Promise<void> {
      for (let row = queue.shift(); row; row = queue.shift()) {
        if (inFlightDocs.has(row.did)) continue;
        const cached = readDocumentRow.get(row.did) ?? undefined;
        const promise = fetchAndCacheDocuments(row.did, cached).finally(() => {
          inFlightDocs.delete(row.did);
        });
        inFlightDocs.set(row.did, promise);
        try {
          await promise;
          refreshed++;
        } catch {
          // errors already recorded in fetchAndCacheDocuments
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(warmConcurrency, queue.length) }, worker));
    return refreshed;
  }

  // Read items from the durable log, falling back to the parsed blob when the log
  // has nothing for this feed yet. The fallback covers two transitional cases:
  // a legacy `cache` row predating retention, and a stale blob served on a failed
  // refresh before any successful retain. It only fires when feed_items has *no*
  // rows for the feed (a drained-to-empty cursor legitimately returns 0). Once a
  // successful parse populates feed_items, the cursor path takes over for good.
  function readFeedItems(urlHash: string, feed: ParsedFeed, q: FeedItemsQuery): FeedItemsResult {
    const result = queryFeedItems(db, urlHash, q);
    if (result.items.length === 0 && feed.items.length > 0) {
      const exists = db
        .query<{ x: number }, [string]>('SELECT 1 AS x FROM feed_items WHERE url_hash = ? LIMIT 1')
        .get(urlHash);
      if (!exists) {
        // feed_items genuinely has no rows for this feed yet (a legacy cache row
        // predating retention, or a stale blob served on a failed refresh before
        // any successful retain). The normal write path only runs on a 200 parse,
        // so a feed that only ever cache-HITs or 304s would never populate the log
        // — pinning the client to this fallback (cursor=null) forever, so it keeps
        // sending since_guids and never advances to the seq cursor. Seed the log
        // from the blob right here (this is the universal read choke point, hit by
        // every cache status), then re-run the query so the response carries a real
        // cursor and the durable-log path takes over from the next poll on.
        writeFeedItems(db, urlHash, feed.items, Date.now());
        return queryFeedItems(db, urlHash, q);
      }
    }
    return result;
  }

  const app = new Hono<{ Variables: { requestId: string } }>();

  // Cross-service correlation. The backend Worker stamps X-Request-Id on every
  // proxy call (backend/src/services/feed-proxy-client.ts); we adopt it, echo it
  // back on the response, and tag anything we report with it — so one id follows
  // a slow feed fetch from the Worker's request line into this process's error.
  // A direct caller without the header still gets an id, just an unlinked one.
  app.use('*', async (c, next) => {
    const inbound = c.req.header('X-Request-Id');
    const requestId =
      inbound && /^[A-Za-z0-9_-]{8,64}$/.test(inbound) ? inbound : crypto.randomUUID();
    c.set('requestId', requestId);
    await next();
    try {
      c.header('X-Request-Id', requestId);
    } catch {
      // A handler that returns an upstream `Response` directly has immutable
      // headers. Echoing the id is a convenience; never fail a good response for it.
    }
  });

  // Report any error that escapes a route handler to Sentry, then answer 500.
  // Routes handle their own expected failures (upstream 502s, 503 load-shed,
  // 4xx validation) and return before this fires; this catches the unexpected —
  // a thrown bug, an unhandled rejection inside a handler — so it surfaces in
  // Sentry instead of vanishing into a bare 500. No-op send when Sentry is off.
  app.onError((err, c) => {
    const requestId = c.get('requestId');
    console.error(
      `[Proxy] Unhandled error on ${c.req.method} ${c.req.path} (requestId=${requestId}):`,
      err
    );
    reportError(err, {
      tags: { source: 'route', ...(requestId ? { requestId } : {}) },
      extra: { method: c.req.method, path: c.req.path },
    });
    return c.json({ error: 'Internal server error' }, 500);
  });

  // Health check (no auth). `version` is the deployed commit — the post-deploy
  // smoke check asserts it matches the SHA it just shipped, which proves the new
  // code is serving rather than just that something answers.
  app.get('/health', (c) => {
    const cacheCount = db.query<{ count: number }, []>('SELECT COUNT(*) as count FROM cache').get();
    return c.json({
      status: 'ok',
      version: VERSION,
      timestamp: Date.now(),
      cachedFeeds: cacheCount?.count || 0,
    });
  });

  // Stats endpoint
  app.get('/stats', (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const now = Date.now();
    const total = db.query<{ count: number }, []>('SELECT COUNT(*) as count FROM cache').get();
    const fresh = db
      .query<{ count: number }, [number]>(
        'SELECT COUNT(*) as count FROM cache WHERE fetched_at > ?'
      )
      .get(now - cacheTtlMs);
    const stale = db
      .query<{ count: number }, [number, number]>(
        'SELECT COUNT(*) as count FROM cache WHERE fetched_at <= ? AND fetched_at > ?'
      )
      .get(now - cacheTtlMs, now - staleTtlMs);

    // Error statistics
    const inError = db
      .query<{ count: number }, []>('SELECT COUNT(*) as count FROM cache WHERE error_count > 0')
      .get();
    const inBackoff = db
      .query<{ count: number }, [number]>(
        // error_count > 0: an API-backed YouTube feed parks its next refresh in
        // next_retry_at after a success, and that isn't a backoff.
        'SELECT COUNT(*) as count FROM cache WHERE next_retry_at > ? AND error_count > 0'
      )
      .get(now);
    // Parked: feeds the crawler now retries at most daily — a permanent HTTP
    // error or robots.txt disallow (parked on the first hit), or a transient one
    // whose backoff has grown to the 24h ceiling. Graded by the gap between the
    // failure and its retry, which is fixed at write time, rather than by
    // next_retry_at alone, which shrinks as the backoff runs down.
    const permanentErrors = db
      .query<{ count: number }, [number]>(STATS_PARKED_SQL)
      .get(MAX_DELAY_MS);

    const activeDocumentCutoff = now - warmActiveWindowMs;
    const activeDocuments = db
      .query<{ count: number }, [number]>(STATS_DOCUMENTS_ACTIVE_SQL)
      .get(activeDocumentCutoff);
    const frozenDocuments = db
      .query<{ count: number }, [number, number]>(STATS_DOCUMENTS_FROZEN_SQL)
      .get(activeDocumentCutoff, now - 2 * firehoseRelistMs);
    const documentBackoff = db
      .query<{ count: number }, [number, number]>(STATS_DOCUMENTS_BACKOFF_SQL)
      .get(activeDocumentCutoff, now);
    const firehose = getFirehoseStatus();

    // Ingest push (see ingest-push.ts). `pending` is the outbox backlog — the
    // number that should hover near zero once a push cycle keeps up.
    const itemCount = db
      .query<{ count: number }, []>('SELECT COUNT(*) as count FROM feed_items')
      .get();
    const pushedCount = db
      .query<{ count: number }, []>('SELECT COUNT(*) as count FROM push_state')
      .get();
    const pendingCount = db.query<{ count: number }, []>(STATS_PENDING_PUSH_SQL).get();

    // Process memory, in MB. Not decoration: this box is a 1 GB singleton whose
    // realistic failure mode is the OOM killer, and `fly status` reports a
    // restarted machine as healthy — the kill only shows up in
    // `fly machine status <id>`. Sampling `rss` here is what turns "is it about
    // to die" into a question you can answer before it does.
    const mem = process.memoryUsage();
    const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);

    return c.json({
      total: total?.count || 0,
      fresh: fresh?.count || 0,
      stale: stale?.count || 0,
      inFlight: inFlight.size,
      memory: {
        rssMb: mb(mem.rss),
        heapUsedMb: mb(mem.heapUsed),
        heapTotalMb: mb(mem.heapTotal),
        externalMb: mb(mem.external),
      },
      ingest: {
        enabled: config.ingestEnabled ?? false,
        items: itemCount?.count || 0,
        pushed: pushedCount?.count || 0,
        pending: pendingCount?.count || 0,
      },
      extract: {
        inUse: extractSemaphore.inUse,
        queued: extractSemaphore.queued,
        background: {
          inUse: extractBackgroundSemaphore.inUse,
          queued: extractBackgroundSemaphore.queued,
        },
      },
      // Identity + etiquette: is the crawl signed, and is robots.txt in force.
      crawler: {
        webBotAuth: webBotAuth
          ? { keyid: webBotAuth.keyid, signatureAgent: webBotAuth.signatureAgent }
          : null,
        robots: robots ? { cachedOrigins: robots.cachedOrigins } : null,
        youtubeApi: youtube ? youtube.stats : null,
      },
      // Observed crawl cycle — how long a full pass over the active feed set is
      // actually taking. This is the freshness number that means something now
      // that reads are served from D1: it bounds how late a newly published item
      // reaches a reader. `fresh`/`stale` above describe the proxy's own cache,
      // which only the pull-through path still reads.
      warm: (() => {
        const cycle = crawlCycle(now);
        return {
          cycleSeconds: Math.round(cycle.cycleMs / 1000),
          targetCycleSeconds: Math.round(warmTargetCycleMs / 1000),
          activeFeeds: cycle.active,
          batchCap: warmBatchCap,
          intervalSeconds: warmIntervalMs / 1000,
        };
      })(),
      // Demand-driven feed fetches. `inFlight` above counts coalesced fetches of
      // any origin; this is specifically the governed subset. `enabled: false`
      // means unbounded — the number to watch before deciding to turn it on.
      feedFetch: feedFetchSemaphore
        ? { enabled: true, inUse: feedFetchSemaphore.inUse, queued: feedFetchSemaphore.queued }
        : { enabled: false },
      // Constellation health from *our* side: breaker state, gate occupancy, and
      // the retry/shed counters. `retriesRecovered` ≫ `failures` means the
      // connection resets are being absorbed rather than blanking adornments.
      constellation: getConstellationStats(),
      cacheTtlSeconds: cacheTtlMs / 1000,
      staleTtlSeconds: staleTtlMs / 1000,
      errors: {
        total: inError?.count || 0,
        inBackoff: inBackoff?.count || 0,
        permanent: permanentErrors?.count || 0,
      },
      firehose: {
        healthy: firehose.healthy,
        connected: firehose.connected ?? false,
        subscribedDids: firehose.subscribedDids ?? 0,
        lastEventAt: firehose.lastEventAt ?? null,
        lastEventAgeSeconds: firehose.lastEventAt
          ? Math.max(0, Math.round((now - firehose.lastEventAt) / 1000))
          : null,
        reconnectAttempts: firehose.reconnectAttempts ?? 0,
        cursorAgeSeconds: firehose.cursor
          ? Math.max(0, Math.round((now - Number(firehose.cursor) / 1000) / 1000))
          : null,
      },
      documents: {
        active: activeDocuments?.count || 0,
        frozen: frozenDocuments?.count || 0,
        inBackoff: documentBackoff?.count || 0,
        relistFloorSeconds: firehoseRelistMs / 1000,
      },
    });
  });

  // Main feed endpoint
  app.get('/feed', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const feedUrl = c.req.query('url');
    const sinceGuidsParam = c.req.query('since_guids');
    const sinceSeqParam = c.req.query('since_seq');
    const generationParam = c.req.query('generation');
    const limitParam = c.req.query('limit');

    if (!feedUrl) {
      return c.json({ error: 'Missing url parameter' }, 400);
    }

    try {
      new URL(feedUrl);
    } catch {
      return c.json({ error: 'Invalid url' }, 400);
    }

    const sinceGuids = parseSinceGuids(sinceGuidsParam);
    const sinceSeq = parseSinceSeq(sinceSeqParam);
    const limit = limitParam
      ? Math.min(parseInt(limitParam, 10) || defaultLimit, 500)
      : defaultLimit;

    const urlHash = hashUrl(feedUrl);
    const now = Date.now();

    const cached = db
      .query<CacheRow, [string]>('SELECT * FROM cache WHERE url_hash = ?')
      .get(urlHash);

    // A look before following. Nothing is recorded: a cached feed is crawled and
    // pushed to D1, and this one may be somebody's own link that nobody follows.
    if (c.req.query('preview') === '1') {
      const known = contentIfReal(cached ?? undefined, true);
      const feed =
        known && now - cached!.fetched_at < staleTtlMs
          ? known
          : ((await readForPreview(feedUrl)) ?? known);
      if (!feed) return c.json({ feed: null, error: 'Failed to fetch feed' }, 502);
      const items = [...feed.items]
        .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
        .slice(0, limit);
      return c.json({ feed: { ...feed, items } });
    }
    recordRequest(urlHash, now);

    let feed: ParsedFeed | null = null;
    let cacheStatus: string;

    if (cached) {
      const age = now - cached.fetched_at;
      const isInErrorBackoff =
        cached.error_count > 0 && cached.next_retry_at && now < cached.next_retry_at;
      const cachedFeed = JSON.parse(cached.parsed_json) as ParsedFeed;
      const hasRealContent = cachedFeed.items.length > 0 || cachedFeed.title !== '';
      const isErrorPlaceholder = cached.error_count > 0 && !hasRealContent;

      // Return error response for empty error placeholders in backoff period
      if (isInErrorBackoff && isErrorPlaceholder) {
        return c.json(
          {
            feed: null,
            cache: 'ERROR',
            filter: 'NONE',
            error: cached.last_error || 'Failed to fetch feed',
            errorCount: cached.error_count,
            nextRetryAt: cached.next_retry_at,
          },
          502
        );
      }

      // Never serve empty error placeholders as valid cache - let them go through fetch
      if (!isErrorPlaceholder && cached.parser_version === FEED_PARSER_VERSION) {
        if (age < cacheTtlMs) {
          feed = cachedFeed;
          cacheStatus = 'HIT';
        } else if (age < staleTtlMs) {
          feed = cachedFeed;
          triggerBackgroundRefresh(feedUrl, urlHash, cached);
          cacheStatus = 'STALE';
        }
      }
    }

    if (!feed) {
      feed = await fetchParseAndCache(feedUrl, urlHash, cached ?? undefined);
      cacheStatus = cached ? 'REVALIDATED' : 'MISS';
    }

    if (!feed) {
      // Re-fetch cached row to get error info
      const errorCache = db
        .query<CacheRow, [string]>('SELECT * FROM cache WHERE url_hash = ?')
        .get(urlHash);
      return c.json(
        {
          feed: null,
          cache: 'ERROR',
          filter: 'NONE',
          error: errorCache?.last_error || 'Failed to fetch feed',
          errorCount: errorCache?.error_count || 0,
          nextRetryAt: errorCache?.next_retry_at || undefined,
        },
        502
      );
    }

    // Items now come from the durable log via the monotonic cursor, not the
    // parsed blob. `feed` (just fetched/served above) supplies feed-level
    // metadata and guarantees feed_items is populated for a fresh feed.
    const itemsResult = readFeedItems(urlHash, feed, {
      generation: itemsGeneration,
      clientGeneration: generationParam,
      sinceSeq,
      sinceGuids,
      limit,
    });

    const filteredFeed: ParsedFeed = {
      ...feed,
      items: itemsResult.items,
    };

    // cursor === null means the blob fallback served this (feed_items not yet
    // populated): omit cursor+generation entirely so the client stays on the
    // since_guids path instead of storing a bogus cursor.
    const fromLog = itemsResult.cursor !== null;

    const headers: Record<string, string> = {
      'X-Cache': cacheStatus!,
      'X-Returned-Items': String(itemsResult.items.length),
      'X-Has-More': String(itemsResult.hasMore),
    };
    if (fromLog) {
      headers['X-Cursor'] = String(itemsResult.cursor);
    }

    if (cached) {
      headers['X-Cache-Age'] = String(Math.floor((now - cached.fetched_at) / 1000));
    }

    return c.json(
      {
        feed: filteredFeed,
        cache: cacheStatus!,
        cursor: itemsResult.cursor ?? undefined,
        generation: fromLog ? itemsGeneration : undefined,
        hasMore: itemsResult.hasMore,
        returnedItems: itemsResult.items.length,
      },
      200,
      headers
    );
  });

  // Feed discovery endpoint
  app.get('/discover', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const siteUrl = c.req.query('url');
    if (!siteUrl) {
      return c.json({ error: 'Missing url parameter' }, 400);
    }

    try {
      new URL(siteUrl);
    } catch {
      return c.json({ error: 'Invalid url' }, 400);
    }

    // Coalesce concurrent discovers of the same site: each does an uncached site
    // fetch plus up to 3 HEAD probes, so duplicate in-flight calls share one run.
    let pending = inFlightDiscover.get(siteUrl);
    if (!pending) {
      pending = runDiscover(siteUrl).finally(() => inFlightDiscover.delete(siteUrl));
      inFlightDiscover.set(siteUrl, pending);
    }
    const result = await pending;

    if (result.kind === 'ok') {
      return c.json({ feeds: result.feeds, standardSites: result.standardSites });
    }
    if (result.kind === 'blocked') {
      // A clean upstream block is a successful determination on our side (the
      // proxy worked; the site refused us), so answer 200 — not 502, which reads
      // like our gateway failed.
      return c.json({ error: result.error, blocked: true }, 200);
    }
    return c.json({ error: result.error, blocked: false }, 502);
  });

  // The crawler's Web Bot Auth key directory, signed per request (web-bot-auth.ts
  // explains why it can't be a static file). The paired Worker serves it at
  // <signatureAgent>/.well-known/http-message-signatures-directory by proxying
  // here, so the private key never leaves this process.
  app.get('/http-message-signatures-directory', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    if (!webBotAuth) {
      return c.json({ error: 'Web Bot Auth is not configured on this proxy' }, 404);
    }
    const directory = await signedDirectory(webBotAuth);
    return c.body(directory.body, 200, directory.headers);
  });

  // Fetch a URL and return cleaned, extracted article content (Defuddle).
  // Results are cached (article content is effectively immutable per URL), so
  // repeat and cross-user saves of the same article skip the fetch + extract.
  //
  // STATUS CONTRACT: every outcome this route DETERMINES answers 200 with
  // `{ error, blocked }` — the site refused us, the fetch timed out, the page was
  // too large. Only failures before the route can run its own logic (401, 400)
  // and load shedding (503) use a non-2xx status. The reason is not aesthetic:
  // a 5xx body does not survive the hop from this app to the Worker (the caller
  // receives a bare `error code: 502` from the edge instead), so a diagnosis
  // encoded as a 502 reaches the logs and nothing else — which is how a blocked
  // save looked like a gateway outage to the reader for a whole release.
  // `/discover` above answers the same way, for the same reason.
  app.post('/extract', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    // `allowPdf: false` = the reader is out of PDF allowance: a URL that turns
    // out to be a PDF fails without calling the extractor Worker. Absent = allowed.
    // `background: true` = nobody is waiting on it (a backfill of imported saves):
    // it takes the background gate first, and is shed before a reader's own save.
    let body: { url: string; allowPdf?: boolean; background?: boolean };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    if (!body.url || typeof body.url !== 'string') {
      return c.json({ error: 'Missing url field' }, 400);
    }
    const allowPdf = body.allowPdf !== false;
    const background = body.background === true;

    try {
      new URL(body.url);
    } catch {
      return c.json({ error: 'Invalid url' }, 400);
    }

    const url = body.url;
    const urlHash = hashUrl(url);
    const now = Date.now();

    // Serve from cache when fresh and produced by the current extractor. A
    // version mismatch reads as a miss so an extractor change repairs old rows
    // on their next request instead of waiting out the 7-day TTL.
    const cached = db
      .query<{ extracted_json: string; cached_at: number }, [string, number]>(
        'SELECT extracted_json, cached_at FROM extract_cache WHERE url_hash = ? AND extractor_version = ?'
      )
      .get(urlHash, EXTRACTOR_VERSION);
    if (cached && now - cached.cached_at < EXTRACT_CACHE_TTL_MS) {
      c.header('X-Cache', 'HIT');
      c.header('X-Cache-Age', String(Math.floor((now - cached.cached_at) / 1000)));
      return c.body(cached.extracted_json, 200, {
        'Content-Type': 'application/json',
      });
    }

    const failed = pdfFailures.get(urlHash);
    if (failed && failed.expiresAt > now) {
      c.header('X-Cache', 'NEGATIVE');
      return c.json({ error: failed.error, blocked: false, pdf: true }, 200);
    }
    if (failed) pdfFailures.delete(urlHash);

    // Collapse concurrent extractions of the same URL into one fetch + parse. A
    // caller without PDF allowance never joins one with it (or the reverse), so
    // it can neither borrow a parse it isn't owed nor fail one that is.
    // Background work flies apart too: a reader's save must never join (and be
    // shed with) a background extraction of the same URL.
    const flightKey = `${allowPdf ? urlHash : `${urlHash}:no-pdf`}${background ? ':bg' : ''}`;
    let pending = inFlightExtract.get(flightKey);
    const isLeader = !pending;
    // Set when this request's own extraction called the extractor Worker, and
    // reported as X-Pdf-Parsed so the backend can charge the reader's allowance.
    // Followers of a coalesced extraction leave it false: the leader paid.
    let pdfParsed = false;
    const pdfOpts = {
      extractPdf: config.extractPdf,
      allowPdf,
      onCall: () => {
        pdfParsed = true;
      },
    };
    if (!pending) {
      pending = (async () => {
        // Acquire a permit before the fetch + DOM build (the heavy part). Throws
        // OverloadError when the queue is full, or when the wait for a permit
        // outlasts EXTRACT_QUEUE_WAIT_MS — followers awaiting this promise see
        // the same shed, which is correct: they'd do identical heavy work.
        // acquire() is outside the try so a failed acquire never calls release().
        // Background work takes its own gate first. Both waits share the one
        // EXTRACT_QUEUE_WAIT_MS, so the route's budget (see idleTimeout in
        // index.ts) is the same either way.
        const waitStart = Date.now();
        if (background) await extractBackgroundSemaphore.acquire(EXTRACT_QUEUE_WAIT_MS);
        try {
          await extractSemaphore.acquire(
            Math.max(1, EXTRACT_QUEUE_WAIT_MS - (Date.now() - waitStart))
          );
        } catch (err) {
          if (background) extractBackgroundSemaphore.release();
          throw err;
        }
        try {
          const fromSource = await extractFromSiteSource(url);
          // A Bluesky thread isn't cached: it grows while its author is still
          // posting, and reading it again is one appview request.
          // Nor is the bsky.app page fetched below when the thread couldn't be
          // read: one appview hiccup mustn't pin a post's empty shell for a week.
          const cacheable = !isBskyPostUrl(url);
          if (fromSource && !cacheable) return fromSource;
          // A thread that couldn't be read isn't fetched from bsky.app either:
          // the page is a script shell that extracts to Bluesky's logo. Nothing
          // to read, so the extension falls back to the open tab.
          if (!cacheable) return nothingToRead(url);
          if (fromSource) {
            db.run(
              'INSERT OR REPLACE INTO extract_cache (url_hash, url, extracted_json, cached_at, extractor_version) VALUES (?, ?, ?, ?, ?)',
              [urlHash, url, JSON.stringify(fromSource), Date.now(), EXTRACTOR_VERSION]
            );
            return fromSource;
          }

          // Same identity as the crawl and discovery paths. A site that refuses
          // it answers 403 → `blocked`, which is what lets the reader be offered
          // the extension (the honest way to save a page a site won't serve us).
          const response = await fetchUpstream(
            url,
            {
              ...FETCH_HEADERS,
              Accept:
                'text/html, application/xhtml+xml, application/pdf, application/epub+zip, */*',
            },
            { fetchTimeoutMs: EXTRACT_FETCH_TIMEOUT_MS }
          );

          if (!response.ok) {
            const { error, blocked } = describeFetchFailure(response.status, url);
            throw new FetchHtmlError(error, 502, blocked);
          }

          // The page's own address, after any redirects: what its relative links
          // resolve against.
          const pageUrl = response.url || url;
          const contentType = response.headers.get('Content-Type');
          // The PDF cap applies to whatever could be a PDF this reader may have
          // parsed: declared so, named so, or not declared as text (a PDF is
          // often served as octet-stream or force-download). The sniff below
          // decides which it is, and anything else keeps the page cap.
          const pdfCapped =
            !!pdfOpts.extractPdf &&
            pdfOpts.allowPdf &&
            (isDeclaredPdf(contentType) ||
              /\.pdf$/i.test(new URL(url).pathname) ||
              !contentType ||
              !/^text\/|html|xml|json/i.test(contentType));
          const sizeLimit = pdfCapped ? MAX_PDF_SIZE_BYTES : MAX_RESPONSE_SIZE_BYTES;
          let bytes: Uint8Array<ArrayBuffer>;
          try {
            bytes = await readBytesWithLimit(response, sizeLimit);
          } catch (err) {
            // A book over the page limit is still the backend's to fetch: its cap
            // is the reader's plan's, not ours.
            if (
              err instanceof ResponseTooLargeError &&
              (isDeclaredEpub(contentType) ||
                (err.head && isEpub(err.head, contentType)) ||
                /\.epub$/i.test(new URL(url).pathname))
            ) {
              throw new EpubHandOff();
            }
            // Name the limit in words a reader can act on; the byte counts are
            // still in the log line below via the original message. A PDF is
            // recognised by its type, its first bytes (when any were read) or its path.
            if (
              err instanceof ResponseTooLargeError &&
              (/pdf/i.test(contentType ?? '') ||
                (err.head && isPdf(err.head, contentType)) ||
                /\.pdf$/i.test(new URL(url).pathname))
            ) {
              console.warn(`[Proxy] /extract ${url}: ${err.message}`);
              // Without a parse to offer, it's refused as any PDF would be.
              const refusal = pdfRefusal(pdfOpts);
              if (refusal) throw refusal;
              throw new PdfExtractError(
                `This PDF is larger than ${sizeLimit / (1024 * 1024)} MB, the most Skyreader can save`
              );
            }
            throw err;
          }
          if (isEpubResponse(bytes, contentType, url)) throw new EpubHandOff();
          // Read under the PDF cap but not a PDF after all: a page still has the
          // page cap.
          if (bytes.byteLength > MAX_RESPONSE_SIZE_BYTES && !isPdf(bytes, contentType)) {
            throw new ResponseTooLargeError(bytes.byteLength, MAX_RESPONSE_SIZE_BYTES);
          }
          // Sniff as well as trust the header: plenty of servers send a PDF as
          // application/octet-stream, and a PDF decoded as text is mojibake.
          let extracted: ExtractedArticle;
          if (isDeclaredPdf(contentType)) {
            extracted = await extractPdfArticle(pdfOpts, bytes, url);
          } else if (pdfOpts.extractPdf && pdfOpts.allowPdf && isPdf(bytes, contentType)) {
            // Only the sniff said PDF, and `%PDF-` can turn up near the top of a
            // page that isn't one, so a body pdf.js can't open still gets the
            // article extractor.
            try {
              extracted = await extractPdfArticle(pdfOpts, bytes, url);
            } catch (err) {
              if (!(err instanceof PdfUnreadableError)) throw err;
              // Not a PDF after all, so a page, and a page has the page cap.
              if (bytes.byteLength > MAX_RESPONSE_SIZE_BYTES) {
                throw new ResponseTooLargeError(bytes.byteLength, MAX_RESPONSE_SIZE_BYTES);
              }
              extracted = await extractArticle(new TextDecoder().decode(bytes), pageUrl);
            }
          } else {
            extracted = await extractArticle(new TextDecoder().decode(bytes), pageUrl);
          }
          if (extracted.contentType !== 'pdf' && isBotCheckPage(extracted)) {
            throw new FetchHtmlError(describeBotCheck(url), 502, true);
          }
          // Compared as parsed, so `https://a.com` and `https://a.com/` aren't a redirect.
          if (new URL(pageUrl).href !== new URL(url).href) extracted.finalUrl = pageUrl;

          if (cacheable) {
            db.run(
              'INSERT OR REPLACE INTO extract_cache (url_hash, url, extracted_json, cached_at, extractor_version) VALUES (?, ?, ?, ?, ?)',
              [urlHash, url, JSON.stringify(extracted), Date.now(), EXTRACTOR_VERSION]
            );
          }

          return extracted;
        } finally {
          extractSemaphore.release();
          if (background) extractBackgroundSemaphore.release();
        }
      })();
      inFlightExtract.set(flightKey, pending);
    }

    try {
      const extracted = await pending;
      const elapsed = Date.now() - now;
      // A save is interactive, and a slow extract is the shape that used to end
      // as a silent socket close. Leave a trail while it is still succeeding so
      // the next one that doesn't is diagnosable from the logs alone.
      if (elapsed > SLOW_EXTRACT_LOG_MS) {
        console.warn(`[Proxy] /extract ${url}: slow (${elapsed}ms)`);
      }
      c.header('X-Cache', isLeader ? 'MISS' : 'COALESCED');
      if (pdfParsed) c.header('X-Pdf-Parsed', '1');
      return c.json(extracted);
    } catch (error) {
      const elapsed = Date.now() - now;
      if (error instanceof OverloadError) {
        // Load shed: extraction capacity is saturated. Ask the caller to retry.
        console.error(`[Proxy] /extract ${url}: ${error.message} (${elapsed}ms)`);
        return c.json({ error: 'Extraction capacity reached, retry shortly' }, 503, {
          'Retry-After': '5',
        });
      }
      if (error instanceof FetchHtmlError) {
        console.error(`[Proxy] /extract ${url}: ${error.message} (${elapsed}ms)`);
        return c.json({ error: error.message, blocked: error.blocked }, 200);
      }
      if (error instanceof EpubHandOff) {
        return c.json({ error: error.message, blocked: false, epub: true }, 200);
      }
      if (error instanceof PdfExtractError || error instanceof PdfUnreadableError) {
        console.error(`[Proxy] /extract ${url}: ${error.message} (${elapsed}ms)`);
        const transient = error instanceof PdfExtractError && error.transient;
        if (pdfParsed && !transient) {
          c.header('X-Pdf-Parsed', '1');
          // Only a failure the Worker produced is remembered: no allowance or no
          // extractor says nothing about the PDF.
          if (pdfFailures.size >= PDF_FAILURE_CACHE_MAX) {
            pdfFailures.delete(pdfFailures.keys().next().value!);
          }
          pdfFailures.set(urlHash, {
            error: error.message,
            expiresAt: Date.now() + PDF_FAILURE_CACHE_TTL_MS,
          });
        }
        // `transient`: the failure was the extractor's, not the PDF's, so a
        // background backfill doesn't count it against the page.
        return c.json(
          { error: error.message, blocked: false, pdf: true, ...(transient ? { transient } : {}) },
          200
        );
      }
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      const isTooLarge = error instanceof ResponseTooLargeError;
      const msg = isTimeout
        ? // Report what actually elapsed, not a constant: the cut can land in
          // the permit wait or the fetch, and this string is what an operator
          // reasons from (see docs/RUNBOOK.md).
          `Timeout after ${Math.round(elapsed / 1000)}s`
        : isTooLarge
          ? error.message
          : error instanceof Error
            ? error.message
            : 'Unknown error';
      console.error(`[Proxy] /extract ${url}: ${msg} (${elapsed}ms)`);
      // Not something the route determined about the page (an unexpected throw):
      // `transient` so a background backfill doesn't hold it against the page.
      const unexpected = !isTimeout && !isTooLarge;
      return c.json(
        { error: msg, blocked: false, ...(unexpected ? { transient: true } : {}) },
        200
      );
    } finally {
      if (isLeader) inFlightExtract.delete(flightKey);
    }
  });

  // Bulk fetch endpoint
  app.post('/feeds', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    interface BulkRequest {
      urls?: string[];
      feeds?: Array<{
        url: string;
        since_guids?: string[];
        since_seq?: number;
        generation?: string;
        limit?: number;
      }>;
      limit?: number;
      // DB-wide cursor generation, if the client stores it once rather than
      // per-feed; a per-feed `generation` overrides it.
      generation?: string;
    }

    const body = await c.req.json<BulkRequest>();
    const globalLimit = body.limit ?? defaultLimit;
    const globalGeneration = body.generation;

    let feedRequests: Array<{
      url: string;
      sinceGuids: Set<string>;
      sinceSeq?: number;
      clientGeneration?: string;
      limit: number;
    }>;

    if (body.feeds && Array.isArray(body.feeds)) {
      feedRequests = body.feeds.map((f) => ({
        url: f.url,
        sinceGuids: new Set(f.since_guids || []),
        sinceSeq: parseSinceSeq(f.since_seq),
        clientGeneration: f.generation ?? globalGeneration,
        limit: f.limit ?? globalLimit,
      }));
    } else if (body.urls && Array.isArray(body.urls)) {
      feedRequests = body.urls.map((url) => ({
        url,
        sinceGuids: new Set<string>(),
        limit: globalLimit,
      }));
    } else {
      return c.json({ error: 'Missing urls or feeds array' }, 400);
    }

    if (feedRequests.length === 0) {
      return c.json({ error: 'Empty request' }, 400);
    }

    if (feedRequests.length > 50) {
      return c.json({ error: 'Too many feeds (max 50)' }, 400);
    }

    const now = Date.now();

    interface FeedResult {
      feed: ParsedFeed | null;
      cache: string;
      cursor?: number;
      generation?: string;
      hasMore?: boolean;
      returnedItems?: number;
      error?: string;
      errorCount?: number;
      nextRetryAt?: number;
    }

    const results: Record<string, FeedResult> = {};

    await Promise.all(
      feedRequests.map(async ({ url: feedUrl, sinceGuids, sinceSeq, clientGeneration, limit }) => {
        try {
          new URL(feedUrl);
        } catch {
          results[feedUrl] = {
            feed: null,
            cache: 'INVALID',
            error: 'Invalid URL',
          };
          return;
        }

        const urlHash = hashUrl(feedUrl);
        const cached = db
          .query<CacheRow, [string]>('SELECT * FROM cache WHERE url_hash = ?')
          .get(urlHash);
        recordRequest(urlHash, now);

        let feed: ParsedFeed | null = null;
        let cacheStatus: string;

        if (cached) {
          const age = now - cached.fetched_at;
          const isInErrorBackoff =
            cached.error_count > 0 && cached.next_retry_at && now < cached.next_retry_at;
          const cachedFeed = JSON.parse(cached.parsed_json) as ParsedFeed;
          const hasRealContent = cachedFeed.items.length > 0 || cachedFeed.title !== '';
          const isErrorPlaceholder = cached.error_count > 0 && !hasRealContent;

          // Return error response for empty error placeholders in backoff period
          if (isInErrorBackoff && isErrorPlaceholder) {
            results[feedUrl] = {
              feed: null,
              cache: 'ERROR',
              error: cached.last_error || 'Failed to fetch',
              errorCount: cached.error_count,
              nextRetryAt: cached.next_retry_at ?? undefined,
            };
            return;
          }

          // Never serve empty error placeholders as valid cache - let them go through fetch
          if (!isErrorPlaceholder && cached.parser_version === FEED_PARSER_VERSION) {
            if (age < cacheTtlMs) {
              feed = cachedFeed;
              cacheStatus = 'HIT';
            } else if (age < staleTtlMs) {
              feed = cachedFeed;
              triggerBackgroundRefresh(feedUrl, urlHash, cached);
              cacheStatus = 'STALE';
            }
          }
        }

        if (!feed) {
          // Inline fetch needed (no cache row, or content past staleTtl). Cap how
          // long this one feed may block the batch: race the coalesced fetch
          // against a short budget. If it lands in time, serve it fresh. If not,
          // the fetch keeps running in the background (warming the cache for the
          // next poll) and we serve prior content as STALE when we have any —
          // otherwise we fall through to the no-content path below, which returns
          // a benign result (no error backoff is set for a fetch that's still in
          // flight). Routing through startCoalescedFetch also dedupes concurrent
          // batches that all miss on the same feed.
          const fetchPromise = startCoalescedFetch(feedUrl, urlHash, cached ?? undefined);
          feed = await raceWithTimeout(fetchPromise, batchInlineFetchBudgetMs);
          if (feed) {
            cacheStatus = 'MISS';
          } else if (cached) {
            // Budget expired but we have prior content (past-stale) — serve it
            // rather than blocking, as long as it's real content not an error
            // placeholder. The background fetch will refresh it.
            const staleFeed = JSON.parse(cached.parsed_json) as ParsedFeed;
            if (staleFeed.items.length > 0 || staleFeed.title !== '') {
              feed = staleFeed;
              cacheStatus = 'STALE';
            }
          }
        }

        if (!feed) {
          // Re-fetch cached row to get error info (it may have been updated)
          const errorCache = db
            .query<CacheRow, [string]>('SELECT * FROM cache WHERE url_hash = ?')
            .get(urlHash);
          results[feedUrl] = {
            feed: null,
            cache: 'ERROR',
            error: errorCache?.last_error || 'Failed to fetch',
            errorCount: errorCache?.error_count || 0,
            nextRetryAt: errorCache?.next_retry_at || undefined,
          };
          return;
        }

        // Items from the durable log via the cursor (see GET /feed).
        const itemsResult = readFeedItems(urlHash, feed, {
          generation: itemsGeneration,
          clientGeneration,
          sinceSeq,
          sinceGuids,
          limit,
        });

        // Re-fetch cached row to get latest error state
        const latestCache = db
          .query<CacheRow, [string]>('SELECT * FROM cache WHERE url_hash = ?')
          .get(urlHash);

        // cursor === null → blob fallback served this; omit cursor+generation so
        // the client stays on since_guids (see GET /feed).
        const fromLog = itemsResult.cursor !== null;

        const result: FeedResult = {
          feed: {
            ...feed,
            items: itemsResult.items,
          },
          cache: cacheStatus!,
          cursor: itemsResult.cursor ?? undefined,
          generation: fromLog ? itemsGeneration : undefined,
          hasMore: itemsResult.hasMore,
          returnedItems: itemsResult.items.length,
        };

        // Include error info if present
        if (latestCache?.error_count && latestCache.error_count > 0) {
          result.error = latestCache.last_error || undefined;
          result.errorCount = latestCache.error_count;
          result.nextRetryAt = latestCache.next_retry_at || undefined;
        }

        results[feedUrl] = result;
      })
    );

    return c.json({ feeds: results });
  });

  // Bulk standard.site document endpoint. Symmetric with /feeds, but keyed by
  // author DID instead of feed URL. Returns each requested author's documents
  // (scoped to a publication and trimmed to what the client hasn't seen yet).
  // On-demand fetch of a single standard.site document by at:// URI. Serves
  // pieces opened from a Collection edition whose authors the reader doesn't
  // subscribe to (so they're in no cached author list). Resolved fresh.
  app.get('/document', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const uri = c.req.query('uri');
    if (!uri || !uri.startsWith('at://')) {
      return c.json({ error: 'Missing or invalid uri' }, 400);
    }

    const document = await fetchSingleDocument(db, uri);
    if (!document) {
      return c.json({ error: 'Document not found' }, 404);
    }
    return c.json({ document });
  });

  app.post('/documents', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: { authors?: DocumentRequestEntry[] };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const authors = body.authors;
    if (!Array.isArray(authors)) {
      return c.json({ error: 'Missing authors array' }, 400);
    }
    if (authors.length === 0) {
      return c.json({ error: 'Empty request' }, 400);
    }
    if (authors.length > 50) {
      return c.json({ error: 'Too many authors (max 50)' }, 400);
    }

    const now = Date.now();

    interface DocumentResult {
      did: string;
      siteUri?: string;
      // Present only on `ready` (the full scoped set). Omitted on `unchanged`
      // (bodyless) and `error`.
      documents?: ProxyDocument[];
      // `unchanged`: the client's `since_digest` matched the current scope digest,
      // so it already holds the set — nothing to apply. `ready`: digest miss / cold
      // start → full scoped set + the new digest to store. `error`: non-
      // authoritative blob → keep what you hold and retry.
      status: 'ready' | 'unchanged' | 'error';
      error?: string;
      errorCount?: number;
      nextRetryAt?: number;
      // Per-scope content hash, sent on a `ready` result for the client to echo as
      // `since_digest` next poll.
      digest?: string;
      // True when `documents` is the author's complete set (under the per-author
      // cap), so a consumer that fetches without a digest (the own-linkblog pull)
      // can treat an absent record as deleted, not just capped.
      complete?: boolean;
    }

    const results: DocumentResult[] = await Promise.all(
      authors.map(async (entry): Promise<DocumentResult> => {
        const { did, siteUri } = entry;

        // Full DID syntax, not just the `did:` prefix: a near-miss would earn a
        // document_cache row here and then poison the firehose's wantedDids,
        // which Jetstream rejects wholesale.
        if (!isValidDid(did)) {
          return {
            did: String(did),
            siteUri,
            documents: [],
            status: 'error',
            error: 'Invalid DID',
          };
        }

        const cached = db
          .query<DocumentCacheRow, [string]>('SELECT * FROM document_cache WHERE did = ?')
          .get(did);
        recordDocumentRequest(did, now);
        if (cached) cached.last_requested_at = now;

        let documents: ProxyDocument[] | null = null;
        // Infinity when there is no cache row at all: nothing has been listed, so
        // every "have we listed recently?" test below should say no.
        let listedAge = Number.POSITIVE_INFINITY;

        if (cached && cached.documents_json) {
          // Polling is the activity signal for an error placeholder, and this
          // branch otherwise returns before fetchAndCacheDocuments can shorten
          // a legacy seven-day backoff. Persist the active-reader cap first.
          if (
            cached.next_retry_at &&
            now < cached.next_retry_at &&
            cached.next_retry_at > now + ACTIVE_DOCUMENT_BACKOFF_MAX_MS
          ) {
            cached.next_retry_at = now + ACTIVE_DOCUMENT_BACKOFF_MAX_MS;
            db.run('UPDATE document_cache SET next_retry_at = ? WHERE did = ?', [
              cached.next_retry_at,
              did,
            ]);
          }
          const age = now - cached.fetched_at;
          // Age since the last real PDS list. Splices bump `fetched_at` but not
          // `listed_at`, so this is the only measure that reflects whether we
          // have actually looked for documents we never saw written.
          listedAge = now - cached.listed_at!;
          const inErrorBackoff =
            cached.error_count > 0 && cached.next_retry_at && now < cached.next_retry_at;
          const stale = JSON.parse(cached.documents_json) as ProxyDocument[];
          const isErrorPlaceholder = cached.error_count > 0 && stale.length === 0;

          if (inErrorBackoff && isErrorPlaceholder) {
            return {
              did,
              siteUri,
              documents: [],
              status: 'error',
              error: cached.last_error || 'Failed to fetch documents',
              errorCount: cached.error_count,
              nextRetryAt: cached.next_retry_at ?? undefined,
            };
          }

          if (!isErrorPlaceholder) {
            const firehose = getFirehoseStatus();
            // The list floor belongs to the row, not to a branch. Coverage is
            // evaluated per request and a spliced author can lose it (a
            // half-open stream, or falling out of the active set between
            // reconciles) while `fetched_at` stays fresh from the splices that
            // already landed. Deciding the floor inside the covered branch left
            // exactly that row with no re-list trigger at all — every other
            // clock here and in the warm loop reads `fetched_at`, which is the
            // one splices bump — so it sat past the floor indefinitely, with no
            // error to show for it. That is what the frozen-author alert fires
            // on.
            const listStale = listedAge > firehoseRelistMs;
            if (firehose.healthy && firehose.isSubscribed(did)) {
              // The firehose is keeping this author current, so age no longer
              // implies staleness — serve the cache and skip the re-list. But the
              // stream only carries writes made while we were watching, so this
              // cannot be an unbounded licence to never list again: a gap (a
              // reconnect, a cursor reset) leaves a hole nothing else fills, and
              // splices keep bumping `fetched_at` so the age check below never
              // gets a turn. Re-list on a slow floor to close those holes.
              documents = stale;
              if (listStale) {
                triggerBackgroundDocumentRefresh(did, cached);
              }
            } else if (age < cacheTtlMs) {
              documents = stale;
              if (listStale) {
                triggerBackgroundDocumentRefresh(did, cached);
              }
            } else if (age < staleTtlMs) {
              documents = stale;
              triggerBackgroundDocumentRefresh(did, cached);
            }
          }
        }

        if (!documents) {
          // Same bound as /feeds: cap how long one author may block the batch on
          // an inline upstream list. Race the coalesced fetch against the budget;
          // on expiry the fetch keeps running in the background (warming the
          // cache) and we serve prior documents if we have any, else fall through
          // to the no-content path below (no error backoff for an in-flight
          // fetch). startCoalescedDocumentFetch also dedupes concurrent batches
          // missing on the same DID.
          const fetchPromise = startCoalescedDocumentFetch(did, cached ?? undefined);
          documents = await raceWithTimeout(fetchPromise, batchInlineFetchBudgetMs);
          if (!documents && cached?.documents_json) {
            const stale = JSON.parse(cached.documents_json) as ProxyDocument[];
            if (stale.length > 0) documents = stale;
          }
        }

        if (!documents) {
          const errorCache = db
            .query<DocumentCacheRow, [string]>('SELECT * FROM document_cache WHERE did = ?')
            .get(did);
          return {
            did,
            siteUri,
            documents: [],
            status: 'error',
            error: errorCache?.last_error || 'Failed to fetch documents',
            errorCount: errorCache?.error_count || 0,
            nextRetryAt: errorCache?.next_retry_at || undefined,
          };
        }

        const scoped = filterByPublication(documents, siteUri);

        // An empty scope over a non-empty author is the shape of a cache that
        // predates the subscription: the author is cached and the firehose keeps
        // them current, but this publication's back catalogue was written before
        // anyone asked for it, so no splice ever carried it and no age check ever
        // fires. Subscribing to a publication owned by an already-cached author
        // would otherwise show nothing, permanently — and because the digest over
        // the empty set is stable, every later poll returns `unchanged` and the
        // client never even re-asks. Re-list, floored at the normal TTL so a
        // genuinely empty publication costs one refresh per TTL, not one per poll.
        if (siteUri && scoped.length === 0 && documents.length > 0 && listedAge > cacheTtlMs) {
          triggerBackgroundDocumentRefresh(did, cached ?? undefined);
        }

        const digest = digestScope(scoped);

        // 304-style short-circuit: an unchanged scope returns a bodyless result.
        // The client already holds this set and the digest it sent, so it applies
        // nothing. `unchanged` is a distinct status (not a flag on `ready`) so the
        // client's existing `status === 'ready'` apply filter excludes it for free
        // — an empty-bodied `ready` can never reach the reconcile and clear a scope.
        if (entry.since_digest && entry.since_digest === digest) {
          return { did, siteUri, status: 'unchanged' };
        }

        // Miss (or cold start): ship the full scoped set + the new digest to store.
        // `complete`: the author's full document list fit under the per-author cap,
        // so this is the WHOLE set (the firehose splice also trims to the cap, so
        // length < cap reliably means nothing was dropped). Computed on the
        // pre-filter list so it's meaningful even after publication scoping.
        return {
          did,
          siteUri,
          documents: scoped,
          status: 'ready',
          digest,
          complete: documents.length < MAX_DOCUMENTS_PER_AUTHOR,
        };
      })
    );

    return c.json({ authors: results });
  });

  // Linkblog registry (Phase 6): the DIDs of everyone with a Skyreader linkblog,
  // from one cached Constellation marker query. The backend intersects this with
  // a user's Bluesky follows (onboarding) or lists it whole (/discover). Cheap,
  // global, and degrades to empty/stale on a Constellation outage.
  app.get('/linkblog-registry', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    const dids = await getLinkblogRegistry(db);
    return c.json({ dids });
  });

  // Social context for link posts (Phase 3). Batch lookup of Constellation
  // backlink data — recommend/quote counts + "who else linked this article" — per
  // link post. Adornment only: each item degrades silently to zeros/empty, and
  // the whole endpoint is best-effort so the read never depends on it.
  app.post('/social-context', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: { items?: Array<SocialContextQuery & { key?: string }> };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const items = body.items;
    if (!Array.isArray(items)) {
      return c.json({ error: 'Missing items array' }, 400);
    }
    if (items.length === 0) {
      return c.json({ error: 'Empty request' }, 400);
    }
    if (items.length > 25) {
      return c.json({ error: 'Too many items (max 25)' }, 400);
    }

    const results = await Promise.all(
      items.map(async (item) => {
        const query: SocialContextQuery = { docUri: item.docUri };
        // Key the response back to the request (the client's own `key`, or the
        // docUri, so it can reconcile by position-independent id).
        const key = item.key || item.docUri || '';
        const inflightKey = query.docUri || '';

        let pending = inFlightContext.get(inflightKey);
        if (!pending) {
          pending = getSocialContext(db, query).finally(() => {
            inFlightContext.delete(inflightKey);
          });
          inFlightContext.set(inflightKey, pending);
        }

        try {
          const context = await pending;
          return { key, ...context };
        } catch (error) {
          // Best-effort: never fail the batch over one item.
          console.error('[social-context] item error:', error);
          return { key, quoteCount: 0 };
        }
      })
    );

    return c.json({ items: results });
  });

  // Network-wide article mentions (Phase 5). Batch lookup of the per-lane
  // breakdown for a set of article URLs, keyed back by the original URL string.
  // Non-blocking: returns whatever is cached now (empty on a cold/sub-threshold
  // URL) and triggers a decay-gated background enrichment so a later poll has it.
  // Adornment only — the read never depends on it.
  app.post('/mentions', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: { urls?: string[]; docUris?: Record<string, string>; maxAgeMs?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const urls = body.urls;
    if (!Array.isArray(urls)) {
      return c.json({ error: 'Missing urls array' }, 400);
    }
    // A watcher (the backend's daily check on saves a reader watches) asks for
    // counts no older than this, rather than the read-gated weekly recheck a
    // settled URL otherwise gets. Floored in isDue (MIN_MAX_AGE_MS).
    const maxAgeMs =
      typeof body.maxAgeMs === 'number' && Number.isFinite(body.maxAgeMs) && body.maxAgeMs > 0
        ? body.maxAgeMs
        : undefined;
    if (urls.length === 0) {
      return c.json({ error: 'Empty request' }, 400);
    }
    if (urls.length > 50) {
      return c.json({ error: 'Too many urls (max 50)' }, 400);
    }

    const now = Date.now();
    const seen = new Set<string>();
    const items = urls.map((url) => {
      // Dedup repeated URLs in one batch; only the first triggers enrichment.
      const fresh = !seen.has(url);
      seen.add(url);
      const candidate = body.docUris?.[url];
      const docUri =
        typeof candidate === 'string' && candidate.startsWith('at://') && candidate.length <= 2048
          ? candidate
          : undefined;
      // The read path is the demand gate for document-target resolution: someone
      // actually opened or scrolled to this article, so it can afford one bounded
      // origin fetch (persisted, so it happens once per URL, not once per read).
      const { normUrl, mentions, shouldEnrich, checkedAt } = readCachedMentions(db, url, now, {
        docUri,
        resolveDocument: true,
        maxAgeMs,
      });
      const enriching = Boolean(fresh && shouldEnrich && normUrl);
      if (enriching) triggerMentionEnrich(normUrl!, { docUri, resolveDocument: true, maxAgeMs });
      // `pending` tells the client these counts may still grow, so it knows to
      // re-poll. A zero total is the obvious case, but not the only one: a URL
      // with cached Bluesky mentions whose Leaflet lane is about to be discovered
      // comes back non-zero and would otherwise look settled.
      // `checkedAt` lets a caller that compares counts over time (watched saves)
      // judge how old these are while a refresh is under way.
      return { url, total: mentions.total, lanes: mentions.lanes, pending: enriching, checkedAt };
    });

    return c.json({ items });
  });

  // "See existing items" for one mention lane (Phase 5). Resolves the people who
  // referenced an article URL via that lane — handle, note, link out — lazily
  // when the reader expands the lane. Adornment only: degrades to an empty list.
  const KNOWN_LANES = new Set<LaneId>(['linkblog', 'leaflet', 'bluesky', 'margin', 'semble']);
  // Coalesce concurrent expansions of the same (url, lane): each runs a full
  // Constellation + per-author PDS fan-out before the result lands in the cache.
  function laneItems(url: string, lane: LaneId, docUri?: string) {
    const laneKey = `${url}|${lane}|${lane === 'leaflet' ? (docUri ?? '') : ''}`;
    let pending = inFlightLane.get(laneKey);
    if (!pending) {
      pending = getMentionLaneItems(db, url, lane, docUri).finally(() =>
        inFlightLane.delete(laneKey)
      );
      inFlightLane.set(laneKey, pending);
    }
    return pending;
  }
  app.post('/mention-lane', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    let body: { url?: string; lane?: string; docUri?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const { url, lane } = body;
    if (!url || typeof url !== 'string') {
      return c.json({ error: 'Missing url' }, 400);
    }
    if (!lane || !KNOWN_LANES.has(lane as LaneId)) {
      return c.json({ error: 'Unknown lane' }, 400);
    }
    const docUri =
      typeof body.docUri === 'string' &&
      body.docUri.startsWith('at://') &&
      body.docUri.length <= 2048
        ? body.docUri
        : undefined;

    try {
      return c.json(await laneItems(url, lane as LaneId, docUri));
    } catch (error) {
      // Constellation never answered. Say so rather than returning an empty
      // list, which the reader would read as "nobody wrote about this" — and
      // which the client would then cache as a settled answer.
      if (error instanceof MentionLaneUnavailableError) {
        return c.json({ error: 'Atmosphere unavailable' }, 503);
      }
      throw error;
    }
  });

  app.post('/margin-highlights', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret)
      return c.json({ error: 'Unauthorized' }, 401);
    let body: { url?: string; doi?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (!body.url || typeof body.url !== 'string') return c.json({ error: 'Missing url' }, 400);
    // The DOI the page declared, when the backend knows it (the reader's save of it).
    const doi = typeof body.doi === 'string' && body.doi.length <= 300 ? body.doi : null;
    try {
      return c.json(await getMarginHighlights(db, body.url, { doi }));
    } catch (error) {
      if (error instanceof MentionLaneUnavailableError)
        return c.json({ error: 'Atmosphere unavailable' }, 503);
      throw error;
    }
  });

  // The real titles of pages an article links to, for the reader's link list
  // (see page-titles.ts). Each URL is read once and cached; a slow page is left
  // to finish in the background and the answer says `pending`.
  const pageTitles = createPageTitles(db, {
    fetchPage: config.fetchArticlePage,
    isBotCheck: (title) => isBotCheckPage({ title, wordCount: 0 }),
  });
  app.post('/page-titles', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    let body: { urls?: unknown } | null;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (!body || !Array.isArray(body.urls)) return c.json({ error: 'Missing urls' }, 400);
    const urls = [
      ...new Set(
        body.urls.filter(
          (u): u is string => typeof u === 'string' && u.length > 0 && u.length <= 2048
        )
      ),
    ].slice(0, PAGE_TITLES_MAX_URLS);
    return c.json(await pageTitles(urls));
  });

  // The public link page (read.skyreader.app): everything the Atmosphere said
  // about one article URL in one answer — the page's own title and description,
  // the lane counts, and the people inside every non-empty lane. It's the read
  // path for a page anyone can open, so it is the demand gate for the origin
  // fetch (document target + page metadata), exactly like /mentions. People who
  // carry Bluesky's `!no-unauthenticated` label are left out of the entries
  // (see publicEntries).
  app.post('/link', async (c) => {
    if (proxySecret && c.req.header('X-Proxy-Secret') !== proxySecret) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    let body: { url?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (!body.url || typeof body.url !== 'string' || body.url.length > 2048) {
      return c.json({ error: 'Missing url' }, 400);
    }

    const { normUrl, mentions, meta, shouldEnrich } = readCachedMentions(db, body.url, Date.now(), {
      resolveDocument: true,
      wantMeta: true,
    });
    if (!normUrl) return c.json({ error: 'Invalid url' }, 400);
    if (shouldEnrich) triggerMentionEnrich(normUrl, { resolveDocument: true, wantMeta: true });

    // A lane the index couldn't answer for is reported, not shown as "nobody":
    // the page says the Atmosphere is unreachable instead of claiming silence.
    // A lane still resolving when the budget runs out is left to finish in the
    // background (it lands in the lane cache) and the answer says `pending`, so
    // the page looks again rather than holding its visitor.
    let unavailable = false;
    let incomplete = false;
    const entries: Partial<Record<LaneId, MentionLaneEntry[]>> = {};
    // Semble's edges between this article and others, drawn by people the page
    // may show: the Semble section names them beside the saves.
    let semble: LinkSembleConnections | undefined;
    await Promise.all(
      mentions.lanes.map(async ({ lane }) => {
        // Curators are checked alongside the savers, but never hold them up:
        // one slow curator PDS would otherwise hide every save, on every poll
        // (a failed profile read isn't cached). Connections that aren't checked
        // by the time the saves are, plus a moment, are left off this answer.
        const work = laneItems(normUrl, lane).then(async (result) => {
          const connections =
            lane === 'semble' && result.sembleContext
              ? publicSembleConnections(result.sembleContext)
              : Promise.resolve(undefined);
          connections.catch(() => {});
          const list = await publicEntries(result.entries);
          let grace: ReturnType<typeof setTimeout> | undefined;
          const extra = await Promise.race([
            connections,
            new Promise<undefined>((resolve) => {
              grace = setTimeout(() => resolve(undefined), LINK_CONNECTIONS_GRACE_MS);
            }),
          ]).catch(() => undefined);
          clearTimeout(grace);
          return [list, extra] as const;
        });
        work.catch(() => {}); // a rejection after the budget is nobody's to handle
        let timer: ReturnType<typeof setTimeout> | undefined;
        const budget = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), LINK_LANE_BUDGET_MS);
        });
        try {
          const done = await Promise.race([work, budget]);
          if (done) {
            entries[lane] = done[0];
            if (done[1]) semble = done[1];
          } else incomplete = true;
        } catch (error) {
          if (error instanceof MentionLaneUnavailableError) unavailable = true;
          else throw error;
        } finally {
          clearTimeout(timer);
        }
      })
    );

    return c.json({
      url: normUrl,
      meta,
      total: mentions.total,
      lanes: mentions.lanes,
      entries,
      ...(semble && semble.connections.length ? { semble } : {}),
      pending: shouldEnrich || incomplete,
      unavailable,
    });
  });

  // The connections a public page shows: only the fields it renders, and only
  // those drawn by curators the page may name (the same opt-out as the entries).
  async function publicSembleConnections(
    context: SembleContextWire
  ): Promise<LinkSembleConnections> {
    // One curator often draws several edges: ask about each person once.
    const dids = [...new Set(context.connections.map((c) => c.curator.did).filter(Boolean))];
    const profiles = await Promise.all(dids.map((did) => resolveProfile(db, did)));
    const shown = new Set(
      dids.filter((_, i) => !profiles[i].noUnauthenticated && !profiles[i].unverified)
    );
    const connections = context.connections
      .filter((connection) => shown.has(connection.curator.did))
      .map((connection) => ({
        id: connection.id,
        direction: connection.direction,
        type: connection.type,
        note: connection.note,
        createdAt: connection.createdAt,
        curator: connection.curator,
        other: {
          url: connection.other.url,
          title: connection.other.title,
          siteName: connection.other.siteName,
        },
      }));
    return { connections, cardUrl: context.cardUrl };
  }

  // People who carry Bluesky's `!no-unauthenticated` label asked not to be shown
  // to logged-out viewers. Checked against the profile itself rather than a flag
  // on the entry, so it covers every lane (Semble's savers come from Semble's API,
  // not from a profile lookup) and no cached lane list can outlive an opt-out by
  // more than the profile cache.
  async function publicEntries(list: MentionLaneEntry[]): Promise<MentionLaneEntry[]> {
    const profiles = await Promise.all(list.map((entry) => resolveProfile(db, entry.did)));
    return list.filter((_, i) => !profiles[i].noUnauthenticated && !profiles[i].unverified);
  }

  return { app, inFlight, inFlightDocs, warmStaleFeeds, warmStaleDocuments };
}

export function cleanupCache(db: Database): number {
  const now = Date.now();
  const threshold = now - 7 * 24 * 60 * 60 * 1000; // 7 days
  // Cascade: drop the durable items of any feed about to be evicted, *before* the
  // cache row goes (the delete keys off cache.fetched_at). Once the feed is cold
  // the retained items are unreachable anyway, and this bounds feed_items growth
  // to the active working set.
  db.run(
    `DELETE FROM push_state WHERE seq IN (
		   SELECT seq FROM feed_items
		    WHERE url_hash IN (SELECT url_hash FROM cache WHERE fetched_at < ?)
		 )`,
    [threshold]
  );
  db.run(
    'DELETE FROM feed_items WHERE url_hash IN (SELECT url_hash FROM cache WHERE fetched_at < ?)',
    [threshold]
  );
  const result = db.run('DELETE FROM cache WHERE fetched_at < ?', [threshold]);
  const extractResult = db.run('DELETE FROM extract_cache WHERE cached_at < ?', [
    now - EXTRACT_CACHE_TTL_MS,
  ]);
  // Documents age out on the same 7-day idle window as feeds.
  const docResult = db.run('DELETE FROM document_cache WHERE fetched_at < ?', [threshold]);
  // Constellation context is short-lived; drop anything past a generous window so
  // the table can't accumulate stale link-post bundles.
  const constellationResult = db.run('DELETE FROM constellation_cache WHERE cached_at < ?', [
    now - 24 * 60 * 60 * 1000,
  ]);
  // Evict by last check, not age: a settled row that's still read keeps getting
  // re-checked (its checked_at stays fresh), so this only drops rows nobody has
  // opened in 30 days — old AND unread by the time they're evicted.
  const mentionResult = db.run('DELETE FROM mention_cache WHERE checked_at < ?', [
    now - 30 * 24 * 60 * 60 * 1000,
  ]);
  return (
    result.changes +
    extractResult.changes +
    docResult.changes +
    constellationResult.changes +
    mentionResult.changes
  );
}
