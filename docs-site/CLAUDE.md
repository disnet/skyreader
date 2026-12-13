# docs-site

User-facing documentation for Skyreader, served at `docs.skyreader.app` (staging:
`staging-docs.skyreader.app`). Astro + Starlight, fully static, deployed to Cloudflare Pages via
`.github/workflows/docs-deploy.yml` (staging on push to main, production on release — same pattern
as linkblog-site).

## Commands

```bash
npm run dev       # Dev server on port 5176 (5175 belongs to linkblog-site)
npm run build     # Static build → dist/ (writes public/version.json for the smoke check)
npm run check     # astro check + prettier
npm run preview   # Preview the built site
```

## Structure

- `src/content/docs/` — the pages, plain Markdown with Starlight frontmatter (`title`,
  `description`). The sidebar is defined in `astro.config.mjs`; adding a page means adding both.
- `src/content/docs/welcome.md` — also the app's welcome tour: the frontend bundles it at build
  time and renders it with `marked` (`frontend/src/lib/content/welcome.ts`), so keep it plain
  Markdown (no asides or components) and keep its Feedback link at
  `https://skyreader.app/feedback` (`frontend/src/lib/content/welcome.test.ts` checks).
  `e2e/onboarding.spec.ts` taps two of its sample links by name. Rewording a sentence orphans
  readers' highlights on it in the app, so reword the tour knowingly.
- `src/styles/skyreader.css` — maps Starlight's theme tokens onto the root DESIGN.md palette. Any
  color change starts from DESIGN.md, not from here.
- `public/favicon.svg` — copy of `frontend/static/icons/icon-512.svg`.

## Screenshots

Screenshots on guide pages live in `src/assets/screenshots/` and are **generated, not
hand-captured**. From the repo root:

```bash
npm run shots:docs   # regenerates every screenshot (Playwright, e2e stack)
```

The specs live in `e2e-docs/` (config: `playwright.docs-shots.config.ts`) and reuse the e2e
fixtures — same prerequisites as `npm run test:e2e` (`backend/.dev.vars` with `E2E_TEST_MODE=true`,
or already-running dev servers). Rerun after a design change and commit the regenerated PNGs with
it. A new screenshot means a new test in `e2e-docs/docs-screenshots.spec.ts` that writes into
`src/assets/screenshots/`, plus the markdown embed.

## Writing rules (these are load-bearing)

The docs are user-facing copy. Everything in the root CLAUDE.md "Copy & Voice" section applies,
plus:

- **Voice:** calm, terse, reading-first. Short clauses. Let the user act; never oversell. No
  exclamation points, no marketing superlatives.
- **"Your private space", not "private backup"**: the spaces are private data kept in a place the
  reader controls, a part of their Atmosphere account. Define it once per page in plain words.
- **No em-dashes** in copy. Restructure the sentence instead.
- **Atmosphere framing:** the AT Protocol ecosystem is "the Atmosphere". Publishing the feed list
  to the PDS is a **public feed list** (the switch: "Make my feed list public"; formerly "Atmospheric
  sync"). Lead with what's public and what's portable, not protocol jargon. `PDS` is fine as a concrete noun
  once the framing is established.
- **Data accuracy (never get this wrong):**
  - By default everything is stored privately on Skyreader's servers.
  - A public feed list covers **subscriptions only**, and makes them backed up, portable, and
    **publicly visible**. Always surface the public-visibility tradeoff.
    With it off, where the PDS has Spaces, the feed list is kept in the reader's **private space**
    instead (two ways, like the saves one). Call it private, never public.
  - **Saves are never published to the PDS.** They are private unless the user backs them with
    Semble or Margin, which makes the whole Library (their saves) a public collection. Where the
    reader's PDS has Spaces, Skyreader also keeps them in the reader's **private space** (each
    save's link, title, author, description, picture and when it was saved, in a space only they
    and apps they allow can read; other apps' changes there come back into Skyreader).
    Call it private; never call it public or say saves are on the PDS for anyone to see.
    Their **article text** goes there too, as `app.skyreader.archive.snapshot` records with the
    HTML as a blob: each save's first and latest capture, up to 100 MB a reader, newest saves first.
    Pictures stay on Skyreader. **PDFs and EPUBs** (uploaded or saved by link) go there only when
    the reader adds them in Settings (`app.skyreader.archive.file`, the file as a blob, up to 250 MB
    a reader); **Remove them** deletes them from the space. Skyreader keeps its own copy either way.
  - **Highlights and notes** are kept in the private space too (a separate space, two
    ways, only highlights on a page with a web address). Private like the saves one; publishing a
    highlight to Margin is still the only way one becomes public.
- **Docs ride feature PRs.** A behavior change and its doc change belong in the same PR. When a
  feature described here changes, update the page in the same commit.
- Pages the app links to (via the frontend's help-link constants) must keep their URLs stable;
  prefer adding a redirect over breaking a slug.
