# CLAUDE.md

Skyreader Canvas: a visual canvas for thinking, served at canvas.skyreader.app (staging:
canvas-staging.skyreader.app). A browser-only atproto OAuth client (Svelte 5 + Vite, no SvelteKit)
on Cloudflare Pages: no Skyreader backend. Canvases live in the reader's own spaces; Skyreader saves
and highlights are read straight from the reader's private spaces with the reader's session.
`README.md` is the full reference: how to use it, the record model, sharing and permissions.

```bash
npm ci
npm run dev      # http://127.0.0.1:5173 (127.0.0.1, not localhost: OAuth loopback client)
npm test         # vitest
npm run check    # svelte-check + tsc
npm run build    # vite → dist/; functions/ are the Pages Functions deployed beside it
```

It runs on the same port as the main frontend's dev server; run one at a time, or pass `--port`.

## Rules

- **Every NSID goes through `src/lib/nsid.ts`.** The app's own records are `app.skyreader.canvas.board`
  in `app.skyreader.space.canvases` (private) and `app.skyreader.space.sharedCanvas` (shared). Their
  lexicons are in the monorepo's root `lexicons/`, published by `lexicons.yml`; a change to the
  record shape changes both.
- **Canvases are never public.** Nothing is written to the reader's public repo, and sign-in asks
  for no `repo:` scope for canvases. Only sharing a Semble connection, editing one of
  yours that was added from Semble (`sembleBy`; other people's are read-only), changing one of your Semble collections (its
  `network.cosmik.collectionLink`s, and a `network.cosmik.card` of a page you had none of), and making
  a highlight public (a copy of its `at.margin.note` under the same rkey, generator "Skyreader
  Canvas", which Skyreader's `planMarginHighlightLinks` keys on), write public records. A collection
  on a canvas is a card that lists it; it changes only by an explicit action, never by where cards sit.
- **Nodes hold addresses, never copies** of what they point at, so a canvas never leaks a private
  save.
- **Scopes** (`src/lib/atproto/scopes.ts`): sign-in asks for your canvases and reading Skyreader's
  spaces; Semble, sharing, writing highlights and making them public each come on first use. `ALL_SCOPES` is the client metadata's ceiling, so a
  new scope goes there too.
- The record model (`src/lib/canvas/model.ts`, `record.ts`) is pure and tested: change it with tests.
- **Reading code shared with Skyreader's frontend** lives in the monorepo's `shared/reader/` (quote
  selectors, the reading fonts, page turning, growing a selection), imported by relative path. A highlight made here is an
  `at.margin.note` shaped like the backend's `highlightToNoteRecord`
  (`backend/src/services/spaces/highlight-records.ts`); a change to one is a change to both.
- **The service worker (`sw/sw.js`) caches only the app's own files**, never anything read from a PDS,
  and pages stay network-first. `vite.config.ts` fills in its build id and file list. The icons are
  drawn from `public/icons/icon-512.svg` by `scripts/icons.mjs`.
- No Prettier here yet (it's in the root `.prettierignore`): it came over from its own repo
  unformatted, and formatting it is a separate change.

## Deploys

`.github/workflows/canvas-deploy.yml`: staging on push to main, production on release.
`scripts/ensure-pages.sh` creates the Pages projects (`skyreader-canvas`, `skyreader-canvas-staging`)
and attaches their domains on first run.
