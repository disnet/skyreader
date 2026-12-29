# Skyreader Backend

A Cloudflare Workers API between the apps and the AT Protocol: sign-in, the feed timeline, saves,
highlights, labels, search and the firehose poller. All storage is D1, with files in R2 and
per-reader Durable Objects.

Before finishing work, run `npm run check` (types and formatting) and the tests the change touches.

## Rules

- **Every new route checks the session, and every query on a reader's data is scoped to their DID.**
  `/api/internal/*` stays closed when `FEED_PROXY_SECRET` is unset.
- **An invocation gets 1,000 D1 queries**, counting each statement in a `batch` and sharing the
  ceiling with `fetch()`es. A new fan-out charges the `QueryLedger` and checks what it can afford
  (`src/services/document-store.ts`).
- **Reads never touch the crawler.** A feed refresh is one `GET /api/v2/timeline` over D1.
- **Migrations run before the new code ships**, so they must work with the Worker that's deployed.
  One that rebuilds a table carrying library triggers must make them again (`storage.md`).
- **Sources only one reader sees** (newsletters, Bluesky likes and bookmarks, push feeds) are never
  crawled and never go on the PDS. Every guard asks `isLocalOnlySubscription` / `notLocalOnlySql`.
- **Kept originals go through `SavedFileStore`**, never the bucket directly.
- **What an app does to the library** is an action in `src/services/library-actions.ts`. A new kind, or
  a change to one, starts with a case in `../shared/library/cases`.
- **Never compare `granted_scopes` strings.** Every check goes through `grantsScopes()`.
- **Errors go through `reportError()` / `reportMessage()`**, never Sentry directly. Log with
  `log.*`, a stable event name and fields. Never log a credential: nothing redacts it.

## Where the detail is

Each of these loads by itself when a matching file is opened with a file tool. If you got to the code
another way (search, a shell edit), read the one for your area first. They're in `.claude/rules/`:

| File                 | Covers                                                                     |
| -------------------- | -------------------------------------------------------------------------- |
| `feed-archive.md`    | Timeline, crawler ingest, standard.site documents, the query budget        |
| `storage.md`         | What each D1 table holds, and the traps in changing one                    |
| `private-sources.md` | Newsletters, Bluesky likes and bookmarks, push feeds                       |
| `pdfs-and-books.md`  | PDF and EPUB saves: uploads, links, kept originals, limits                 |
| `private-space.md`   | The reader's private spaces: saves, feed list, highlights, text and files  |
| `search.md`          | Full-text search and saved searches (the per-reader index, the Percolator) |
| `scopes.md`          | OAuth scopes: asked for when first used, checked by meaning                |
| `observability.md`   | Error reports, logs, request ids, what the cron records                    |

Routes are one file per area in `src/routes/`, wired up in `src/index.ts`; the rest is in
`src/services/` and `src/durable-objects/`. Operations are in [the runbook](../docs/RUNBOOK.md), and
review rules in [REVIEW.md](../REVIEW.md).

## Common tasks

### Adding a New API Endpoint

1. Create handler in `src/routes/`
2. Add route case in `src/index.ts`

### Adding a New Lexicon

1. Add schema in the repo-root `lexicons/app/skyreader/`
2. Serve it from `src/routes/lexicons.ts`; if it's a new collection, add it to `authFull.json` and `SKYREADER_REPO_SCOPES`
3. Merging publishes it; a new group needs a DNS record first (`docs/OAUTH_SCOPES.md`)

### Changing an MCP Tool

The MCP server's tools (`src/services/mcp/tools.ts`) are a public API. AI apps cache their schemas and
refresh them on their own schedule; the server can't make them. So an app can keep calling a tool
with an old schema for a long time, and every change has to work for it:

- **Adding is fine:** new optional arguments, new tools, new fields in a result. An old copy just
  doesn't use them.
- **Never remove or rename an argument.** Replace it, but keep accepting the old name as a
  deprecated alias, translated to the new one, and left out of `inputSchema` so new copies don't
  see it. List it in the tool's `aliases` so the server doesn't refuse it as unknown.
- **Never make an argument required, or narrow what it accepts** (a lower maximum, fewer enum values).
- **Never remove or rename a field in a result**, or change what it means.
- Bump `MCP_SERVER_INFO.version` (`src/services/mcp/server.ts`) when the tools change.

The server refuses arguments a tool doesn't take, so a misspelled filter never passes as a filtered
result. That's why a retired name needs its alias.

### Testing Against PDS Implementations

Readers' PDSes aren't all Bluesky's: rsky-pds (Blacksky), Cocoon, Tranquil and others differ in
rate-limit headers, DPoP nonce signalling and error wording. A test that stubs `fetch` by hand
encodes one of them. For anything that writes to or reads from the reader's PDS, use the fake in
`test/helpers/fake-pds.ts` and run the scenario over `PDS_PROFILES` (see `test/pds-compat.spec.ts`).
Only rely on what the spec fixes: an XRPC error's name (`isRecordNotFound` in `pds-client.ts`),
not its message; RateLimit-* headers only when they're there. When a PDS is seen doing something
new, add the trait to a profile. PDSClient tallies those traits per host (`services/pds-census.ts`,
`pds_host_traits`), and the admin's PDS page shows which hosts readers are on and what each does.

## OAuth

AT Protocol OAuth has specific requirements:

- **PKCE**: Required for all flows (S256 challenge)
- **DPoP**: Demonstrating Proof of Possession - tokens are bound to a key pair
- **Nonce**: Auth servers may require nonce in DPoP proofs (handle `use_dpop_nonce` error)

**Local Development:** Uses AT Protocol's [localhost client exception](https://atproto.com/specs/oauth#localhost-client-development) - a public client flow with virtual metadata, no tunnel or signing keys needed.

**Production:** Uses confidential client with `private_key_jwt` authentication. The `client_id` URL (`/.well-known/client-metadata`) must be publicly fetchable.

Debugging: stream logs with `npx wrangler tail`. `use_dpop_nonce` means retry with the nonce from the
response header; `invalid_client_metadata` (production only) means the `client_id` URL isn't
reachable or its metadata is wrong.

## Environment variables

```toml
[vars]
FRONTEND_URL = "https://skyreader.app"
ALLOWED_ORIGINS = "https://skyreader.app,https://staging.skyreader.app,..."
FEED_PROXY_URL = "https://skyreader-feed-proxy.fly.dev"

SENTRY_ENVIRONMENT = "production"   # "staging" in [env.staging]

# Secrets (set via `wrangler secret put`):
# FEED_PROXY_SECRET   - shared with the Fly.io proxy, both directions: outbound
#                       proxy calls and the inbound crawler endpoints
#                       (/api/internal/ingest, /api/internal/crawl-set), which
#                       are fail-closed when it is unset
# SENTRY_DSN          - error reporting (unset ⇒ silent no-op)
# HEARTBEAT_URL       - dead-man ping for the every-minute cron
# HEALTH_CHECK_SECRET - gates /api/health/deep (X-Health-Secret header)
# OPENALEX_API_KEY    - citation checks on watched saves and the Cited by tab
#                       (optional; keyless allowance without it)
#
# GIT_COMMIT_SHA is passed by CI at deploy time (`--var GIT_COMMIT_SHA:<sha>`)
# and reported by /api/health; a manual deploy reports "dev".
```

## Setting up your own

1. Create your own D1 database: `npx wrangler d1 create skyreader`
2. Copy the `database_id` from the command output
3. Replace `YOUR_D1_DATABASE_ID` in `wrangler.toml` with your database ID
4. Run migrations: `npx wrangler d1 migrations apply skyreader --local`

For staging, create a separate database with `npx wrangler d1 create skyreader-staging` and update the staging `database_id`.

To deploy it yourself: create the database, put its id in `wrangler.toml`, apply the migrations with
`--remote`, set the secrets, `npx wrangler deploy`, then check
`https://your-api.workers.dev/.well-known/client-metadata`. Skyreader itself ships with the Release
workflow (runbook, "Releasing").
