---
paths:
  - 'migrations/**'
  - 'src/services/{library-sync,library-actions,highlight-store,saved-trash,sites,save-watches,semble-connections,paper-citations,follow-links-store}.ts'
  - 'src/routes/{labels,library,saved,shelf,saved-trash,sites}.ts'
  - 'test/helpers/**'
  - 'src/services/follow-links-shares.ts'
  - 'src/services/backing/sync.ts'
  - 'src/services/spaces/highlights-sync.ts'
---

# What the D1 tables hold

**D1 Database** (all storage is in D1, no KV):

Key tables:

- `users` - User profiles (did, handle, tier, timestamps)
- `sessions` - Server-side sessions (tokens, DPoP key, expiry)
- `subscriptions_cache` - Cached feed subscriptions from PDS
- `shares` - Aggregated share data from Jetstream
- `feeds` - One row per crawled feed (title/site/image + `last_ingest_at`), plus the crawler's
  health verdict: `error_count`/`last_error`/`next_retry_at`/`last_fetch_at` (unix seconds), which
  the timeline serves to readers as `feedHealth`, and `crawl_stale` for a feed the crawler isn't
  reaching at all (operator-only; the admin alarms on it). `last_ingest_at` is publishing cadence,
  NOT health — it only moves when a fetch yields a new item
- `feed_items` - The feed archive the timeline serves: every item the crawler has ever pushed,
  keyed `(feed_url, guid)` with a monotonic `seq`. Never pruned in ordinary operation — see
  `docs/plans/D1_FEED_TIMELINE.md`
- `documents_v2` - One row per `site.standard.document` record: the raw record (`record_json`)
  plus the scalars the serve path queries on. Written by the poller and by backfill, capped at 100
  rows per author
- `collections_v2` - `app.standard-reader.collection` sidecars (curated magazine editions), paired
  to their document by rkey, with the resolved item previews persisted after the first read
- `publications_cache_v2` - Publication base URL / icon / name / theme / fonts, 24h TTL and a 5m
  negative TTL. Replaces 0031's `publications_cache`, whose `base_url` is NOT NULL and so can't
  hold a negative entry
- `saved_extract_backoff` - Background extraction backoff for imported saves, by user and normalized
  URL: failures so far and when to try again (1h, 6h, 1d, 3d, then never). Only failures the page
  caused count; the proxy being busy doesn't. Delete a row to have the save retried
  (`services/backing/sync.ts` extractMissingBackedContent).
- `document_authors` - Per-author ingest bookkeeping: last successful list (drives the reconcile
  queue), whether the last list saw the author's whole repo, and the last backfill error with its
  timestamp — a failed list holds that author out of the reconcile queue for a doubling backoff, so
  an author nobody can list (deleted account, dead PDS) can't monopolise the only self-heal there is
- `documents` / `publications_cache` - orphaned from the pre-proxy era; still not read or written.
  They stay until the proxy document path is decommissioned
- `item_labels_cache` - Unified labels (read/starred/archived/tags)
- `highlights` - One row a highlight, with a time per field and its own deletion
  (`services/highlight-store.ts`, `POST /api/highlights`), so devices offline at once merge. The
  `highlights` label row is the list these rows make, rewritten in the same transaction; read that.
  Code that writes the list directly (imports, the highlights space) is folded into the rows the next
  time the item changes, which is also how an item's rows are first made: a missing row means nothing
- `saved_articles` - Saved/bookmarked articles
- `shelf_shared` - Other people's collections on a reader's Shelf: whether they `added` it, which is
  private, and its pin and place among their own (`/api/shelf/shared`). Not whether they're shown
  reading it, which is the public `readAlong` record on their PDS, and puts it on the Shelf too
- `site_layouts` - How each followed site stands on the phone app's Feeds page: its room (0-3) and the
  rules that keep posts off it, by the subscription's rkey. The app applies the rules; the web app
  ignores them, and a post hidden by hand (label `hidden`) too. Never written to the PDS
- `library_changes` - What changed in each reader's library, one row per save, label key or
  collection, moved to the end on each change. **Kept by triggers** (migration 0144, the only ones
  here; the label ones are in 0152), so writers do nothing; read by `GET /api/library/sync`. A migration that rebuilds
  `saved_articles`, `item_labels_cache`, `backed_collection_members` or a `shelf_collection*` table drops its triggers and must
  make them again, and `meta.changes` on them counts the triggers' rows too. A label or column that a synced save starts to show goes in the triggers and in
  `services/library-sync.ts`
- `library_actions` - Ids of the actions apps have sent that are done, so one sent again does
  nothing; kept 90 days
- `saved_rekeys` - Old rkeys of saves given a new one, and what each goes by now. Kept by a trigger
  (migration 0145), for actions an app queued under the old one
- `saved_trash` - Saves the reader deleted (`trashSaves`, from every delete route), or another app
  removed from their private space (the space pull's settle phase): each row whole as JSON with its
  collection places, kept 30 days for the reader to put back (`GET /api/saved/trash`, `POST
/api/saved/trash/restore`) or delete for good (`POST /api/saved/trash/delete`). The hourly cron
  deletes what's older, with its files and snapshots (`services/saved-trash.ts`). Saves backed by
  Semble or Margin skip it: their delete is for good
- `saved_snapshots` - One row per capture of a save's body (hash, URL, time, method); the body is
  in R2 (`SAVED_FILES`). Deleted with the save. See `docs/plans/ARCHIVE_RECORDS.md` § Snapshots
- `saved_snapshot_images` - One row per picture a snapshot kept (address, type, hash, store); the
  bytes are in the save's `SavedFileStore`, shared by captures that show the same picture. The
  reader falls back to them at `GET /api/saved/<rkey>/snapshot-image?url=` when the site's fails
- `shelf_collections` / `shelf_collection_items` - Shelf collections and their members (by saved
  rkey); private, never on the PDS. See `docs/plans/SHELF_PLAN.md`
- `social_read_positions_cache` - Legacy social read tracking (superseded; document
  reads now live in `item_labels_cache` as `item_type='document'`/`label='read'`)
- `semble_connections` / `semble_connection_seen` - Semble connections (`network.cosmik.connection`)
  the poller kept because an end is someone's save, and when each reader last looked. See
  `docs/plans/SEMBLE_CONNECTIONS.md`
- `save_watches` / `watch_targets` / `watch_events` - Watch for updates: which saves a reader
  watches, one check state per watched URL (mention counts, OpenAlex citations), and what the checks
  found. See `docs/plans/SAVE_WATCHES.md`
- `paper_citations` - A paper's citing works from OpenAlex, per lowercased DOI, for the
  discussion's Cited by tab (a week's cache, a day for a miss). See `docs/plans/SAVE_WATCHES.md`
- `user_settings` - User preferences
- `rate_limits` - Per-user rate limiting
- `sync_state` - Jetstream cursor, the archive generation token, the crawler heartbeat,
  `timeline_enabled` (the rollout gate: only an explicit `'0'` holds clients on the batch path),
  and the document switches: `documents_v2_enabled` (reads from D1; only an explicit `'1'`),
  `documents_ingest_enabled` (the poller's document stream; only an explicit `'0'` stops it) and
  the `documents_apply_cap` override
- `system_status` - Cron-written health board (cron liveness, poller lag, proxy stats)
- `metrics_snapshots` - Hourly trend points behind the admin's sparklines (90-day retention)
- `client_vitals` - Field vitals as daily histogram buckets (counts only, no reports; 90 days)
- `saved_queries` - Saved-search channels mirrored from channel configs (query, sources, backfill)
- `channel_matches` - What each saved search matched, one row per story (90-day retention)
- `channel_match_sources` - Every source each matched story arrived from (feed, author, sharer)
- `follow_link_sync` - Follows links: per-reader refresh state and settings. The shares
  themselves are NOT in D1: each reader's `FollowLinksPoller` DO keeps them in its own SQLite
  (`services/follow-links-shares.ts`), walks the timeline into it and serves them. The minute cron
  refreshes readers who opened them this week (or whose saved search covers them) every 30 min;
  `sessions.client_id` is what lets a token refresh run with no request. `follow_link_shares` is
  the old D1 table: unwritten, copied from once per reader, emptied by the hourly purge, to be
  dropped. See `docs/plans/FOLLOWS_LINKS_PLAN.md`, "Storage" and "Background refresh"
