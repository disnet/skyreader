---
paths:
  - 'src/lib/services/feedFetcher.ts'
  - 'src/lib/services/timelineSync.ts'
  - 'src/lib/services/backgroundRefresh.ts'
  - 'src/lib/stores/app.svelte.ts'
  - 'src/lib/stores/feedStatus.svelte.ts'
  - 'src/lib/stores/feedArchive.svelte.ts'
  - 'src/lib/stores/unreadCounts.svelte.ts'
  - 'src/lib/components/RefreshProgressBar.svelte'
  - 'src/lib/components/feed/RefreshButton.svelte'
  - 'src/lib/utils/delayedShow.svelte.ts'
  - 'src/lib/components/feed/FeedPage.svelte'
  - 'src/lib/components/Sidebar.svelte'
  - 'src/lib/components/sidebar/FeedItem.svelte'
  - 'src/lib/components/feed/SourcesPanel.svelte'
---

# Feed refresh

A refresh is **one** `GET /api/v2/timeline` request (plus drain pages while `hasMore`), served from
the backend's D1 archive with read state already stamped on each item. The client holds a single
global cursor in Dexie `metadata` (`timelineCursor` = `{cursor, generation}`), committed only after
a successful merge; a `generation` change cold-starts. A cold start is paged (`cold_offset`), and
commits the first page's cursor only once the last page has merged. An incremental drain is
oldest-first and capped at five pages a sync; one that hits the cap with more still above the cursor
turns into a **catch-up** in the same sync (`timelineRoundAction`): a cold start scoped to the feeds
with items above the cursor (`catch_up_from` / `catch_up_until`), so new items don't wait behind the
backlog (a big OPML import puts thousands of back-catalogue items there). Not past
500 feeds (the server's cold-start cap). New subscriptions are backfilled through `fetchSingleFeed` → `GET /api/v2/feeds/fetch`, since their items sit below the
global cursor — including ones that arrive from another device (`backfillMissingSubscriptions`,
once per feed, ≤ 10 per sync).

Per-feed error state (the sidebar badge and the Manage Sources popover) comes from the response's
`feedHealth`: the set of feeds the crawler currently considers broken. Reads are served from the
archive, so "this feed returned nothing" means nothing — a dead feed and a quiet feed look
identical, and only the server's health verdict distinguishes them. **Absence from that map is what
clears an error**, so `applyHealthSnapshot` runs after the per-feed `markReady` pass and overrides
it. The payload is sent on every cold start and whenever the echoed `health_rev` is stale, so a
steady-state poll pays nothing for it.

There is deliberately **no per-feed loading state** to go with it — `feedStatus.svelte.ts` has no
`'pending'`, and the sidebar renders a source's favicon or its error badge, nothing in between. A
refresh is one archive-wide request, so nothing per-feed ever arrives to settle a per-feed spinner;
seeding one at boot left it spinning for the life of the tab. Sync progress belongs to the
app-level indicators. `RefreshProgressBar` and the mobile bottom-bar rail key off
`appManager.isBusy`: the refresh, or saved articles' text still downloading in the background
after it (`savesStore.fillingText`). The header ↻ keys off `appManager.isRefreshing`, so a refresh
stays one click away while text downloads. Loading indicators wait before they show (`utils/delayedShow.svelte.ts`:
the feed skeleton 150ms, the progress bar 400ms), so a load that beats the delay shows nothing
rather than a flash; the skeleton covers a network refresh only when nothing local can be shown.

The legacy per-feed `/api/v2/feeds/batch` path (`fetchAllFeedsViaBatch`, with per-subscription
`feedCursors`) is still there as a fallback: it runs when the timeline 404s and whenever
the server reports `ingestActive: false` (this environment's crawler isn't pushing into D1). See
`docs/plans/D1_FEED_TIMELINE.md`.
