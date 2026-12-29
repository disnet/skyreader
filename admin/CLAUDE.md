# Skyreader Admin

The operator's dashboard: SvelteKit on Cloudflare Pages, reading the backend's D1 database.

```bash
npm run dev      # http://127.0.0.1:5174
npm run check    # svelte-check and prettier
npm test         # vitest
```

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
