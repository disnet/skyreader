# skyreader-feed-proxy

A smart RSS/Atom feed caching proxy with selective item filtering. Fetches feeds from origins, parses them into normalized JSON, caches results, and supports returning only new items based on known GUIDs.

## Features

- **Feed Caching**: Stale-while-revalidate pattern for fast responses
- **Selective Filtering**: Return only items newer than known GUIDs
- **Multi-format Support**: RSS 2.0, Atom 1.0, JSON Feed, RDF 1.0
- **Bulk Fetching**: Fetch multiple feeds in parallel with per-feed filtering
- **Feed Discovery**: Find feed URLs from any website via HTML parsing and path probing
- **In-flight Deduplication**: Prevents duplicate simultaneous requests

## Quick Start

```bash
# Install dependencies
bun install

# Run locally
bun run dev

# Type check
bun run check
```

## API Reference

### GET /feed

Fetch a single feed with optional filtering.

```
GET /feed?url=https://example.com/feed.xml
GET /feed?url=https://example.com/feed.xml&since_guids=abc,def,ghi
GET /feed?url=https://example.com/feed.xml&since_guids=abc,def&limit=50
```

**Query Parameters:**

| Parameter     | Required | Description                                                                               |
| ------------- | -------- | ----------------------------------------------------------------------------------------- |
| `url`         | Yes      | Feed URL to fetch                                                                         |
| `since_guids` | No       | Comma-separated GUIDs the client already has                                              |
| `limit`       | No       | Max items when no GUID match (default: 100, max: 500)                                     |
| `preview`     | No       | `1` for a look before following: the newest posts, with nothing cached, crawled or pushed |

**Response Headers:**

| Header             | Values                                | Description                    |
| ------------------ | ------------------------------------- | ------------------------------ |
| `X-Cache`          | `HIT`, `STALE`, `MISS`, `REVALIDATED` | Cache status                   |
| `X-Cache-Age`      | seconds                               | Age of cached data             |
| `X-Filter`         | `MATCHED:<guid>`, `FULL`, `NONE`      | Filter result                  |
| `X-Total-Items`    | number                                | Total items in feed            |
| `X-Returned-Items` | number                                | Items returned after filtering |

**Response Body:**

```json
{
  "title": "Example Blog",
  "description": "A blog about examples",
  "siteUrl": "https://example.com",
  "imageUrl": "https://example.com/logo.png",
  "items": [
    {
      "guid": "unique-id-123",
      "url": "https://example.com/post/1",
      "title": "Post Title",
      "author": "John Doe",
      "content": "<p>Full HTML content...</p>",
      "summary": "Plain text summary...",
      "imageUrl": "https://example.com/post/1/image.jpg",
      "publishedAt": "2024-01-15T10:30:00.000Z"
    }
  ],
  "fetchedAt": 1705312200000
}
```

### POST /feeds

Bulk fetch multiple feeds with optional per-feed filtering.

**Simple format (no filtering):**

```json
POST /feeds
{
  "urls": [
    "https://example.com/feed1.xml",
    "https://example.com/feed2.xml"
  ]
}
```

**Detailed format (with filtering):**

```json
POST /feeds
{
  "feeds": [
    {
      "url": "https://example.com/feed1.xml",
      "since_guids": ["guid-a", "guid-b", "guid-c"],
      "limit": 50
    },
    {
      "url": "https://example.com/feed2.xml",
      "since_guids": ["guid-x"]
    }
  ],
  "limit": 100
}
```

**Response:**

```json
{
  "feeds": {
    "https://example.com/feed1.xml": {
      "feed": { ... },
      "cache": "HIT",
      "filter": "MATCHED:guid-a",
      "totalItems": 30,
      "returnedItems": 3
    },
    "https://example.com/feed2.xml": {
      "feed": { ... },
      "cache": "MISS",
      "filter": "FULL",
      "totalItems": 25,
      "returnedItems": 25
    }
  }
}
```

### GET /discover

Discover feed URLs from a website. Parses HTML for feed link tags and probes common feed paths.

```
GET /discover?url=https://example.com
```

**Query Parameters:**

| Parameter | Required | Description                        |
| --------- | -------- | ---------------------------------- |
| `url`     | Yes      | Website URL to discover feeds from |

**Response:**

```json
{
  "feeds": ["https://example.com/feed.xml", "https://example.com/atom.xml"]
}
```

**Discovery Process:**

1. Fetch the URL
2. If response content-type indicates a feed (RSS/Atom/XML), return the URL directly
3. Parse HTML for `<link>` tags with `type="application/rss+xml"` or `type="application/atom+xml"`
4. If no links found, probe common paths: `/feed`, `/rss`, `/atom.xml`, `/feed.xml`, `/rss.xml`, `/index.xml`

**Limits:**

- Max 10 feeds returned from HTML parsing
- Max 3 common paths probed (stops after first match)

**Error Response:**

```json
{
  "error": "Failed to fetch: HTTP 403"
}
```

### POST /extract

Fetch a URL and return cleaned, extracted article content (via [Defuddle](https://github.com/kepano/defuddle), run server-side with linkedom). Results are cached per URL for 7 days, since article content is effectively immutable — so repeat and cross-user extractions of the same article skip the fetch + parse.

```
POST /extract
Content-Type: application/json

{ "url": "https://example.com/some-article" }
```

**Response:**

```json
{
  "title": "Article Title",
  "author": "Jane Doe",
  "description": "A short summary.",
  "content": "<p>Cleaned article HTML…</p>",
  "domain": "example.com",
  "image": "https://example.com/cover.jpg",
  "published": "2026-01-02T00:00:00.000Z",
  "wordCount": 1234
}
```

`published` is normalized to ISO 8601 (or `null` if missing/implausible); all string fields are `null` when absent.

**Response Headers:**

| Header        | Description                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------- |
| `X-Cache`     | `HIT` (fresh cache), `MISS` (fetched + extracted), `COALESCED` (joined an in-flight extraction) |
| `X-Cache-Age` | Age of the cached entry in seconds (on `HIT`)                                                   |

**Error Response:**

```json
{
  "error": "example.com is blocking automated access (HTTP 403)…",
  "blocked": true
}
```

### GET /health

Health check endpoint (no authentication required).

```json
{
  "status": "ok",
  "timestamp": 1705312200000,
  "cachedFeeds": 42
}
```

### GET /stats

Cache statistics (requires authentication).

```json
{
  "total": 150,
  "fresh": 80,
  "stale": 50,
  "inFlight": 2,
  "cacheTtlSeconds": 900,
  "staleTtlSeconds": 3600,
  "errors": {
    "total": 12,
    "inBackoff": 8,
    "permanent": 3
  }
}
```

## Filtering Behavior

The `since_guids` parameter enables selective item filtering to reduce bandwidth:

1. **Client sends known GUIDs**: Pass 3-5 GUIDs of items the client already has
2. **Proxy finds first match**: Scans feed items (newest first) for matching GUID
3. **Returns newer items**: Only items appearing before the match are returned

| Scenario                    | X-Filter Header  | Items Returned         |
| --------------------------- | ---------------- | ---------------------- |
| No `since_guids` provided   | `NONE`           | All items              |
| GUID found in feed          | `MATCHED:<guid>` | Items newer than match |
| No GUID found (rotated out) | `FULL`           | Up to `limit` items    |

**Example flow:**

```bash
# Initial sync - client has nothing
curl "/feed?url=..."
# Returns 30 items, X-Filter: NONE

# Client stores items, later requests update
curl "/feed?url=...&since_guids=guid-1,guid-2,guid-3"
# 2 new items since guid-1
# Returns 2 items, X-Filter: MATCHED:guid-1

# Feed moved fast, all known GUIDs rotated out
curl "/feed?url=...&since_guids=old-guid&limit=50"
# Returns 50 items (capped), X-Filter: FULL
```

## Configuration

| Environment Variable           | Default  | Description                                                        |
| ------------------------------ | -------- | ------------------------------------------------------------------ |
| `PROXY_SECRET`                 | (none)   | Shared secret for `X-Proxy-Secret` (inbound + outbound)            |
| `DATA_DIR`                     | `./data` | SQLite database location                                           |
| `CACHE_TTL_SECONDS`            | `900`    | Fresh cache duration (15 min)                                      |
| `STALE_TTL_SECONDS`            | `3600`   | Stale cache max age (1 hour)                                       |
| `PORT`                         | `3000`   | HTTP server port                                                   |
| `INGEST_URL`                   | (none)   | Paired Worker base URL. **Unset ⇒ ingest disabled**                |
| `PDF_EXTRACTOR_URL`            | (none)   | pdf-extractor Worker. **Unset ⇒ PDFs can't be saved**              |
| `PDF_EXTRACTOR_SECRET`         | (none)   | Its `EXTRACT_SECRET` (Fly secret)                                  |
| `INGEST_INTERVAL_SECONDS`      | `15`     | Push cycle                                                         |
| `INGEST_BATCH_SIZE`            | `100`    | Items per push request                                             |
| `CRAWL_SET_INTERVAL_SECONDS`   | `300`    | How often to pull the crawl set                                    |
| `SENTRY_DSN`                   | (none)   | Error reporting; unset ⇒ no-op                                     |
| `WARM_HEARTBEAT_URL`           | (none)   | Dead-man ping after each successful warm tick                      |
| `GIT_COMMIT_SHA`               | `dev`    | Build stamp, reported by `/health`                                 |
| `WEB_BOT_AUTH_KEY`             | (none)   | Private Ed25519 JWK; set ⇒ upstream fetches are signed             |
| `WEB_BOT_AUTH_SIGNATURE_AGENT` | (none)   | https origin publishing the public key (`fly.toml`)                |
| `ROBOTS_ENABLED`               | `true`   | Honour robots.txt on the crawl path (`false` = debug)              |
| `YOUTUBE_API_KEY`              | (none)   | YouTube Data API key (Fly secret); set ⇒ YouTube feeds via the API |
| `YOUTUBE_API_REFRESH_SECONDS`  | `2700`   | Min interval between API refreshes of one YouTube feed             |

Observability setup and incident procedures live in [`docs/RUNBOOK.md`](../docs/RUNBOOK.md).

## Crawler identity and etiquette

Two things make the crawl a good citizen — and, to a CDN's bot manager, a
_recognisable_ one instead of an anonymous client that gets a 403 for having a
non-browser User-Agent. Both live in the proxy; the reader-facing effect is fewer
"Blocked by site" feeds.

### Web Bot Auth (signed fetches)

Every honest-UA upstream fetch carries an RFC 9421 HTTP Message Signature
(Ed25519) over the target authority, plus a `Signature-Agent` header naming the
origin where the public key is published:

```
Signature-Agent: "https://api.skyreader.app"
Signature-Input: sig1=("@authority" "signature-agent");created=…;keyid=…;alg="ed25519";expires=…;nonce=…;tag="web-bot-auth"
Signature: sig1=:…:
```

A verifier fetches `https://api.skyreader.app/.well-known/http-message-signatures-directory`
to get the key. The Worker relays that path from this proxy's
`GET /http-message-signatures-directory`, which signs the directory response per
request (the spec requires the directory to be self-signed with a short expiry, so
it can't be a static file). The private key only ever lives here.

**Provisioning (once):**

```bash
cd feed-proxy
bun run keygen:web-bot-auth          # prints the private JWK on stdout
fly secrets set WEB_BOT_AUTH_KEY='<that JSON>' -a skyreader-feed-proxy
fly secrets set WEB_BOT_AUTH_KEY='<that JSON>' -a skyreader-feed-proxy-staging
```

Staging and prod share one key and one `WEB_BOT_AUTH_SIGNATURE_AGENT`
(`https://api.skyreader.app`, in both `fly.toml`s): they are the same crawler.
Signing turns on as soon as the secret exists (`/stats` → `crawler.webBotAuth`,
and the boot log line `Web Bot Auth: signing upstream fetches as …`). Verify the
published directory with:

```bash
curl -si https://api.skyreader.app/.well-known/http-message-signatures-directory
# 200, Content-Type: application/http-message-signatures-directory+json,
# Signature-Input with tag="http-message-signatures-directory", keys[0].x = the public key
```

**Registration (once, after the directory is live):** Cloudflare dashboard →
Manage Account → Configurations → **Bot Submission Form**; verification method
**Request Signature**; key directory URL as above; category **Feed Fetcher**;
User-Agent `Skyreader/1.0 (+https://skyreader.app)`. Approval lists the crawler in
Cloudflare Radar's bot directory and exempts it from Bot Fight Mode on every
Cloudflare-fronted site. Being verified requires the etiquette below — losing it is
what happens if the crawler ignores robots.txt rules addressed to it, or crawl-delay.

**Rotation:** mint a new key, set the secret on both apps, redeploy. Cloudflare
re-reads the directory (it honours the `max-age=86400`), so expect up to a day of
unverified requests; the old key can't be served alongside the new one yet.

### robots.txt (crawl path only)

The crawl — the warm loop and the demand-driven feed refreshes it shares — asks
`/robots.txt` before fetching a feed (RFC 9309; per-origin cache, 24h; product
token `skyreader`). Only a group that **names Skyreader** can disallow a feed: a
disallowed feed is recorded like a site-side block (`… is blocking automated
access (its robots.txt disallows Skyreader …)`, retried daily) so the reader sees
"Blocked by site" and the admin feed-health view counts it. `User-agent: *` rules
are written for search crawlers, and every crawled feed is one a reader subscribed
to, so their `Disallow` is not applied (the convention Google's Feedfetcher and the
mainstream readers follow). `Crawl-delay` is honoured from whichever group applies
(the named one, else `*`), per host up to 60s; a fetch whose turn is more than 15s
away is deferred to the next cycle rather than slept on. How to block us is documented
for site owners at docs.skyreader.app/crawler/.

Redirects are re-checked: a feed that 301s into another path — or another host —
is judged by the target's own robots.txt, and a disallow there is recorded the
same way. (Crawl-delay is not re-applied per hop; the slot the first check
reserved covers the whole fetch.) The Web Bot Auth signature is likewise re-made
for each hop, since it covers `@authority` — replaying the first hop's signature
at the redirect target would arrive as a _failed_ signature, which is worse than
sending none.

Deliberately exempt, because they are one person's request carried out once, not
a crawl: `POST /extract` (a reader clicked Save) and `GET /discover` (a reader
typed a site into Subscribe). Deliberately lenient: an _unavailable_ robots.txt
(5xx, timeout) is treated as no restrictions and re-probed after an hour, where the
RFC would allow assuming a full disallow.

## YouTube feeds (Data API)

`youtube.com/feeds/videos.xml` answers 404 to datacenter IPs, ours included, while the same URL
works in a browser. With `YOUTUBE_API_KEY` set, the crawl answers those URLs from the YouTube Data
API v3 instead (`src/youtube-api.ts`): subscriptions keep their `feeds/videos.xml` URL, and the
API's answer is rendered as the Atom document YouTube would have served, so parsing, item guids
(`yt:video:<id>`) and the ingest push are unchanged. No request goes to youtube.com, so robots.txt
doesn't apply. Without a key, YouTube feeds are fetched directly as before.

Quota: the default allowance is 10,000 units a day. A channel feed costs 1 unit per refresh, a
playlist 2, a legacy `user=` feed 3. A successful refresh parks the feed in `next_retry_at` (with
`error_count` 0) for `YOUTUBE_API_REFRESH_SECONDS`, 45 min by default: about 32 units per channel
per day, so roughly 300 channels per key. Keep it under `WARM_TARGET_CYCLE_SECONDS` or the
crawl-cycle warning fires. If the quota runs out, API calls pause for an hour and the feeds back off
as on a 429. `/stats` → `crawler.youtubeApi` reports calls made and any pause. Staging and
production should use separate keys (separate Google Cloud projects), or they share one quota.

On boot with a key, YouTube feeds still in backoff from a direct-fetch failure (a 404, or the old
robots.txt disallow) are released so they're fetched again at once; failures the API path recorded
(`YouTube API: …`) keep their backoff.

## Ingest push (crawler mode)

With `INGEST_URL` set, this proxy stops being a read path for the reader and becomes the crawler
for exactly ONE Worker + D1 pair (prod proxy → prod Worker, staging proxy → staging Worker):

- **Push:** the durable item log _is_ the outbox. `push_state(seq, pushed_hash)` records what has
  reached D1; a row is dirty when it's missing there or its `content_hash` has changed since. Dirty
  rows drain in seq order to `POST {INGEST_URL}/api/internal/ingest`; delivery is at-least-once and
  the Worker's upsert is idempotent. Failures back off and retry the same rows.
- **Pull:** every `CRAWL_SET_INTERVAL_SECONDS` the proxy fetches
  `GET {INGEST_URL}/api/internal/crawl-set` and stamps `last_requested_at` on each feed, which is
  what keeps the warm loop working now that reads no longer touch this box.
- **Health:** immediately after each crawl-set pull, the proxy posts every crawl-set feed with
  something wrong with it to `POST {INGEST_URL}/api/internal/feed-health` — erroring
  (`error_count > 0`), starved (not fetched in `CRAWL_STALE_MS`, 2 h), or both. The erroring ones
  are how a reader learns its feed is dead rather than idle, since reads no longer come through here
  and a failing feed is otherwise indistinguishable from one that hasn't published; the starved ones
  are the admin's alarm that this box can't keep up with its crawl set. The payload is the
  **complete** trouble set: the Worker infers recovery from a feed's absence, so a partial report
  silently marks feeds healthy. Timestamps are converted from this box's milliseconds to seconds
  here, once.
- The per-feed cap (`FEED_ITEMS_CAP = 200`) bounds the **outbox**, not the archive: D1 retains
  everything it has ingested. `push_state` cascades with every `feed_items` delete.

See `docs/plans/D1_FEED_TIMELINE.md`.

## Cache Behavior

| Cache State | Age       | Behavior                    |
| ----------- | --------- | --------------------------- |
| **Fresh**   | < 15 min  | Return immediately          |
| **Stale**   | 15-60 min | Return + background refresh |
| **Expired** | > 60 min  | Fetch synchronously         |

The proxy uses HTTP conditional requests (ETag, Last-Modified) to minimize bandwidth when refreshing.

## Error Handling

The proxy implements intelligent error handling with retry logic and circuit breaker patterns.

### Error Classification

| Category        | HTTP Status Codes       | Behavior                                 |
| --------------- | ----------------------- | ---------------------------------------- |
| **Transient**   | 429, 500, 502, 503, 504 | Retry with exponential backoff           |
| **Permanent**   | 401, 403, 404, 410      | No retry for 7 days                      |
| **Recoverable** | Other 4xx errors        | Limited retries, then treat as permanent |

Network errors (timeouts, DNS failures) are treated as transient.

### Backoff Strategy

- **Base delay**: 5 minutes
- **Exponential backoff**: `min(5min × 2^errorCount, 24 hours)`
- **Permanent errors**: 7-day backoff
- **Max recoverable errors**: After 5 consecutive failures, treated as permanent

| Error Count | Backoff Duration   |
| ----------- | ------------------ |
| 1           | 5 minutes          |
| 2           | 10 minutes         |
| 3           | 20 minutes         |
| 4           | 40 minutes         |
| 5           | 1 hour 20 minutes  |
| 6+          | Capped at 24 hours |

### Circuit Breaker

When a feed is in backoff:

1. Fetch attempts are skipped entirely
2. Cached data (if available) is returned immediately
3. After backoff expires, a single fetch is attempted
4. On success, error tracking resets to zero

### Error Response in Bulk Endpoint

The `/feeds` endpoint includes error information even when returning cached data:

```json
{
  "feeds": {
    "https://failing-feed.com/rss": {
      "feed": { "title": "", "items": [] },
      "cache": "MISS",
      "filter": "LIMITED",
      "error": "HTTP 503",
      "errorCount": 3,
      "nextRetryAt": 1705315800000
    }
  }
}
```

### Stats Endpoint

The `/stats` endpoint includes error statistics:

```json
{
  "total": 150,
  "fresh": 80,
  "stale": 50,
  "inFlight": 2,
  "cacheTtlSeconds": 900,
  "staleTtlSeconds": 3600,
  "errors": {
    "total": 12,
    "inBackoff": 8,
    "permanent": 3
  }
}
```

## Deployment

### Fly.io

Two apps, one per environment — `skyreader-feed-proxy` (prod, `fly.toml`) and
`skyreader-feed-proxy-staging` (staging, `fly.staging.toml`). Each pushes into its own Worker's D1
and holds its own `PROXY_SECRET`; keep the two config files in sync apart from `app` and
`INGEST_URL`. Each app runs exactly ONE machine (see the singleton invariant in `fly.toml`).

```bash
# Create app
fly apps create skyreader-feed-proxy

# Set secret
fly secrets set PROXY_SECRET=your-secret-here

# Deploy (staging: add --config fly.staging.toml)
fly deploy
```

### Docker

```bash
docker build -t skyreader-feed-proxy .
docker run -p 3000:3000 \
  -e PROXY_SECRET=your-secret \
  -v $(pwd)/data:/data \
  skyreader-feed-proxy
```

## Architecture

```
Client Request
     │
     ▼
┌─────────────────────────────────────────────┐
│              Hono HTTP Server               │
├─────────────────────────────────────────────┤
│  1. Auth check (X-Proxy-Secret)             │
│  2. Parse filtering params                  │
│  3. Check SQLite cache                      │
│     ├─ Fresh: return immediately            │
│     ├─ Stale: return + background refresh   │
│     └─ Miss: fetch synchronously            │
│  4. Apply GUID filtering                    │
│  5. Return filtered JSON                    │
└─────────────────────────────────────────────┘
     │
     ▼ (on cache miss/stale)
┌─────────────────────────────────────────────┐
│           Feed Fetcher                      │
│  • Conditional requests (ETag/Last-Mod)     │
│  • In-flight deduplication                  │
│  • Parse RSS/Atom/JSON Feed/RDF             │
│  • Store in SQLite cache                    │
└─────────────────────────────────────────────┘
```

## Differences from skyreader-feed-cache

This is an enhanced version of `skyreader-feed-cache` with:

| Feature                 | feed-cache | feed-proxy |
| ----------------------- | ---------- | ---------- |
| Basic caching           | ✓          | ✓          |
| GUID filtering          | ✗          | ✓          |
| Per-feed bulk filtering | ✗          | ✓          |
| Filter metadata headers | ✗          | ✓          |

Use `feed-cache` for simple caching. Use `feed-proxy` when clients need incremental updates.
