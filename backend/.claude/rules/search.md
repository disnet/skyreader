---
paths:
  - 'src/durable-objects/{search-index,percolator,follow-links-poller}.ts'
  - 'src/routes/{search,channel-items,channels}.ts'
  - 'src/services/{search-index,search-query,saved-search,link-bodies}.ts'
---

# Search and saved searches

Only `PUT /api/channels/order` moves a channel. Editing one never writes its position, so a device with a
stale copy can't undo a reorder.

**Full-text search** (Supporter, behind `sync_state.search_enabled`) is a per-reader DO, not D1:
D1 can't export a database holding an FTS5 table, and per-user indexes outgrow its 10 GB. The
index _pulls_ — cursors over `item_labels_cache` (`read`, `highlights`) and `saved_articles`, each
changed key rebuilt from scratch by `buildIndexDocs` (`src/services/search-index.ts`) — so a write
only nudges it (after the response, from the one hook at the end of `serveRequest`), a search
catches up first, and the first sync from zero is the backfill. Saves are hard-deleted, so a saved
DELETE triggers a diff of the index's saved set. See `docs/plans/FULL_TEXT_SEARCH.md`.

**Saved searches** (Supporter, behind `sync_state.saved_search_enabled`) do NOT use that index: it
only holds what a reader already touched, and alerts are for what they haven't.

- **Channel writes.** A channel config carrying `query` is mirrored into `saved_queries` on every
  channel write (`syncSavedQueries`, which reads the rows back from D1).
- **Matching.** The `Percolator` DO pulls new `feed_items` (by `seq`), `documents_v2` rows (by
  `indexed_at`), follows-link shares (by `first_seen_at`, from each covered reader's
  `FollowLinksPoller`, one cursor per reader) and, for a query whose channel takes in
  the reader's saves (`saved_queries.include_saves`, from `librarySources`), `saved_articles` (by
  `id`). A save is matched on its kept body, looked back over whole (not 30 days), read once
  archived, served only while it exists, and spared by retention. It loads full bodies (R2 included)
  only for items some entitled query covers, and indexes the batch into a scratch FTS5 table with
  the search tokenizer. It writes hits to `channel_matches`, one per normalized URL per channel,
  and every source a story arrived from to `channel_match_sources`.
- **Follows links.** The article behind a covered link is read once per URL through the proxy's
  `/extract` (`services/link-bodies.ts`, web pages only) and kept in R2 for 7 days, within a
  per-reader daily budget. A link matches on its words and card at once, and again on the article
  when it lands.
- **Edits.** Inserts are guarded on the query's `updated_at`, so an edit mid-pass can't get stale
  hits written back.
- **Scheduling.** The minute cron nudges the DO, and new or edited queries backfill 30 days. See
  `docs/plans/SAVED_SEARCH_CHANNELS.md`.
