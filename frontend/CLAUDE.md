# Skyreader Frontend

The SvelteKit PWA (Svelte 5 runes, Dexie for offline). The backend holds the reader's library; the
app keeps a copy in IndexedDB and queues what's done offline.

Before finishing work, run `npm run check` (types and formatting) and the tests the change touches.

## Rules

- **State is a rune store** in `src/lib/stores/*.svelte.ts`, not a writable store.
- **Offline is a normal state.** Offline writes go through `services/sync-queue.ts`. A change to the
  Dexie schema (`services/db.ts`) bumps its version and migrates what's there.
- **Labels are tracked per key.** Change them through `addToState` / `removeFromState`, then
  `triggerReactivity()`; read them through `getLabel` / `hasLabel` (`label-sync.md`).
- **A sync cursor moves only after its rows are written**, and conflicts go by when the reader acted,
  not when it arrived.
- **Every change works with the new design on and off** until the old one goes, on phones too. Read
  `newDesign.on` for the look (in CSS, `html.new-design`) and `newDesign.active` for its wide layout
  (`desktop-design.md`).
- **An open article is `?read=` on the page it was opened from**, not a route. An effect on
  `$page.url` runs again when a reader opens or closes, so keep it idempotent (`reader.md`).
- **Whatever a reader host does per item type needs a `'saved'` branch**: a saved article comes back as a
  save when a URL opened it.
- **A document-level key handler in the reader asks `at.takes(e)`**, since two pages can be open.
- **Two things have a twin to change with them:** how PDF lines are joined (`utils/pdfTextModel.ts` and
  `pdf-extractor/src/extract.ts`), and what shows in Feeds by site (here and in the iPhone app).
- A service worker or precache change comes with `npm run test:pwa` coverage (repo root).
- Use `http://127.0.0.1:5173`, never `localhost`: OAuth requires it.

### Adding a Text Field

iOS Safari zooms the page into any focused `input`/`textarea`/`select`/`contenteditable` under 16px
and never zooms back out. The house pattern is a floor on touch screens:

```css
/* iOS Safari zooms the viewport when a focused input is smaller than 16px. */
@media (hover: none) and (pointer: coarse) {
  .my-input {
    font-size: 1rem;
  }
}
```

A size derived from a preference (e.g. `calc(var(--article-font-size) * 0.9)`) needs
`max(1em, 16px)` — it can clear 16px at the default and drop under it at a smaller reading size.
`e2e/ios-zoom.spec.ts` measures computed sizes on a phone-emulated page: add the field's page to
`PAGES`, or, for a field behind a tap, a test that opens it and calls `expectNoZoomingFields`.

### Dark styles

Write dark styles the plain way, `@media (prefers-color-scheme: dark) { … }`, in app.css or a
component. The Settings theme (System / Light / Dark, `preferences.colorScheme`) pins a scheme with
`<html data-theme>`, and `postcss.color-scheme.js` compiles every such block into an OS-dark copy
guarded by `:not([data-theme='light'])` plus a pinned-dark copy, at unchanged specificity and source
order. Two things it can't reach: CSS built at runtime (emit both halves by hand, as
`utils/marginaliaInk.ts` does) and JS that asks `matchMedia('(prefers-color-scheme: dark)')` — read
the `data-theme` attribute first. app.html applies the stored choice before first paint.

## Where the detail is

Each of these loads by itself when a matching file is opened with a file tool. If you got to the code
another way (search, a shell edit), read the one for your area first. They're in `.claude/rules/`:

| File                  | Covers                                                                  |
| --------------------- | ----------------------------------------------------------------------- |
| `feed-refresh.md`     | The timeline sync, catching up, feed health, loading indicators         |
| `label-sync.md`       | Read state, tags, reading positions: cursors, conflicts, reactivity     |
| `desktop-design.md`   | The bar, the ground, Home as the Desk, spines, two pages, a list beside |
| `reader.md`           | Contents, folding, the phone's page and ground, `?read=`, the Desk      |
| `highlights.md`       | How highlights are stored, sent and re-bounded                          |
| `pdfs-and-books.md`   | PDFs as text and as printed, EPUBs                                      |
| `library.md`          | Queue, Shelf, collections, where saves live                             |
| `channels.md`         | Channels, saves in channels, ordering, saved searches                   |
| `feeds-by-site.md`    | Feeds as sites, shared with the iPhone app                              |
| `home-first-paint.md` | Home's snapshot and its pictures                                        |
| `search.md`           | The search overlay                                                      |
| `signed-out.md`       | The landing page, the route guard, libraries left from guest mode       |

`src/routes/dev/` holds harness pages for trying a component alone.

## Common tasks

### Adding a New Lexicon Field

1. Update schema in the repo-root `lexicons/app/skyreader/...` (merging republishes it; see `docs/OAUTH_SCOPES.md`)
2. Update TypeScript types in `src/lib/types/index.ts`
3. Update Dexie schema version in `src/lib/services/db.ts`
4. Update relevant store and components

### Adding a New Route

Add it in `src/routes/`, then to the ways around the app: the account menu (`PlacesEnd.svelte`; the
places themselves are `PLACES` in `utils/newDesign.ts`), what Search lists before typing
(`search/LookAround.svelte`) if it's a view to discover, and the old `Sidebar.svelte`.

## Environment

`VITE_API_URL` in `.env` names the backend (`http://127.0.0.1:8787` locally). `npm run build` writes
`build/`, which Cloudflare Pages serves.
