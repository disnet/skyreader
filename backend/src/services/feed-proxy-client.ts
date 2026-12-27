import type { Env, FeedItem } from '../types';
import { getRequestId } from '../utils/request-context';
import { scrubText } from '../observability/scrub';
import {
  EPUB_SUPPORTER_MESSAGE,
  PDF_SUPPORTER_MESSAGE,
  chargePdfParse,
  pdfAccess,
  type PdfAccess,
} from './pdf-quota';
import { EpubError, MAX_LINKED_EPUB_BYTES, fetchEpub, parseEpub } from './epub';
import { getUserTierLimits } from './user-tier';
import { StagingError, stageLinkedBook, type StagedBook } from './linked-originals';
import { log } from '../utils/logger';

/** Stamp the in-flight request id on an outbound proxy call, when there is one. */
function setRequestIdHeader(headers: Headers): void {
  const requestId = getRequestId();
  if (requestId) headers.set('X-Request-Id', requestId);
}

// Default ceiling on a single proxy round-trip. Generous because endpoints like
// /extract legitimately fetch + parse large pages.
const DEFAULT_PROXY_TIMEOUT_MS = 25_000;
// Ceiling on one /extract round-trip. Deliberately ABOVE the proxy's own socket
// idleTimeout (45s), which is itself above /extract's route budget: each layer
// gives the one beneath it room to fail on its own terms, so the error the reader
// sees comes from the layer that knows what went wrong. Without any ceiling here
// a wedged proxy hangs the save until the Worker's own limit.
const EXTRACT_TIMEOUT_MS = 50_000;
// Tighter ceiling for the batch endpoints: the proxy bounds each feed/author to
// BATCH_INLINE_FETCH_BUDGET_MS (6s) and fans out concurrently, so a healthy
// batch returns in well under this. Exceeding it means the proxy is wedged.
const BATCH_PROXY_TIMEOUT_MS = 12_000;

// Characters of an unparseable body kept for diagnosis. Long enough to tell a
// Fly edge error ("error code: 502") from an HTML page from an empty body, short
// enough to stay well inside a Workers Logs line.
const MAX_BODY_SNIPPET = 200;

/**
 * Bounded, single-line, scrubbed prefix of a response body we could not parse.
 * `scrubText` runs first because an error body routinely echoes the request URL
 * back, and ours carries the feed URL in its query string.
 *
 * Expect redaction inside the snippet: `scrubText` rewrites `key: value` pairs
 * whose key looks like a credential, and `code` is one of them — so Fly's edge
 * body arrives as `error code: [redacted]`. That is the scrubber working, not a
 * lost status. The status is carried separately on `FeedProxyError.status`,
 * which is what to read; the snippet's job is only to identify the SHAPE of the
 * body (edge error vs HTML page vs empty).
 */
function toBodySnippet(text: string): string {
  const snippet = scrubText(text).replace(/\s+/g, ' ').trim().slice(0, MAX_BODY_SNIPPET);
  // Distinguish "the body was empty" from "the body scrubbed away to nothing".
  return snippet || '<empty body>';
}

export class FeedProxyError extends Error {
  errorCount?: number;
  nextRetryAt?: number;
  // True when the failure is the target site refusing our automated fetcher
  // (e.g. a bot filter / CDN 403), as opposed to our proxy being unavailable.
  blocked?: boolean;
  // True when the target is a PDF the proxy couldn't turn into text (too large,
  // password-protected, a failed parse). The extension extracts a PDF tab through
  // the same proxy, so unlike `blocked` there is no way through to offer.
  pdf?: boolean;
  // True when the failure was ours, not the page's: the proxy shed the request,
  // didn't answer, or answered with an edge error. Worth trying again soon.
  transient?: boolean;
  // Set with `transient` when the proxy itself couldn't take the request (shed,
  // unreachable, timed out): more requests now would only meet the same.
  unavailable?: boolean;
  // Set with `pdf` when the PDF wasn't read because the reader's plan doesn't
  // include PDFs (not because it was unreadable): the way through is upgrading.
  upgradeRequired?: boolean;
  // Set with `pdf` when the file was an EPUB rather than a PDF, so the reader is
  // told which. `pdf` itself stays the "a file the extension can't help with" flag.
  format?: 'epub';
  // True when our own timeout gave up on the proxy: nothing was learned about
  // the target.
  timedOut?: boolean;
  /**
   * HTTP status of the proxy response, when the failure came with one. Kept as a
   * field rather than only interpolated into the message so a log line can be
   * grouped and filtered on it — the difference between a 502 from Fly's edge
   * and a 429 from the proxy is the whole diagnosis, and prose can't be queried.
   */
  status?: number;
  /** See `toBodySnippet`. Set when the failure was an unparseable body. */
  bodySnippet?: string;

  constructor(message: string, errorCount?: number, nextRetryAt?: number, blocked?: boolean) {
    super(message);
    this.name = 'FeedProxyError';
    this.errorCount = errorCount;
    this.nextRetryAt = nextRetryAt;
    this.blocked = blocked;
  }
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
  /**
   * 'pdf' when the URL served a PDF (its text, reflowed), 'epub' for an EPUB
   * (read here, services/epub.ts); absent for a web page.
   */
  contentType?: 'pdf' | 'epub';
  /** The DOI the page named in its <head> (citation_doi, dc.identifier, prism.doi). */
  doi?: string | null;
  /** Where the URL's redirects ended, when they went somewhere else. */
  finalUrl?: string | null;
}

export interface ProxyFeedResponse {
  title: string;
  description?: string;
  siteUrl?: string;
  imageUrl?: string;
  items: FeedItem[];
  fetchedAt: number;
  // Durable-log cursor contract (see RETENTION_SYNC_PLAN.md). `cursor` is the max
  // seq the client has now seen for this feed; it stores it and sends it back as
  // `since_seq`. `generation` guards against a proxy DB wipe (cold-start on
  // mismatch). `hasMore` means the feed's backlog wasn't fully drained this poll.
  cursor?: number;
  generation?: string;
  hasMore?: boolean;
}

export interface ProxyBatchFeedEntry {
  title: string;
  description?: string;
  siteUrl?: string;
  imageUrl?: string;
  items: FeedItem[];
  status: 'ready' | 'error';
  error?: string;
  errorCount?: number;
  nextRetryAt?: number;
  lastFetchedAt?: number;
  // See ProxyFeedResponse — the per-feed cursor contract.
  cursor?: number;
  generation?: string;
  hasMore?: boolean;
}

export interface ProxyBatchResponse {
  feeds: Record<string, ProxyBatchFeedEntry>;
}

/**
 * A resolved standard.site document, shaped to match the frontend's
 * `SocialDocument` (minus the client-only `id`). Returned by the proxy's
 * `/documents` endpoint with canonical URL + site icon already resolved.
 */
export interface ProxyDocument {
  authorDid: string;
  recordUri: string;
  recordCid: string;
  siteUri: string;
  title: string;
  publishedAt: string;
  path?: string;
  description?: string;
  coverImageCid?: string;
  textContent?: string;
  bskyPostUri?: string;
  tags?: string[];
  // The writer's self-labels (`ai-generated`, `sexual`, …); see readSelfLabels.
  labels?: string[];
  updatedAt?: string;
  canonicalUrl?: string;
  content?: unknown;
  indexedAt?: string;
  createdAt: string;
  siteIcon?: string;
  // External resource refs — for a link post, the article it points at. Flattened
  // from either shape `site.standard.document.links` has taken (see
  // readRecordLinks in services/standard-site.ts).
  links?: Array<{ uri: string; rel?: string }>;
  // Skyreader's provenance marker on a link post it wrote, and whether Skyreader
  // appended the attribution sentence to that post's note.
  skyreaderLinkblog?: string;
  skyreaderAttribution?: boolean;
  // Present when the document is a Standard Reader "Collection" (curated edition).
  // The proxy resolves each curated item to a preview; we forward it untouched.
  readerCollection?: ProxyReaderCollection;
  // Stamped by handleV2BatchDocumentFetch from a per-user read join (item_type
  // 'document'). Not returned by the proxy itself — annotation only.
  read?: boolean;
}

/** A publication's `basicTheme` palette (RGB triples), used by the magazine view. */
export interface BasicTheme {
  accent?: { r: number; g: number; b: number };
  background?: { r: number; g: number; b: number };
  foreground?: { r: number; g: number; b: number };
  accentForeground?: { r: number; g: number; b: number };
}

/** A curated collection item, resolved by the proxy to a renderable preview. */
export interface ProxyReaderCollectionItem {
  document: string;
  note?: string;
  authorDid?: string;
  title?: string;
  description?: string;
  canonicalUrl?: string;
  siteIcon?: string;
  sourceName?: string;
  publishedAt?: string;
}

/** Google Font family names for a collections publication's typography. */
export interface PublicationFonts {
  title?: string;
  body?: string;
}

/** A resolved curated edition: editorial/colophon markdown + resolved items.
 *  `publicationName`/`theme`/`fonts`/`authorHandle` describe the edition's
 *  publication, consumed by the optional themed magazine view. */
export interface ProxyReaderCollection {
  editorial?: { title?: string; body?: string };
  colophon?: { body?: string };
  items: ProxyReaderCollectionItem[];
  publicationName?: string;
  theme?: BasicTheme;
  fonts?: PublicationFonts;
  authorHandle?: string;
}

export interface ProxyDocumentEntry {
  did: string;
  siteUri?: string;
  // Present only on `ready`. Omitted on `unchanged` (the client already holds the
  // scope) and `error`.
  documents?: ProxyDocument[];
  // `unchanged`: the client's `since_digest` matched the proxy's current scope
  // digest — nothing changed, nothing to apply. `ready`: digest miss / cold start
  // → full scoped set + new `digest`. `error`: non-authoritative blob.
  status: 'ready' | 'unchanged' | 'error';
  error?: string;
  errorCount?: number;
  nextRetryAt?: number;
  // Per-scope content hash, returned on `ready` for the client to echo as
  // `since_digest` next poll.
  digest?: string;
  // True when `documents` is the author's complete document set (fit under the
  // proxy's per-author cap), so an absent record can be treated as deleted rather
  // than merely beyond the cap. Absent/false → set may be truncated.
  complete?: boolean;
}

interface RawDocumentBatchResponse {
  authors?: ProxyDocumentEntry[];
  error?: string;
}

// Social context (Constellation) request/response shapes (Phase 3). Just the
// quote count now: "who else linked this article" moved to the discussion
// surface (/api/v2/mention-lane), which resolves it across all four lanes.
export interface SocialContextQuery {
  key?: string;
  docUri?: string;
}

export interface SocialContextResult {
  key: string;
  quoteCount: number;
}

interface RawSocialContextResponse {
  items?: SocialContextResult[];
  error?: string;
}

// Network-wide article mentions (Phase 5): per-lane breakdown of who across the
// Atmosphere referenced an article URL, keyed back by the original URL string.
export interface MentionLaneResult {
  lane: string;
  label: string;
  verb: string;
  noun: string;
  icon: string;
  count: number;
  capped: boolean;
}

export interface ArticleMentionsResult {
  url: string;
  total: number;
  lanes: MentionLaneResult[];
  // A background enrichment is in flight for this URL, so these counts may still
  // grow (a cold URL, or one whose document target is only now being resolved).
  // The client re-polls on it rather than guessing from a zero total.
  pending?: boolean;
  // When the proxy computed these counts (unix ms); null before its first look.
  // Absent from an older proxy.
  checkedAt?: number | null;
}

interface RawMentionsResponse {
  items?: ArticleMentionsResult[];
  error?: string;
}

// One resolved reference inside a lane (Phase 5 "see existing items"): a person
// who referenced an article URL via that lane, with their note + a link out.
export interface MentionLaneEntryResult {
  did: string;
  handle: string | null;
  // The author's name + avatar from their app.bsky.actor.profile record, so the
  // discussion reads as people. Null when they have no profile record.
  displayName: string | null;
  avatar: string | null;
  // The reference's own timestamp (ISO) — what the merged discussion sorts on.
  // Null when the record carries no usable date.
  createdAt: string | null;
  note: string | null;
  url: string | null;
  // Named Semble collection(s) the saver filed the card into (Semble lane only).
  collections: { name: string; url: string | null }[];
  // margin.at lane only: the note's motivation as a past-tense verb, and the
  // highlighted passage it targets (distinct from the comment in `note`).
  verb: string | null;
  quote: string | null;
  // The reference's own like count — what the merged discussion ranks on.
  // Bluesky lane only and best-effort there; null everywhere else.
  likeCount: number | null;
}

export interface SembleContextResult {
  stats: {
    saves: number;
    notes: number;
    collections: number;
    connections: { total: number; incoming: number; outgoing: number };
  } | null;
  notes: Array<{
    id: string;
    text: string;
    author: { did: string; handle: string; name: string | null; avatarUrl: string | null };
    createdAt: string | null;
  }>;
  collections: Array<{
    id: string;
    name: string;
    url: string | null;
    author: { did: string; handle: string };
  }>;
  connections: Array<{
    id: string;
    direction: 'out' | 'in';
    type: string | null;
    note: string | null;
    curator: { did: string; handle: string; name: string | null; avatarUrl: string | null };
    createdAt: string | null;
    other: {
      url: string;
      title: string | null;
      description: string | null;
      siteName: string | null;
      imageUrl: string | null;
    };
  }>;
  similar?: Array<{
    url: string;
    title: string | null;
    /** Optional: proxy deploys separately and caches bundles ~5 min, so older
     *  payloads arrive without it. */
    description?: string | null;
    siteName: string | null;
    saveCount: number;
  }>;
  truncated: { savers: boolean; notes: boolean; collections: boolean; connections: boolean };
  incomplete: boolean;
  source: 'semble-api' | 'constellation-fallback';
  /** This URL's card page on semble.so, built by the proxy. */
  cardUrl: string | null;
}

export interface MentionLaneItemsResult {
  entries: MentionLaneEntryResult[];
  sembleContext?: SembleContextResult;
}

interface RawMentionLaneResponse {
  entries?: MentionLaneEntryResult[];
  sembleContext?: SembleContextResult;
  error?: string;
}

// The public link page (read.skyreader.app): everything the Atmosphere said about
// one article URL, in one proxy answer. `meta` is null until the article origin
// has been read once; `pending` means a lookup is in flight and the counts may
// still grow; `unavailable` means the index couldn't answer for some lane.
export interface LinkPageResult {
  url: string;
  meta: { title?: string; siteName?: string; description?: string } | null;
  total: number;
  lanes: MentionLaneResult[];
  entries: Record<string, MentionLaneEntryResult[]>;
  // Semble's edges between this article and others, when there are any.
  semble?: LinkSembleResult;
  pending: boolean;
  unavailable: boolean;
}

type SembleConnectionResult = SembleContextResult['connections'][number];
export interface LinkSembleResult {
  connections: Array<
    Pick<SembleConnectionResult, 'id' | 'direction' | 'type' | 'note' | 'createdAt' | 'curator'> & {
      other: Pick<SembleConnectionResult['other'], 'url' | 'title' | 'siteName'>;
    }
  >;
  cardUrl: string | null;
}

export interface MarginHighlightResult {
  did: string;
  handle: string | null;
  displayName: string | null;
  avatar: string | null;
  createdAt: string | null;
  motivation: string | null;
  note: string | null;
  selector: { type: 'TextQuoteSelector'; exact: string; prefix?: string; suffix?: string };
}
interface RawMarginHighlightsResponse {
  notes?: MarginHighlightResult[];
  capped?: boolean;
  error?: string;
}

// Raw response types from the proxy
interface RawFeedResponse {
  feed: {
    title: string;
    description?: string;
    siteUrl?: string;
    imageUrl?: string;
    items: FeedItem[];
  } | null;
  cache?: string;
  cursor?: number;
  generation?: string;
  hasMore?: boolean;
  error?: string;
  errorCount?: number;
  nextRetryAt?: number;
}

interface RawBatchResponse {
  feeds: Record<
    string,
    {
      feed?: {
        title: string;
        description?: string;
        siteUrl?: string;
        imageUrl?: string;
        items: FeedItem[];
      } | null;
      error?: string;
      errorCount?: number;
      nextRetryAt?: number;
      cache?: string;
      cursor?: number;
      generation?: string;
      hasMore?: boolean;
    }
  >;
}

export class FeedProxyClient {
  private proxyUrl: string;
  private proxySecret: string;
  private env: Env;

  constructor(env: Env) {
    this.proxyUrl = env.FEED_PROXY_URL;
    this.proxySecret = env.FEED_PROXY_SECRET;
    this.env = env;
  }

  private async fetch<T>(
    path: string,
    options: RequestInit = {},
    timeoutMs: number = DEFAULT_PROXY_TIMEOUT_MS
  ): Promise<T> {
    const url = `${this.proxyUrl}${path}`;

    const headers = new Headers(options.headers);
    headers.set('X-Proxy-Secret', this.proxySecret);
    headers.set('Content-Type', 'application/json');
    // Cross-service correlation for the cost of one header: the proxy echoes this
    // into its own logs and Sentry tags, so a slow or failing feed fetch can be
    // followed from the Worker's request line into the proxy.
    setRequestIdHeader(headers);

    // Hard ceiling on a single proxy round-trip. The proxy self-bounds each feed
    // in a batch (BATCH_INLINE_FETCH_BUDGET_MS), so under normal load it answers
    // in a few seconds; this only fires when the proxy itself is wedged (event
    // loop blocked, CPU-pegged), turning an open-ended hang into a clean error
    // instead of stalling the user until the Worker's own limit.
    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        const error = new FeedProxyError(
          `The feed service didn't respond in time (after ${Math.round(timeoutMs / 1000)}s). It may be under load — try again shortly.`
        );
        error.timedOut = true;
        throw error;
      }
      throw err;
    }

    // The proxy app returns JSON for its own errors, but infrastructure in
    // front of it (Fly.io edge, gateway timeouts) can return a plain-text body
    // like "error code: 502". Read as text first so a non-JSON body surfaces a
    // clean message instead of leaking a confusing JSON parse SyntaxError.
    //
    // We can't tell from a bare edge error whether the proxy is down or the
    // target site is stalling/blocking us, so phrase it neutrally — don't claim
    // our service is unavailable or tell the user to "try again" (a bot block
    // won't clear on retry).
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      // Every error path in the proxy app itself answers with `c.json(...)`, so
      // an unparseable body means something in FRONT of it replied — Fly's edge,
      // a gateway timeout. Carry the status and a snippet out with the error:
      // without them this failure is indistinguishable from every other one at
      // this call site.
      const error = new FeedProxyError(
        `Couldn't load the feed (HTTP ${response.status}). The source may be blocking automated access or temporarily unavailable.`
      );
      error.status = response.status;
      error.bodySnippet = toBodySnippet(text);
      throw error;
    }
  }

  /**
   * A feed and its newest posts, for someone deciding whether to follow it. The proxy keeps
   * nothing of it, so a feed nobody follows is neither crawled nor stored.
   */
  async previewFeed(feedUrl: string, limit: number): Promise<RawFeedResponse['feed']> {
    const params = new URLSearchParams({ url: feedUrl, preview: '1', limit: String(limit) });
    const { feed, error } = await this.fetch<RawFeedResponse>(`/feed?${params}`);
    if (error || !feed) throw new FeedProxyError(error || 'Failed to fetch feed');
    return feed;
  }

  /**
   * Fetch a single feed with optional GUID-based filtering
   */
  async fetchFeed(
    feedUrl: string,
    sinceGuids?: string[],
    limit?: number,
    sinceSeq?: number,
    generation?: string
  ): Promise<ProxyFeedResponse> {
    const params = new URLSearchParams({ url: feedUrl });

    if (sinceGuids && sinceGuids.length > 0) {
      params.set('since_guids', sinceGuids.join(','));
    }

    if (limit) {
      params.set('limit', limit.toString());
    }

    if (sinceSeq !== undefined) {
      params.set('since_seq', String(sinceSeq));
    }
    if (generation) {
      params.set('generation', generation);
    }

    const raw = await this.fetch<RawFeedResponse>(`/feed?${params}`);

    // Check for error response
    if (raw.error || !raw.feed) {
      const error = new FeedProxyError(
        raw.error || 'Failed to fetch feed',
        raw.errorCount,
        raw.nextRetryAt
      );
      throw error;
    }

    // Unwrap the feed from the response
    return {
      title: raw.feed.title,
      description: raw.feed.description,
      siteUrl: raw.feed.siteUrl,
      imageUrl: raw.feed.imageUrl,
      items: raw.feed.items,
      fetchedAt: Date.now(),
      cursor: raw.cursor,
      generation: raw.generation,
      hasMore: raw.hasMore,
    };
  }

  /**
   * Discover feed URLs from a site URL.
   *
   * Returns RSS/Atom feed URLs as well as any advertised standard.site
   * (AT Protocol) document URIs (at://did/site.standard.document/rkey).
   */
  async discoverFeeds(
    siteUrl: string,
    timeoutMs?: number
  ): Promise<{ feeds: string[]; standardSites: string[] }> {
    const params = new URLSearchParams({ url: siteUrl });
    const raw = await this.fetch<{
      feeds?: string[];
      standardSites?: string[];
      error?: string;
      blocked?: boolean;
    }>(`/discover?${params}`, {}, timeoutMs);

    if (raw.error) {
      throw new FeedProxyError(raw.error, undefined, undefined, raw.blocked);
    }

    return { feeds: raw.feeds || [], standardSites: raw.standardSites || [] };
  }

  /**
   * Fetch multiple feeds in a single request with GUID-based filtering
   */
  async fetchFeedsBatch(
    feeds: Array<{
      url: string;
      since_guids?: string[];
      since_seq?: number;
      generation?: string;
      limit?: number;
    }>
  ): Promise<ProxyBatchResponse> {
    const raw = await this.fetch<RawBatchResponse & { error?: string }>(
      '/feeds',
      {
        method: 'POST',
        body: JSON.stringify({ feeds }),
      },
      BATCH_PROXY_TIMEOUT_MS
    );

    // Check if proxy returned an error response (e.g., 401 Unauthorized)
    if (!raw.feeds) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }

    // Unwrap each feed from the response
    const result: ProxyBatchResponse = { feeds: {} };

    for (const [url, entry] of Object.entries(raw.feeds)) {
      if (entry.error || !entry.feed) {
        result.feeds[url] = {
          title: 'Error',
          items: [],
          status: 'error',
          error: entry.error || 'Empty response from proxy',
          errorCount: entry.errorCount,
          nextRetryAt: entry.nextRetryAt,
        };
      } else {
        result.feeds[url] = {
          title: entry.feed.title,
          description: entry.feed.description,
          siteUrl: entry.feed.siteUrl,
          imageUrl: entry.feed.imageUrl,
          items: entry.feed.items,
          status: 'ready',
          lastFetchedAt: Date.now(),
          cursor: entry.cursor,
          generation: entry.generation,
          hasMore: entry.hasMore,
        };
      }
    }

    return result;
  }

  /**
   * Fetch standard.site documents for multiple authors in a single request.
   *
   * Each entry is an author DID, optionally scoped to a publication (`siteUri`:
   * an `at://...publication/rkey`, or omitted for all), and optionally carrying
   * the per-scope content digest the client last saw (`since_digest`) — a match
   * returns a bodyless `unchanged` entry.
   * Returns the proxy's per-author entries verbatim (already in SocialDocument
   * shape on a `ready` result).
   */
  async fetchDocumentsBatch(
    authors: Array<{
      did: string;
      siteUri?: string;
      since_digest?: string;
    }>
  ): Promise<ProxyDocumentEntry[]> {
    const raw = await this.fetch<RawDocumentBatchResponse>(
      '/documents',
      {
        method: 'POST',
        body: JSON.stringify({ authors }),
      },
      BATCH_PROXY_TIMEOUT_MS
    );

    if (!raw.authors) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }

    return raw.authors;
  }

  /**
   * Fetch a single standard.site document by its at:// URI (on-demand read of a
   * curated Collection piece). Returns the resolved document, or null when the
   * proxy can't resolve it (bad URI / missing record).
   */
  async fetchDocument(uri: string): Promise<ProxyDocument | null> {
    const raw = await this.fetch<{ document?: ProxyDocument; error?: string }>(
      `/document?uri=${encodeURIComponent(uri)}`,
      { method: 'GET' }
    );
    return raw.document ?? null;
  }

  /**
   * Fetch Constellation social context for a batch of link posts (Phase 3):
   * recommend/quote counts + "who else linked this article" (with handles +
   * notes). Best-effort adornment — the proxy degrades each item silently.
   */
  async fetchSocialContext(items: SocialContextQuery[]): Promise<SocialContextResult[]> {
    const raw = await this.fetch<RawSocialContextResponse>('/social-context', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });

    if (!raw.items) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }

    return raw.items;
  }

  /**
   * Fetch the network-wide mention breakdown for a batch of article URLs
   * (Phase 5): per-lane distinct-DID counts + a deduped total, keyed back by the
   * original URL. Best-effort adornment — the proxy returns empty per URL on a
   * cold/sub-threshold lookup and enriches in the background for a later poll.
   */
  async fetchArticleMentions(
    urls: string[],
    docUris?: Record<string, string>,
    // A watcher's freshness: counts no older than this (services/save-watches.ts).
    opts: { maxAgeMs?: number } = {}
  ): Promise<ArticleMentionsResult[]> {
    const raw = await this.fetch<RawMentionsResponse>('/mentions', {
      method: 'POST',
      body: JSON.stringify({
        urls,
        ...(docUris ? { docUris } : {}),
        ...(opts.maxAgeMs ? { maxAgeMs: opts.maxAgeMs } : {}),
      }),
    });

    if (!raw.items) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }

    return raw.items;
  }

  /**
   * Fetch the people inside one mention lane (Phase 5 "see existing items"): who
   * referenced this article URL via that lane, each with their note + a link out
   * to the post / card / highlight. Resolved lazily on lane expand. Best-effort —
   * the proxy returns an empty list rather than error on a Constellation outage.
   */
  async fetchMentionLaneItems(
    url: string,
    lane: string,
    docUri?: string
  ): Promise<MentionLaneItemsResult> {
    const raw = await this.fetch<RawMentionLaneResponse>('/mention-lane', {
      method: 'POST',
      body: JSON.stringify({ url, lane, ...(docUri ? { docUri } : {}) }),
    });

    if (!raw.entries) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }

    return {
      entries: raw.entries,
      ...(raw.sembleContext ? { sembleContext: raw.sembleContext } : {}),
    };
  }

  /**
   * The real titles of up to 50 pages (POST /page-titles), keyed by the URL as
   * sent, for the reader's list of an article's links. `pending` means some
   * page was still being read: asking again may find more.
   */
  async fetchPageTitles(
    urls: string[]
  ): Promise<{ titles: Record<string, string>; pending: boolean }> {
    const raw = await this.fetch<{ titles?: unknown; pending?: unknown; error?: string }>(
      '/page-titles',
      { method: 'POST', body: JSON.stringify({ urls }) }
    );
    if (!raw.titles || typeof raw.titles !== 'object') {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }
    const titles: Record<string, string> = {};
    for (const [url, title] of Object.entries(raw.titles as Record<string, unknown>)) {
      if (typeof title === 'string') titles[url] = title;
    }
    return { titles, pending: raw.pending === true };
  }

  /**
   * Fetch the public link page's data for one article URL (POST /link): page
   * metadata, lane counts and the people in each non-empty lane.
   */
  async fetchLinkPage(url: string): Promise<LinkPageResult> {
    const raw = await this.fetch<Partial<LinkPageResult> & { error?: string }>('/link', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    if (typeof raw.url !== 'string' || !Array.isArray(raw.lanes)) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }
    return {
      url: raw.url,
      meta: raw.meta ?? null,
      total: raw.total ?? 0,
      lanes: raw.lanes,
      entries: raw.entries ?? {},
      ...(raw.semble && Array.isArray(raw.semble.connections)
        ? {
            semble: {
              cardUrl: raw.semble.cardUrl ?? null,
              // A malformed connection (a proxy ahead of or behind this
              // Worker) is dropped rather than failing the whole page.
              connections: raw.semble.connections.filter(
                (c) =>
                  c?.curator &&
                  typeof c.curator.did === 'string' &&
                  typeof c.other?.url === 'string'
              ),
            },
          }
        : {}),
      pending: raw.pending === true,
      unavailable: raw.unavailable === true,
    };
  }

  /** `doi`: the DOI the page declared, so notes on the paper's other addresses come too. */
  async fetchMarginHighlights(
    url: string,
    doi?: string | null
  ): Promise<{ notes: MarginHighlightResult[]; capped: boolean }> {
    const raw = await this.fetch<RawMarginHighlightsResponse>('/margin-highlights', {
      method: 'POST',
      body: JSON.stringify(doi ? { url, doi } : { url }),
    });
    if (!raw.notes) throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    return { notes: raw.notes, capped: raw.capped === true };
  }

  /**
   * Fetch the linkblog registry (Phase 6): the DIDs of everyone with a Skyreader
   * linkblog, from the proxy's cached Constellation marker query. Best-effort —
   * the proxy returns an empty list on a Constellation outage rather than error.
   */
  async fetchLinkblogRegistry(): Promise<string[]> {
    const raw = await this.fetch<{ dids?: string[]; error?: string }>('/linkblog-registry');
    if (!raw.dids) {
      throw new FeedProxyError(raw.error || 'Invalid response from feed proxy');
    }
    return raw.dids;
  }

  /**
   * Fetch a URL and return cleaned, extracted article content (Defuddle, done
   * proxy-side and cached).
   */
  /**
   * The crawler's signed Web Bot Auth key directory, as a raw Response: the
   * caller relays the body AND the signature headers verbatim (see
   * routes/web-bot-auth.ts). Fetched with `cache: 'no-store'` because the
   * directory is self-signed with a short expiry — a cached copy would be
   * served past its signature's validity, and the Worker's outbound fetch would
   * otherwise happily cache a response carrying `Cache-Control: max-age`.
   * Throws FeedProxyError (with `status`) on any non-2xx.
   */
  async fetchSignatureDirectory(): Promise<Response> {
    const headers = new Headers();
    headers.set('X-Proxy-Secret', this.proxySecret);
    setRequestIdHeader(headers);
    const response = await fetch(`${this.proxyUrl}/http-message-signatures-directory`, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(DEFAULT_PROXY_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = new FeedProxyError(`Signature directory unavailable: HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return response;
  }

  /**
   * `userDid` is the reader the extraction is for: a PDF parse is charged to
   * their daily allowance (services/pdf-quota.ts), and once it is spent — or
   * when their plan doesn't include PDFs — the proxy is told not to parse PDFs
   * for them. Every caller acting for a reader passes it.
   *
   * `articleOnly` is for background reads no reader asked for (the saved-search
   * matcher): web pages only, so no PDF parse or EPUB download is ever spent on
   * them.
   */
  async extract(
    url: string,
    // `background`: nobody is waiting on this one (a backfill of imported saves),
    // so the proxy runs it in its small background lane and sheds it first.
    opts: { userDid?: string; articleOnly?: boolean; background?: boolean } = {}
  ): Promise<ExtractedArticle> {
    const proxyUrl = `${this.proxyUrl}/extract`;
    const { userDid, articleOnly, background } = opts;
    const access = userDid ? await pdfAccess(this.env, userDid) : 'ok';
    const allowPdf = access === 'ok' && !articleOnly;

    const headers = new Headers();
    headers.set('X-Proxy-Secret', this.proxySecret);
    headers.set('Content-Type', 'application/json');
    setRequestIdHeader(headers);

    let response: Response;
    try {
      response = await fetch(proxyUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          url,
          ...(allowPdf ? {} : { allowPdf: false }),
          ...(background ? { background: true } : {}),
        }),
        signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        const timeout = new FeedProxyError(
          `That article took too long to fetch (after ${Math.round(EXTRACT_TIMEOUT_MS / 1000)}s).`
        );
        timeout.transient = true;
        timeout.unavailable = true;
        throw timeout;
      }
      throw err;
    }

    // The proxy answers 200 with `{ error, blocked }` for everything it
    // determined — the site refused us, the fetch timed out, the page was too
    // large (see the status contract on its /extract route). A 5xx body does not
    // survive the hop from Fly to here, so a non-2xx means the app never
    // answered at all and the body is the edge's, not ours.
    // Charged whether or not the parse succeeded: the Worker ran either way.
    if (userDid && response.headers.get('X-Pdf-Parsed') === '1') {
      await chargePdfParse(this.env, userDid);
    }

    type ExtractBody = Partial<ExtractedArticle> & {
      error?: string;
      blocked?: boolean;
      pdf?: boolean;
      epub?: boolean;
      transient?: boolean;
    };
    const text = await response.text();
    let body: ExtractBody | null;
    try {
      body = JSON.parse(text) as ExtractBody;
    } catch {
      body = null;
    }

    if (!response.ok) {
      // Carry the status and a snippet: without them an edge error is
      // indistinguishable from every other failure at the call site.
      const detail = body?.error || text.trim().slice(0, 200);
      const failed = new FeedProxyError(
        detail
          ? `Failed to extract article (HTTP ${response.status}): ${detail}`
          : `Failed to extract article: HTTP ${response.status}`,
        undefined,
        undefined,
        body?.blocked
      );
      // The proxy rejecting the request itself (a bad URL) is the page's; anything
      // else non-2xx is the proxy busy or the edge answering for it.
      failed.transient = response.status !== 400;
      failed.unavailable = failed.transient;
      throw failed;
    }

    if (!body) {
      throw new FeedProxyError('Failed to extract article: the feed service sent no JSON');
    }
    // The proxy recognised an EPUB and left it to us: a book is marked-up text
    // already, read here rather than by the proxy or the extractor Worker.
    if (body.epub === true) {
      if (articleOnly) throw new FeedProxyError('Not a web page');
      return await this.extractEpub(url, userDid, access);
    }
    if (body.error) {
      // A PDF refused for the plan, not the daily cap: the proxy only knows it
      // was told not to parse, so the reason is put back here.
      const upgradeRequired = body.pdf === true && access === 'not_supporter';
      const err = new FeedProxyError(
        upgradeRequired ? PDF_SUPPORTER_MESSAGE : body.error,
        undefined,
        undefined,
        body.blocked
      );
      err.pdf = body.pdf === true;
      err.upgradeRequired = upgradeRequired;
      // Not the page's fault: the proxy said so, or a PDF went unread for the
      // reader's plan or today's allowance, which a later day can change.
      err.transient = body.transient === true || (err.pdf && access !== 'ok');
      throw err;
    }

    return body as ExtractedArticle;
  }

  /**
   * An EPUB saved by link: fetched from the Worker (public internet only, per
   * global_fetch_strictly_public) and read by services/epub.ts. A Supporter
   * feature like PDFs; it costs no extractor call, so the daily PDF allowance
   * (`access === 'quota'`) doesn't apply.
   */
  private async extractEpub(
    url: string,
    userDid: string | undefined,
    access: PdfAccess
  ): Promise<ExtractedArticle> {
    const fail = (message: string, upgradeRequired = false): never => {
      const err = new FeedProxyError(message);
      err.pdf = true;
      err.format = 'epub';
      err.upgradeRequired = upgradeRequired;
      throw err;
    };
    if (access === 'not_supporter') fail(EPUB_SUPPORTER_MESSAGE, true);
    const maxBytes = userDid
      ? (await getUserTierLimits(this.env, userDid)).maxEpubUploadBytes
      : MAX_LINKED_EPUB_BYTES;
    let staged: StagedBook | null = null;
    try {
      // With a reader, the book streams into R2 and is read from there a range
      // at a time, and the save that follows keeps it rather than downloading
      // it again (routes/saved-pdf.ts storeLinkedOriginal). Without one (or
      // when R2 fails), it's held whole, under the smaller default cap.
      let book;
      if (userDid && this.env.SAVED_FILES) {
        staged = await stageLinkedBook(this.env.SAVED_FILES, userDid, url, maxBytes).catch(
          (err) => {
            if (!(err instanceof StagingError)) throw err;
            log.warn('epub_stage_failed', { message: err.message });
            return null;
          }
        );
      }
      if (staged) {
        book = await parseEpub(staged.file);
        if (!book.content) await staged.discard();
      } else {
        book = await parseEpub(await fetchEpub(url, Math.min(maxBytes, MAX_LINKED_EPUB_BYTES)));
      }
      return {
        title: book.title,
        author: book.author,
        description: book.description,
        content: book.content,
        domain: new URL(url).hostname.replace(/^www\./, '') || null,
        image: null,
        published: book.published,
        wordCount: book.wordCount,
        contentType: 'epub',
      };
    } catch (err) {
      await staged?.discard();
      if (err instanceof EpubError) return fail(err.message);
      throw err;
    }
  }
}
