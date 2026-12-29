---
paths:
  - 'e2e/**'
  - 'e2e-pwa/**'
  - 'e2e-docs/**'
  - 'playwright*.config.ts'
  - '.github/workflows/{e2e,pwa}.yml'
---

# Browser tests

## E2E Tests (root)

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

## PWA / Service Worker Tests (root)

```bash
npm run test:pwa             # Service worker + offline E2E (chromium + webkit)
```

These are **separate** from the main E2E suite (`playwright.pwa.config.ts`, specs in `e2e-pwa/`) because the service worker only exists in a **production build** — the main suite runs dev servers where the SW is disabled. This config builds the frontend and serves it via `vite preview` on port 4173 (no backend needed; PWA boot/offline behavior doesn't depend on the API).

- **Prereq:** `npx playwright install chromium webkit` (webkit = closest iOS Safari engine proxy).
- **What's covered:** `build-output.spec.ts` (the built SW precaches the shell as `/` not `index.html`, every precache URL exists, custom handlers present — fast disk-only checks), `service-worker.spec.ts` (registers → full precache → activated → controls; no-skew invariant), `offline.spec.ts` (offline reload + deep-link still render the shell; recovery overlay stays hidden).
- **webkit caveat:** Playwright webkit throws an internal error when navigating with `setOffline(true)`, so the offline-navigation tests are chromium-only (guarded with `test.skip`). webkit still verifies SW lifecycle + healthy load. True installed iOS Safari PWA behavior still needs manual device testing.
