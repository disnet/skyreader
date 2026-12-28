# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository Structure

This is a monorepo with 10 packages:

- `backend/` - Cloudflare Workers API
- `frontend/` - SvelteKit PWA
- `admin/` - SvelteKit admin dashboard (Cloudflare Pages)
- `feed-proxy/` - Feed crawler + article extraction (Fly.io; one app per environment)
- `pdf-extractor/` - Cloudflare Worker that reflows saved PDFs into reader HTML, for the feed proxy's `/extract` (PDFs saved by link) and the backend's `POST /api/saved/pdf` (uploads)
- `canvas/` - Skyreader Canvas, a visual canvas for thinking at `canvas.skyreader.app` (Svelte + Vite, Cloudflare Pages; a browser-only atproto client, no backend). Came over from its own repo, epsilon
- `linkblog-site/` - Standalone SvelteKit app rendering public linkblogs at `linkblogs.skyreader.app` (Cloudflare Pages)
- `extension/` - Chrome + Firefox extension for one-click saves with live-DOM article extraction (Manifest V3)
- `mobile/` - The native phone apps: the iPhone app (SwiftUI, in progress), a framework-free reader page, and a bare Android app (Kotlin) that shows it
- `docs-site/` - User-facing docs at `docs.skyreader.app` (Astro Starlight; Cloudflare Pages)

Each package has its own CLAUDE.md with detailed guidance.

`shared/reader/` isn't a package: plain TypeScript (no framework, no dependencies) that the
frontend, `canvas/` and `mobile/` import by relative path, so they read alike: quote selectors
(`textSelector.ts`, how a highlight finds its passage), the reading fonts (`fonts.ts`), page
turning (`paginator.ts`), growing a selection (`selectionSteps.ts`, `selectionUnits.ts`), and, for
the frontend and `mobile/`, cleaning an article's HTML (`sanitize.ts`), telling footnotes from other
links (`footnotes.ts`), a video's transcript and player (`transcript.ts`), drawing highlights (`highlightMarks.ts`) and dragging a highlight's
ends (`endDrag.ts`). Canvas draws highlights with the CSS Custom Highlight API instead. Each app's Vite config allows the folder, and the frontend, canvas and
mobile workflows run on changes to it.

`shared/library/cases/` isn't code either: JSON cases saying what each thing a reader does (archive,
tag, highlight, file in a collection) makes of their library. The backend and the iPhone app
run them, and the Android app will, so they all agree; see its README.

The Obsidian plugin lives in its own repository, [disnet/skyreader-obsidian](https://github.com/disnet/skyreader-obsidian),
since Obsidian installs plugins from a repository whose root holds `manifest.json`. It pulls
`GET /api/highlights/sync` (`backend/src/routes/highlight-sync.ts`); its `SyncSource` type mirrors
`ExportSource` in `backend/src/services/export/render.ts`, so a change to one is a change to both.

## What is Skyreader?

A reading app that helps you make sense of what you read. It brings everything you follow — RSS, newsletters, social posts, YouTube, the Atmosphere — into one calm place, gives you a focused surface to read and annotate it, and helps it become understanding through highlights, margin notes, a linkblog, and integrations with sensemaking tools (Semble, Margin).

It's built on the AT Protocol (Bluesky): subscriptions, saved articles, and shares can sync to the user's Personal Data Server (PDS), so a reader's reading life is portable and outlives any one app. That ownership is the **foundation, not the headline** — lead with reading, not protocol jargon. Read state lives server-side in D1, not the PDS — and so do saves, which are canonical in D1 (optionally also in a Semble/Margin collection via external backing, and mirrored as metadata into a _private_ atproto space on the reader's PDS; Skyreader writes no public `app.skyreader.feed.saved` record — see the Copy & Voice accuracy note below). Features offline support (PWA + IndexedDB), real-time updates, and calm social sharing via linkblogs.

## Design Context

Two root files capture product strategy and the visual system. Read them before designing or
restyling any frontend surface.

- **`PRODUCT.md`** — strategic context (register: `product`). Primary user is **anyone who reads to
  understand** (the Bluesky/atproto crowd a welcome subset, not the gate); the spine is reading →
  sensemaking, with ownership as the foundation, not the headline. Personality is **calm, focused,
  quiet** (reading-first). Carries the motto, **"Your attention is yours"**, with its feature test,
  the anti-references, and 6 design principles, the core one being **"the text is the product"**
  (followed by **"reading should add up"**).
- **`DESIGN.md`** — the visual system in Stitch six-section format, with normative YAML token
  frontmatter. North Star: **"The Reading Room."** Key rules: **One Blue** (`#0066cc` is the only
  interaction blue; `#2563eb` / `#3b82f6` / `#0085ff` are drift to consolidate), **Flat-By-Default**
  (shadows only on overlapping/floating elements), one UI typeface (system sans), true-white body
  (never warm paper). `.impeccable/design.json` is the machine-readable sidecar (tonal ramps,
  shadow/motion tokens, component snippets).

These were generated by `/impeccable init` + `/impeccable document`; re-run `document` if the
design drifts.

### Copy & Voice: the Atmosphere framing

When writing user-facing copy about data ownership, portability, or AT Protocol, use the
**"Atmosphere"** framing rather than raw protocol jargon:

- The AT Protocol ecosystem is **"the Atmosphere"**; other AT Proto apps are **"Atmospheric apps."**
- Publishing the feed list to the reader's public repo is a **public feed list** (the Settings
  switch reads **"Make my feed list public"**; it was once called "Atmospheric sync", and code and
  `pds_sync_enabled` still use that name). Name it by what it does, making the list public, and
  contrast it with the reader's **private space**, where the list goes while it's off.
- Frame the default vs. opt-in honestly: by default, subscription/feed-list data is stored
  **privately on the Skyreader servers**; making the feed list public **also** stores it on the
  user's **atproto PDS**, making it backed up, usable by any Atmospheric app, and
  **publicly visible**. Always surface the public-visibility tradeoff.
- `PDS` is fine as a concrete noun once the framing is established (e.g. "stored on your PDS"), but
  don't _lead_ with it — lead with the Atmosphere/portability idea. **Accuracy note:** saves are
  canonical in **D1**. Skyreader writes no `app.skyreader.feed.saved` record to the reader's
  _public_ repo (that export, and the firehose import that mirrored it back, were removed — see
  `backend/src/routes/saved.ts`). It does mirror each save's metadata (link, title, author, description, image, when) into the
  reader's **private atproto space** (`backend/src/services/spaces/`), for readers who granted the
  space scope and whose PDS has Spaces: readable only by them and apps they allow, not public.
  Each save's article text goes there too, one way, as `app.skyreader.archive.snapshot` records
  whose body is an HTML blob (first and latest capture, capped at 100 MB a reader;
  `services/spaces/snapshots-sync.ts`). A save's PDF or EPUB goes there too, unless the
  reader turns it off (`user_settings.space_files`, on by default), as an `app.skyreader.archive.file` record with
  the file as a blob, 250 MB a reader; turning it off deletes them. The `pds_sync_enabled` flag now governs **subscriptions only** (plus
  the standard.site follow-graph mirror that rides the same switch); it has nothing to do with saves.
  With it off, a reader who granted the subscriptions space scope gets their feed list in a
  **private** subscriptions space instead (two-way, `services/spaces/subscription-store.ts`): call
  that the feed list in the reader's **private space**, never public.
  Highlights and notes are kept in the **private space** too, in their own space
  (`services/spaces/highlights-sync.ts`): private, two ways, and only for highlights on a page with
  a web address. Publishing a highlight to Margin is still the only way one becomes public.
  The one way a save becomes _public_ is the reader linking it somewhere public: **external backing**
  (turning on a Semble or Margin backup engine makes the user's whole Saved list _be_ a public
  foreign collection; see [External-backed saves](docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md)), or a
  **linked Shelf collection** (one collection kept in step with a Semble/Margin collection, or with
  the reader's public `community.lexicon.bookmarks.bookmark` records carrying one tag; see
  `docs/plans/SHELF_PLAN.md`). So in copy: saves are private
  unless the user backs them with Semble/Margin, which is public. The space copy is the reader's **private
  space**: say it's private, and never say saves are published to the PDS or are
  public there.
- Call the spaces the reader's **private space** ("your private space"), not a "private backup":
  frame it as private data kept in a place the reader controls (a part of their Atmosphere account
  that only they, and apps they allow, can read). Be honest that Skyreader keeps its own copy too.
- Keep the voice **calm, terse, reading-first** (per PRODUCT.md). Prefer one short clause over a
  paragraph; let the user act, don't oversell.

## Development Commands

### Full Local Development (with OAuth)

```bash
./scripts/dev-local.sh   # Starts feed proxy, backend, and frontend
```

This script runs D1 migrations, then starts the feed proxy (port 3000), backend Wrangler dev server (port 8787), and frontend Vite dev server (port 5173). The frontend proxies `/api` requests to the backend via Vite, avoiding CORS issues.

**Prerequisites:**

- [Bun](https://bun.sh) installed (for the feed proxy)
- Install dependencies: `cd feed-proxy && bun install`
- Create `backend/.dev.vars` with:
  ```
  FRONTEND_URL=http://127.0.0.1:5173
  FEED_PROXY_URL=http://127.0.0.1:3000
  # Shared with the proxy (dev-local.sh exports the same value as PROXY_SECRET).
  # Feed ingest is fail-closed, so without this the local reader stays empty.
  FEED_PROXY_SECRET=dev-proxy-secret
  ```

**Resetting the local database:**

```bash
rm -rf backend/.wrangler/state/v3/d1/
```

**Note:** Always access the frontend at `http://127.0.0.1:5173` (not `localhost`) — OAuth requires `127.0.0.1`.

Local development uses AT Protocol's [localhost client exception](https://atproto.com/specs/oauth#localhost-client-development), which allows OAuth without hosting client metadata or using tunnels.

### Backend (`backend/`)

```bash
npm run dev              # Start Wrangler dev server (port 8787)
npm run test             # Run vitest tests
npm run deploy           # Deploy to Cloudflare Workers
npm run cf-typegen       # Generate types from wrangler.toml

# Database
npx wrangler d1 execute skyreader --local --command "SQL"
npx wrangler d1 execute skyreader --local --file=migrations/FILE.sql
```

### Frontend (`frontend/`)

```bash
npm run dev              # Start Vite dev server (port 5173)
npm run build            # Production build → build/
npm run check            # Type checking (svelte-check)
```

**Note:** Access the frontend at `http://127.0.0.1:5173` for local development.

### Admin (`admin/`)

```bash
npm run dev              # Start Vite dev server (port 5174)
npm run build            # Production build → .svelte-kit/cloudflare/
npm run preview          # Preview build locally with wrangler
npm run check            # Type checking (svelte-check)
npm run deploy           # Build and deploy to Cloudflare Pages
```

### Docs (`docs-site/`)

```bash
npm run dev              # Astro dev server (port 5176)
npm run build            # Static build → dist/
npm run check            # astro check + prettier
```

User-facing docs (docs.skyreader.app), Astro Starlight on Cloudflare Pages. Pages are Markdown in
`src/content/docs/`; the sidebar lives in `astro.config.mjs` (add both when adding a page). Copy
must follow the Copy & Voice rules above — see `docs-site/CLAUDE.md`. Docs ride feature PRs: a
user-visible behavior change updates its docs page in the same PR.

### E2E Tests (root)

```bash
npm run test:e2e             # Run Playwright tests (starts servers automatically)
npm run test:e2e:ui          # Interactive Playwright UI
npm run test:e2e:headed      # Run with visible browser
```

Playwright spins up the backend (port 8787) and frontend (port 5173) via `webServer` config, or reuses already-running servers from `./scripts/dev-local.sh`.

**Prerequisites:**

- `backend/.dev.vars` must include `ALLOWED_ORIGINS=http://127.0.0.1:5173` and `E2E_TEST_MODE=true`
- Install: `npm install && npx playwright install chromium` (from root)

**Test structure:**

```
e2e/
├── global-setup.ts          # Applies D1 migrations before test run
├── backend-supervisor.sh    # Runs wrangler dev for Playwright, restarting it if it crashes
├── seed.ts                  # Seeds test data into D1 via the backend's /api/test/exec endpoint
├── fixtures.ts              # Custom Playwright fixtures (testUser, authedPage)
└── custom-fields.spec.ts    # Test specs
```

**Key patterns:**

- **Auth bypass:** `seed.ts` inserts users/sessions/settings directly into D1. The `authedPage` fixture sets the `session_id` cookie and `skyreader-auth` localStorage.
- **PDS disabled:** Seeded `user_settings` has `pds_sync_enabled=0` so tests don't need a real PDS.
- **Valid TIDs:** Seeded subscription rkeys must match `/^[a-z0-9]{13,}$/` (AT Protocol TID format).
- **Async PATCH:** The frontend fires subscription PATCH requests in the background. Use `page.waitForResponse()` to ensure D1 is updated before reloading.
- **Cleanup:** Each test's `testUser` fixture automatically deletes its seeded data after the test.
- **Sharded in CI:** `e2e.yml` splits the suite per test across 4 runners (one worker each — several
  workers against one dev stack flake), so a test must never depend on another having run first.
  The `Playwright E2E` job gates on all shards and merges their reports.
- **Canvas-only changes skip it:** a `changes` job diffs the PR (or queue entry) against its base,
  and when every file is under `canvas/` (or is a Canvas workflow) the shards are skipped and
  `Playwright E2E` passes. The workflow keeps no paths filter so that required check always reports.
- **Backend crashes:** `wrangler dev` sometimes dies mid-run in CI (a bare `✘ [ERROR]` after workerd
  "Broken pipe" lines). `backend-supervisor.sh` restarts it, and `seed.ts` waits for `/api/health`
  before every D1 call, so a crash costs a pause, not the rest of the shard. A failing shard uploads
  wrangler's full debug log as the `wrangler-logs-<shard>` artifact — that's where the crash's cause is.
- **Responsiveness budgets:** `responsiveness.spec.ts` budgets _work_, not milliseconds — dev-build
  counters (`frontend/src/lib/utils/workCounters.ts`, read via `window.__skyreaderWork`) check that
  one mark-read re-checks a few cards rather than the whole list, plus a CLS check on a return
  visit. A fail there is a reactivity regression, not a slow runner.
- **Merge queue:** every PR-check workflow also triggers on `merge_group`, and its concurrency group
  is `${{ github.head_ref || github.ref }}` (`head_ref` is empty in the queue). A new check workflow
  needs both, or a required check never reports and the queue stalls.

### PWA / Service Worker Tests (root)

```bash
npm run test:pwa             # Service worker + offline E2E (chromium + webkit)
```

These are **separate** from the main E2E suite (`playwright.pwa.config.ts`, specs in `e2e-pwa/`) because the service worker only exists in a **production build** — the main suite runs dev servers where the SW is disabled. This config builds the frontend and serves it via `vite preview` on port 4173 (no backend needed; PWA boot/offline behavior doesn't depend on the API).

- **Prereq:** `npx playwright install chromium webkit` (webkit = closest iOS Safari engine proxy).
- **What's covered:** `build-output.spec.ts` (the built SW precaches the shell as `/` not `index.html`, every precache URL exists, custom handlers present — fast disk-only checks), `service-worker.spec.ts` (registers → full precache → activated → controls; no-skew invariant), `offline.spec.ts` (offline reload + deep-link still render the shell; recovery overlay stays hidden).
- **webkit caveat:** Playwright webkit throws an internal error when navigating with `setOffline(true)`, so the offline-navigation tests are chromium-only (guarded with `test.skip`). webkit still verifies SW lifecycle + healthy load. True installed iOS Safari PWA behavior still needs manual device testing.

## Operations

[`docs/RUNBOOK.md`](docs/RUNBOOK.md) is the operational source of truth: health
endpoints, the external check list and thresholds, dead-man's-switch heartbeats,
error-tracking setup, per-alert response procedures, the SLOs those thresholds
answer to, and the alert-pruning ritual that keeps "silence means healthy" true.
Read it before changing anything under `backend/src/observability/`, the health or
telemetry routes, the client error reporter (`frontend/src/lib/services/telemetry.ts`),
or a deploy workflow's smoke-check step.

To ship to production, run the **Release** workflow (`gh workflow run release.yml`) rather than
tagging by hand: it checks staging is green, names the release by date and writes the notes. See
the runbook's "Releasing" section.

## Architecture Overview

```
Frontend (SvelteKit + Svelte 5)        Admin (SvelteKit + Svelte 5)
    ↓↑ HTTP/REST                           ↓↑ D1 (read-only)
Backend (Cloudflare Workers)           Cloudflare Pages
    ↓↑
AT Protocol (Bluesky PDS) + Fly.io Feed Proxy + Jetstream Firehose
```

### Backend Stack

- **Runtime:** Cloudflare Workers
- **Database:** D1 (SQLite) for all storage (sessions, feeds, shares, labels, etc.)
- **Durable Objects:** JetstreamPoller (long-running firehose connection via alarms)
- **Auth:** PKCE + DPoP OAuth flow
- **Cron:** Every 1 min (ping JetstreamPoller DO, cleanup rate limits), hourly (cleanup expired sessions/OAuth states)

### Frontend Stack

- **Framework:** SvelteKit 2.x with Svelte 5 runes
- **State:** Rune stores in `.svelte.ts` files (not writable stores)
- **Offline:** IndexedDB via Dexie.js + sync queue
- **PWA:** Service worker for offline support

### Admin Stack

- **Framework:** SvelteKit 2.x with Svelte 5 runes
- **Runtime:** Cloudflare Pages
- **Database:** D1 (SQLite) - reads the same database as the backend
- **Features:** Ops panel (cron liveness, firehose lag, document-stream lag + ingest saturation,
  proxy cache health) with 30-day trend
  sparklines, system metrics, user management, feed health monitoring, search/sort/pagination
- **Pages:** Dashboard (ops + metrics + trends), Users (list + detail), Feeds (health + error tracking),
  PDS (readers per PDS host and what each was seen doing, from `pds_host_traits`).
  Feed health is the crawler's own verdict from `feeds.error_count` / `feeds.crawl_stale`, not an
  inference from `last_ingest_at` — that only moves when a feed publishes, so it says nothing about
  whether the feed still works.
- **Deploy:** Cloudflare Pages via GitHub Actions (staging on push to main, production on release)

### Key Data Flow

1. **Auth:** Handle → DID resolution → OAuth PKCE/DPoP → session token
2. **Subscriptions:** Stored in user's PDS, cached locally in IndexedDB
3. **Feed Updates:** Fly.io proxy crawls feeds and pushes new items into D1 (`feed_items`); the
   frontend refreshes with one `GET /api/v2/timeline` query that joins subscriptions and read
   state. Reads never touch Fly — see `docs/plans/D1_FEED_TIMELINE.md`
4. **Social:** Jetstream firehose → D1 shares table → frontend polls for updates
5. **Documents:** the JetstreamPoller DO drains `site.standard.document` (filtered to
   subscribed authors) into D1, backfilling an author's back catalogue from their PDS at
   subscribe time; `/api/v2/documents/batch` serves from D1 behind the
   `documents_v2_enabled` gate, from the Fly proxy until it's flipped — see
   `docs/plans/DOCUMENTS_TO_D1.md`

## AT Protocol Integration

Skyreader's lexicons live in one place, the root `lexicons/app/skyreader/` directory (the backend
imports them from there and serves them at `/.well-known/lexicons/`). They're published to the
network with `goat lex publish` from the repo root; see `docs/OAUTH_SCOPES.md`.

- `feed/subscription.json` - RSS/atproto subscription record
- `social/follow.json` - In-app follow relationship
- `social/recommend.json` - One-tap public recommendation of an article (any URL)
- `reading/readAlong.json` - Reading-room join record
- `authFull.json` - OAuth permission set covering Skyreader's own collections (see `docs/OAUTH_SCOPES.md`)
- `feed/saved.json` - Saved article record — **metadata only, and not part of the public PDS
  sync.** Written only into a reader's personal _permissioned_ space (never the public repo): the
  reader's private space. See [the spaces memo](docs/plans/SPACES_SAVES_SPIKE.md)
- `space/saved.json` - The saved-space type's declaration; sign-in's `space:` scope names it
- `archive/snapshot.json` - One capture of a save's text in that space, its body a `text/html` blob.
  Written one way by `backend/src/services/spaces/snapshots-sync.ts`
- `archive/file.json` - A save's PDF or EPUB in that space, its body the file as a blob, unless the
  reader turned it off. Written one way by the same pass
- `space/savedAccess.json` - Permission set for that space (not requested by OAuth)
- `space/subscriptions.json` - The subscriptions space's declaration: the feed list, kept privately
  (and two ways) for a reader with Atmospheric sync off. See `backend/src/services/spaces/subscription-store.ts`
- `space/highlights.json` - The highlights space's declaration: each highlight as Margin's own
  `at.margin.note` plus Skyreader's sidecar, kept privately and two ways. See
  [the plan](docs/plans/SPACES_HIGHLIGHTS.md)
- `highlight/meta.json` - That sidecar (`app.skyreader.highlight.meta`, same rkey as the note): pins,
  review state, the full tag list, and the item the highlight is filed under
- `canvas/board.json` - One Skyreader Canvas (`canvas/`), or one member's layer of a shared one:
  positioned cards that hold only addresses, connections, and comments
- `space/canvases.json` - The reader's private canvas space (one per reader, key `self`)
- `space/sharedCanvas.json` - A shared canvas's member space (one per canvas, keyed by its rkey);
  each member writes their own layer there

Records are synced bidirectionally between the app and user's PDS.
