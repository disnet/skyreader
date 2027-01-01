# CLAUDE.md

Skyreader is a reading app that helps you make sense of what you read. It brings everything you
follow into one calm place (RSS, newsletters, social posts, YouTube, the Atmosphere), gives you a
focused surface to read and annotate it, and helps it become understanding through highlights, notes, a
linkblog, and tools like Semble and Margin. It's built on the AT Protocol, so a reader's library can
outlive any one app. That ownership is the **foundation, not the headline**.

## The packages

Read a package's own guide before working in it.

| Package          | What it is                                                                                               | Guide       |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ----------- |
| `backend/`       | Cloudflare Workers API; D1, R2, Durable Objects                                                          | `CLAUDE.md` |
| `frontend/`      | SvelteKit PWA, `skyreader.app`                                                                           | `CLAUDE.md` |
| `mobile/`        | The native phone apps: iPhone (SwiftUI, in progress), a bare Android app, and the reader page they share | `CLAUDE.md` |
| `canvas/`        | Skyreader Canvas, a visual canvas for thinking at `canvas.skyreader.app`; a browser-only atproto client  | `CLAUDE.md` |
| `feed-proxy/`    | Feed crawler and article extraction (Bun, Fly.io; one app per environment)                               | `README.md` |
| `pdf-extractor/` | Worker that reflows PDFs into reader HTML                                                                | `CLAUDE.md` |
| `linkblog-site/` | Public linkblogs and link pages (`linkblogs.` and `read.skyreader.app`)                                  | `CLAUDE.md` |
| `extension/`     | Chrome and Firefox extension for saving and subscribing                                                  | `CLAUDE.md` |
| `docs-site/`     | User-facing docs at `docs.skyreader.app` (Astro Starlight)                                               | `CLAUDE.md` |
| `admin/`         | Admin dashboard over the backend's D1                                                                    | `CLAUDE.md` |
| `cli/`           | Terminal client for feeds and saves                                                                      | `README.md` |

Shared between them:

- `shared/reader/`: plain TypeScript the frontend, `canvas/` and `mobile/` import by relative path, so
  they read alike (quote selectors, fonts, page turning, growing a selection; and for the frontend and
  `mobile/`, cleaning HTML, footnotes, transcripts and drawing highlights).
- `shared/library/cases/`: JSON cases for what each thing a reader does makes of their library. The
  backend and the iPhone app both run them; see its README.
- `lexicons/`: Skyreader's own AT Protocol record types.
- The Obsidian plugin is its own repository,
  [disnet/skyreader-obsidian](https://github.com/disnet/skyreader-obsidian). It pulls
  `GET /api/highlights/sync`, and its `SyncSource` type mirrors `ExportSource` in
  `backend/src/services/export/render.ts`: a change to one is a change to both.

## Rules

- **Docs ride feature PRs.** A change a reader can see updates its `docs-site/` page in the same PR.
- **Operations:** read [`docs/RUNBOOK.md`](docs/RUNBOOK.md) before changing `backend/src/observability/`,
  the health or telemetry routes, `frontend/src/lib/services/telemetry.ts`, or a deploy workflow's
  smoke check, and update it with the change. Ship to production with the **Release** workflow, never a
  tag by hand.
- **A new PR-check workflow** also triggers on `merge_group`, with the concurrency group
  `${{ github.head_ref || github.ref }}`, or the merge queue stalls.
- **Describing a feature here:** a rule someone could break goes in the package's `CLAUDE.md`, in a line or
  two. How a feature works goes in a file under that package's `.claude/rules/`, with the paths it's
  about. Aim to keep each `CLAUDE.md` under 200 lines, and don't list what a directory listing shows.

## Design

Read these before designing or restyling anything:

- **`PRODUCT.md`**: who it's for (people who read to understand), the motto "Your attention is yours" with
  its feature test, what to avoid, and the design principles, the first being "the text is the product".
- **`DESIGN.md`**: the visual system, "The Reading Room", with its tokens. **One Blue** (`#0066cc` is the
  only interaction blue), **flat by default** (shadows only on what floats), one UI typeface, articles on
  true white, never warm paper. `.impeccable/design.json` is generated from it.

## Copy and voice

Calm, terse, reading-first. One short clause over a paragraph. Let the reader act; don't oversell.

- **Say "the Atmosphere"** for the AT Protocol's world, and "Atmospheric apps" for its apps. Lead with
  what a reader can do, not with the protocol. "PDS" is fine once that's established.
- **"Public feed list"** is the switch "Make my feed list public". It was once "Atmospheric sync", and code
  and `pds_sync_enabled` still use that name. It covers subscriptions, and the standard.site publications they
  follow, and nothing else. Always say that it makes the
  list visible to anyone.
- **"Your private space"**, never "private backup": a part of the reader's Atmosphere account that only
  they, and apps they allow, can read.

What's true, to get right every time:

- By default everything is stored privately on Skyreader's servers, and Skyreader always keeps its own copy.
- For readers whose account supports it, these are in their private space too: saves, with their text; PDFs and EPUBs, on by default, which they can turn off in Settings; highlights and
  notes on pages with a web address; and the feed list while it isn't public. Saves, their text and files
  aren't there while the reader backs their saves with Semble or Margin.
- **Saves are never published to the PDS.** They become public only when the reader links them somewhere
  public: all of them with Semble or Margin, or one Shelf collection with a Semble or Margin collection or
  their public bookmarks with one tag. Never say that saves are public on the PDS.
- A highlight is private until the reader publishes it to Margin, or quotes it in something public: a
  Bluesky post, a linkblog post or a Semble connection.
- Linkblog posts, recommends, a collection the reader shares, and showing they're reading one are always public.
  Putting someone's collection on their Shelf is private.

The details and limits are in `docs-site/src/content/docs/your-data.md`, which has to stay true as well.

## Running it

```bash
./scripts/dev-local.sh   # migrations, then feed proxy (3000), backend (8787), frontend (5173)
```

Open `http://127.0.0.1:5173`, never `localhost`: OAuth's
[localhost exception](https://atproto.com/specs/oauth#localhost-client-development) needs the address.
It needs [Bun](https://bun.sh), `cd feed-proxy && bun install`, and `backend/.dev.vars`:

```
FRONTEND_URL=http://127.0.0.1:5173
FEED_PROXY_URL=http://127.0.0.1:3000
# Shared with the proxy (dev-local.sh exports the same value as PROXY_SECRET).
# Feed ingest is fail-closed, so without this the local reader stays empty.
FEED_PROXY_SECRET=dev-proxy-secret
```

To start over, `rm -rf backend/.wrangler/state/v3/d1/`. To query it,
`npx wrangler d1 execute skyreader --local --command "SQL"` in `backend/`.

Most packages have `npm run check`, and `npm test` where there are tests. From the root:

```bash
npm run test:e2e        # Playwright over the backend and frontend, started for you
npm run test:pwa        # the service worker and offline, over a production build
npm run format:check    # what the packages' own checks don't reach
```

`.claude/rules/e2e.md` covers both suites, and `.claude/rules/lexicons.md` the record types. They load by
themselves when a matching file is opened.

## How it fits together

```
Frontend, phone apps, extension, CLI
    ↓↑ HTTP
Backend (Cloudflare Workers, D1)  ←  Fly.io feed proxy (crawls feeds, pushes new items)
    ↓↑                            ←  Jetstream (subscriptions, standard.site documents)
The reader's PDS and private spaces
```

1. **Sign-in:** handle → DID → OAuth with PKCE and DPoP → a session.
2. **The library** (subscriptions, saves, highlights, read state) is in D1, and each app keeps a copy. The
   PDS gets the feed list if the reader makes it public; the private spaces are kept in step both ways,
   apart from text and files, which only go out.
3. **Feeds:** the proxy pushes new items into D1, and a refresh is one `GET /api/v2/timeline`. Reads never
   touch the proxy. See `docs/plans/D1_FEED_TIMELINE.md`.
4. **Documents:** a Durable Object drains `site.standard.document` for followed authors into D1. See
   `docs/plans/DOCUMENTS_TO_D1.md`.
