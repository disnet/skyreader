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

The docs are user-facing copy. Everything in the root CLAUDE.md "Copy and voice" section applies,
plus:

- **Voice:** calm, terse, reading-first. Short clauses. Let the user act; never oversell. No
  exclamation points, no marketing superlatives.
- **No em-dashes** in copy. Restructure the sentence instead.
- **What's private and what's public** (never get this wrong): the root CLAUDE.md, "Copy and voice", has
  the words to use and what's true. Define the private space and the PDS in plain words the first time a
  page uses them. The full account, with its limits, is
  `src/content/docs/your-data.md`; other pages link to it rather than repeat it.
- **Docs ride feature PRs.** A behavior change and its doc change belong in the same PR. When a
  feature described here changes, update the page in the same commit.
- Pages the app links to (via the frontend's help-link constants) must keep their URLs stable;
  prefer adding a redirect over breaking a slug.
