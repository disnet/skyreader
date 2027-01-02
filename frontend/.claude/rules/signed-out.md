---
paths:
  - 'src/lib/stores/auth.svelte.ts'
  - 'src/lib/stores/app.svelte.ts'
  - 'src/lib/services/telemetry.ts'
  - 'src/routes/+layout.svelte'
  - 'src/routes/+page.svelte'
  - 'src/routes/auth/**'
  - 'src/lib/components/feed/WelcomePage.svelte'
  - 'src/lib/components/landing/**'
---

# Signed out

The app requires an account. Signed out, `/` is the landing page (`WelcomePage`, whose **Start
Reading** goes to `/auth/login`), and the route guard in `+layout.svelte` sends any app route to
`/auth/login?returnUrl=…` so the reader lands back where they were headed. Public pages (`/`,
`/auth/*`, `/pricing`, `/supporter`, `/feedback`, `/terms`, `/privacy`, the `/save` and `/subscribe`
share targets) render in the marketing chrome; `AppShell` loads only once `auth.isAuthenticated`.

**The sign-in page asks for no handle.** Its two buttons go to Bluesky's own pages: **Create an
account** opens the sign-up form (the backend sends `prompt=create`), **I have a Bluesky account**
sends `mode=signin`, which leaves it out. The handle box and the other providers are a step behind.

**The retired guest mode leaves one carry-over.** A browser that was reading as a guest still has
its library in Dexie and the `skyreader-guest` marker in localStorage (`auth.hasGuestData`). Its
first sign-in carries that library in: `appManager.migrateGuestSubscriptions()` bulk-creates the
local subscriptions (the curated starter rows only when the account has none) before
`syncSubscriptions()`, then `auth.finishGuestMigration()` clears the marker; queued saves, reads and
highlights drain through the ordinary sync run, and the highlight writes queued as a guest carry
`mode: 'merge'` so the backend unions them into the account's set (`MERGE_HIGHLIGHTS_CONFLICT` in
`backend/src/routes/labels.ts`). While the marker is set and nobody is signed in, a 401 doesn't
clear local data, so the library survives until that sign-in. The sign-in page says the library
is there and offers **Not yours? Discard them** (`auth.discardGuestLibrary()`: `clearAllData` with
the queue, then the marker), so on a shared browser the next person to sign in can refuse it. This
can all go once no such browsers are left to matter.

Client errors flow through `/api/telemetry/error`; no Sentry SDK ships in the frontend bundle.
See [`docs/RUNBOOK.md`](../../../docs/RUNBOOK.md) for sampling and recovery details.
