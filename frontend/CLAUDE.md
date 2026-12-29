# Skyreader Frontend Development Guide

**Important:** Always run `npm run check` before finishing work to verify types and formatting.

## Project Overview

Skyreader frontend is a SvelteKit PWA that provides an RSS reading experience with AT Protocol integration. User data is stored in their Personal Data Server (PDS), giving them full ownership and portability.

## Key Concepts

### AT Protocol Basics

- **DID**: Decentralized Identifier (e.g., `did:plc:abc123`) - permanent user ID
- **Handle**: Human-readable username (e.g., `user.bsky.social`)
- **PDS**: Personal Data Server - where user data is stored
- **Lexicon**: Schema definition language for record types (like JSON Schema)
- **NSID**: Namespaced identifier for schemas (e.g., `app.skyreader.feed.subscription`)

### OAuth Notes

- Use `127.0.0.1` not `localhost` for local dev (RFC 8252 requirement)
- OAuth flow is handled by the backend; frontend just receives session ID

## Architecture

### Stores (Svelte 5 Runes)

All stores use Svelte 5 runes (`.svelte.ts` files):

| Store                     | Purpose                                             |
| ------------------------- | --------------------------------------------------- |
| `auth.svelte.ts`          | User session state                                  |
| `subscriptions.svelte.ts` | Feed subscriptions CRUD                             |
| `itemLabels.svelte.ts`    | Read/tag/archive/highlight labels + the delta sync  |
| `unreadCounts.svelte.ts`  | Unread counts (server's when online, local offline) |
| `feedArchive.svelte.ts`   | Transient "Show older" items below the local window |
| `social.svelte.ts`        | Social feed from followed users                     |
| `sync.svelte.ts`          | Online status, pending queue count, last sync       |
| `preferences.svelte.ts`   | User preferences                                    |
| `shelf.svelte.ts`         | Shelf membership (`kept` label) + collections       |
| `desk.svelte.ts`          | The Desk: pieces open this sitting (localStorage)   |

### Services

| Service           | Purpose                                            |
| ----------------- | -------------------------------------------------- |
| `api.ts`          | HTTP client for backend API                        |
| `db.ts`           | Dexie (IndexedDB) schema for offline storage       |
| `feedFetcher.ts`  | Feed refresh (timeline sync + legacy batch path)   |
| `timelineSync.ts` | Pure helpers for the timeline sync (unit-tested)   |
| `sync-queue.ts`   | Queue operations when offline, process when online |
| `readDelta.ts`    | Pure delta/merge decisions (unit-tested)           |
| `telemetry.ts`    | Sampled client error reports to the backend        |
| `vitals.ts`       | Sampled field vitals (INP/CLS/blocking) per route  |

### Feed refresh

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
`feedCursors`) is kept for one release as a fallback: it runs when the timeline 404s and whenever
the server reports `ingestActive: false` (this environment's crawler isn't pushing into D1). See
`docs/plans/D1_FEED_TIMELINE.md`.

### Feeds by site

An option beside List and Expand on `/feeds`, a folder, and one source (`preferences.feedsBySite`,
device-local; `sitesScope` in `FeedPage.svelte` says where it's offered). The page is made of
sites, each with its latest few posts and as much room as the reader gives it. It's the iPhone
app's Feeds tab (`mobile/ios/Skyreader/Feeds/`, rules in SkyreaderKit's `Feeds.swift`): change
what shows in one and change the other.

- `utils/sites.ts`: pure. What hides a post, how sites are grouped, a post's age.
- `stores/sites.svelte.ts`: `GET /api/sites`, kept in Dexie's `metadata` under `sites:<did>`. What
  the reader does is laid over an answer that set out before the server had it. Its functions read
  and write the same state, so call them from an effect inside `untrack`.
- `components/sites/`: `SitesView` hosts the page, its reader and every action.

Room and rules are the account's (`PATCH /api/sites/:rkey`); hiding one post is a `hidden` label.
**Only this page honors them**: List, Expand and channels show everything. A post opens from the
stores when they have it, else as a stub whose text the reader fetches (`sitesStore.itemFor`).

### The new desktop design

On for everyone. A switch in Settings › Reading goes back to the old design for
now (`preferences.oldDesign` in storage, device-local; `preferences.newDesign` in code). E2E tests
get the new design too; one about the sidebar says `test.use({ oldDesign: true })`. In `stores/newDesign.svelte.ts`,
`newDesign.on` is the look, on phones too (in CSS, `html.new-design`), and `newDesign.active` is its wide
layout: the bar across the top, spines, reading beside notes. In the phone layout `active` is false: the places are a
pill at the foot (`MobileBottomBar`), the rest is `PlacesEnd` at the top right, which page names stop
short of (`--places-end-width`), the window scrolls, and Feeds' name opens its sources and channels
(`MobileFeedSwitcher` with `onlyFeeds`). What follows is the wide layout. `AppShell` draws `PlacesBar`
across the top, and `Sidebar` lists nothing. It stays mounted, since it hosts the add, channel and
edit dialogs. Feeds and its channels open with `FeedTabs` instead of a name: the sources
(`SourcesPanel`) as the first tab, then a tab for each channel.
`placeFor(url)` says which place a page belongs to.

The bar floats: `#app-scroll` starts at the window's top edge, padded by `--places-bar-height`, and
the page scrolls under it. Sticky parts stop below the bar by that padding, `scrollIntoView` by the
matching `scroll-padding-top`, and `appViewportRect()` leaves the covered part out. A page opens
with `PageTitle`: its name, and across from it what changes how it's shown
(`ViewSwitch`). On the ground it stands in the page; above a sheet, `use:shellToolbar` puts it in the
old toolbar's slot, which is moved to the top of the scroller and is empty otherwise. There's no
switcher (`NavigationDropdown`, `g`): that's the old design's.

Home, sites in Feeds, the Queue, the Shelf and Highlights have no sheet. A page holding `.lies-on-ground` lies on the ground itself:
`app.css` re-points the surface tokens inside it, so its own surfaces need a background. Never put
it around a `SavedReader`, whose page has `.page-on-ground` while it lies there. Lists of posts and settings are on a sheet (`.shell-page`) that scrolls with them.

Home is under the Desk (`HomeDesk`: as many pieces as fit lie open and the rest are closed to spines, `utils/homeDesk.ts`, with the empty place last), whose pages `deskPageText` cuts from each piece's text at its
saved place. That place is an index into `utils/readerParagraphs.ts`, so count with that. Sites and
highlights pack into columns but stay in reading order in the DOM (`actions/pack-cards.ts`), which
`j` / `k` follow. The Queue's cards are `SavedCard` with `tile`, and
Home's lanes follow it in CSS (`HomeLaneCard`). `HomeLookBack` is a few highlights
(`highlightReviewStore.passages`) and what's back again. What's half read has no lane here: the Desk is
only what was opened. The Shelf opens on its
collections as piles (`ShelfPiles`: dragged, or moved from their menus), and one opens into its own
page at `?collection=<id>`, or `everything` / `loose` (`shelf/pile.ts`), which only this design
knows. With no collections it's just the saves. New connections, watched updates and what's half
read are on Home only.

The reader lies on the ground too (`grounded` in `SavedReader`), unless it's in pages, an original
PDF, a book or an edition, which cover the window as before. `.reader-overlay` is still the scroller,
the window wide and see-through: the page is `.reader-sheet`, fixed behind the text, so notes scroll
with it on the ground beside. `utils/readerPage.ts` lays out page, notes and spines
(`ReaderSpines`, thinner when there are many, then a `DeskTile` each for the pieces there's still no room for and the Desk's empty place, `shareSlots`); the places bar stays over it (z-index 65 over 62). Going on from a page, or leaving the
reader with it open, puts it on the Desk (`putDown`), as does its Back, while its × and Escape close it, which takes
it off (`closePage`). A page grows from the card it was opened from and goes back to it
(`utils/pageGrow.ts`): a card names its piece with `data-lies={item.key}`. Only copies move, never
the page, so measuring its text is safe while it does.

Going from piece to piece, each keeps its place in a row while the reader is up (`utils/pieceRow.ts`):
the page left closes to its spine as the next opens out of its own (`utils/rowMotion.ts`).
A piece newly opened goes first, a link's page after the one it's in (`keepRow`). Nothing else
reorders the row but putting a piece on or off, or dragging one along: `ReaderPages` has the drag, of a
spine or of a page by its top row, and moves the row as it passes the others (`slotFor`). Two open pages stand at their own places with
spines between them, and the Desk is kept in the same order (`deskStore.setRow`), so it's the same
when the reader opens again.
`ReaderPages` measures the row before a change is drawn and moves it once, after the Desk has
settled. The page and spines are laid out where they end up straight away and only drawn moving.

While reading, the bar's Feeds, Queue, Shelf and Highlights open beside the page rather than leaving
it (`besideStore`, `components/beside/BesideList.svelte`), where `listFits` says there's room. The
list reads the stores itself, not the page underneath, except over Feeds' List: `FeedListView` sets
`listUnder`, and `feedViewStore`'s rows come along. Choosing a row is a Desk switch
(`switchKeyInReader`), so Back still closes the reader.

Two pages can be open side by side: a link's beside its source where `pairFits`, and the last two
opened where `keepsTwo`. Every host wraps its `SavedReader` in `feed/ReaderPages.svelte`, which draws
the top level of `useReaderStack` or the top two, and holds what there's one of (the ground, the list,
the spines, the body lock, the current page). A reader learns its place and whether the keys are its
own through `useOpenPage()` (`feed/openPage.ts`); a new document-level key handler in it has to ask
`at.takes(e)`. In the new design each level has a reader of its own (`ReaderLevel.id`), so host
callbacks take the item and close with `reader.closeItem(item)`, never "the open one". Side by side,
notes use the `gloss` layout.

`SavedReader`'s bar is a short row in the new design (`short`, which is `newDesign.active`): back, close, the
list of contents and highlights, full screen, `mainAction`, and ⋯ (`menuItems`, drawn by `ShareMenu`
with submenus). A new action goes in ⋯, or at the end of the piece (`ReaderEnd`), not in the row.
Full screen belongs to `ReaderPages` (`at.full`, `at.setFull`): `body.reader-full` hides the places
bar, and the page stands alone in the middle (`fullLayout`). It's never the browser's own full screen, and
what covers the window already (pages, a book) has none. The old design and phones keep theirs.

Every change has to work with the switch on and off until the old shell goes. See
[the plan](../docs/plans/NEW_DESKTOP_DESIGN.md).

### Home's first paint

A cold start paints Home's lanes as they were last time, not skeletons. `HomePage` writes what it
shows (titles, sources, image URLs; no reader items) to `localStorage['skyreader-home-snapshot:<did>']`
(`utils/homeSnapshot.ts`) once the live lanes settle, and on a cold start reads it synchronously
and paints it until every store behind it has hydrated (saves and labels from the cache; rooms,
collections and follows from their own loads), or 4s pass. A tile tapped meanwhile opens once its
live lane is there. Random picks for the next start are drawn when the snapshot is written, so the
live lane opens on the same tiles. Those tiles' pictures go into the `skyreader-card-images-v1`
Cache API cache (`services/cardImages.ts`: CORS where the host allows it, opaque otherwise (at most
24, refetched once a session), kept to exactly the snapshot's set), which the service worker answers image requests from; anything not in
it goes to the network. `clearAllData` drops both.

A lane's own order (`HomeLayout.sorts`, `utils/laneSort.ts`) is part of the device's layout, for
Recently saved and collections: Recently saved sorts only the newest it holds, a collection is
sorted whole before it's cut to a lane.

### Label sync (read state, tags, progress, highlights)

Two forward deltas, both in `itemLabels.svelte.ts`: `GET /api/reading/positions` for `read`, and
`GET /api/labels?labels=…` for tagged/archived/readProgress/highlights. Four rules keep them from
diverging across devices — each one is a bug that was actually shipped:

- **The cursor is compound `(updated_at, id)`**, base64 on the wire, and it is the last row
  _delivered_, never a clock reading. `updated_at` has one-second resolution, so a timestamp-only
  cursor with a strictly-greater predicate silently dropped every row written in its own second and
  never offered them again. A legacy numeric cursor is still accepted (read as `(seconds, 0)`).
- **The cursor moves only after the Dexie write succeeds.** It used to be committed in a separate
  `try`, so a failed IndexedDB write lost the batch _and_ skipped past it — permanently, since the
  delta is forward-only. Both deltas are paged; drain until `hasMore` is false.
- **Conflicts resolve by user time, not arrival time.** Every write carries `updatedAt` (unix ms —
  the sync queue's own enqueue time, or `Date.now()` for an optimistic call), and the server keeps
  the later one. Without it, a queue draining an hour late re-marked-unread something the user had
  since read elsewhere. `planReadDelta` applies the same comparison inbound; `readProgress` merges
  by `props.lastReadAt` (never `paragraphIndex` — re-reading legitimately moves backwards).
- **Timestamps are milliseconds everywhere in the label store.** Server rows arrive in seconds and
  are converted once, at the boundary (`localTimestamps`).

**Reactivity is per key, not per map.** `labelMap` / `labelsByItem` are plain Maps; per-item
reads (`hasLabel`, `getLabel`, so `isRead`, `getTagsForItem`, …) track that item's signal and the
whole-map scans (`readPositions`, `allTags`, …) track the label they scan for
(`utils/keyedSignals.svelte.ts`). A mutation must go through `addToState` / `removeFromState` and
then `triggerReactivity()`, which bumps only what changed — so marking one item read re-runs that
card, not every card on screen. A new query method must read through `getLabel`/`hasLabel` (or
track the label) or it won't update.

**A save's reading position is restored across its aliases.** `readProgress` is written under the
open reader's display key, which depends on the surface (a save's AT-URI, a link URL, an unsynced
save's guid or rkey), so the reader restores the newest position across the save's keys
(`utils/readProgressKeys.ts` → `getLatestReadProgress`), as Home's Continue reading already did. A
feed article or document keeps its own key: a paragraph index only means something in the body it
was counted in. Opening an item also pulls the deltas, and restores a place that lands late only if
the reader hasn't scrolled, stepped or turned a page yet (`readerMoved`, `pagedLandedPage`). A
queued position is written at once when the page is hidden or the reader closes, and the store
debounces per item, stamping `lastReadAt` when the position is handed over.

Freshness: `refreshFromBackend` pulls both, plus `itemLabelsStore.pullDelta()` on `online` (after
the queue drains), on `visibilitychange`, and on a 5-minute while-open timer — all gated to one
pull a minute — and on opening an item in the reader (gated to one per 10 seconds). There is deliberately **no push channel**: a no-change delta is one indexed query
returning zero rows, and the product is calm.

### Signed out

The app requires an account. Signed out, `/` is the landing page (`WelcomePage`, whose **Start
Reading** goes to `/auth/login`), and the route guard in `+layout.svelte` sends any app route to
`/auth/login?returnUrl=…` so the reader lands back where they were headed. Public pages (`/`,
`/auth/*`, `/pricing`, `/supporter`, `/feedback`, `/terms`, `/privacy`, the `/save` and `/subscribe`
share targets) render in the marketing chrome; `AppShell` loads only once `auth.isAuthenticated`.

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
See [`docs/RUNBOOK.md`](../docs/RUNBOOK.md) for sampling and recovery details.

### Key Routes

| Route                | Purpose                                         |
| -------------------- | ----------------------------------------------- |
| `/`                  | Main feed (all articles from subscribed feeds)  |
| `/social`            | Shares from followed users                      |
| `/starred`           | Starred articles                                |
| `/feeds`             | Manage feed subscriptions                       |
| `/discover`          | Discover new feeds                              |
| `/saved`             | Library › Queue: Inbox / Archive of saves       |
| `/shelf`             | Library › Shelf: kept saves, books, PDFs; colls |
| `/highlights`        | Highlight library: search, filter, pin, tag     |
| `/highlights/review` | Review deck — a few highlights, one at a time   |
| `/search`            | Legacy link: opens the search overlay           |
| `/settings`          | Account and sync status                         |
| `/feedback`          | The userinput.app board, read and posted in-app |
| `/auth/login`        | Bluesky handle input                            |
| `/auth/callback`     | OAuth callback handler                          |

### Search

Search (Supporter, `utils/search.ts`'s `canUseSearch`: the plan flag _and_ `user.searchEnabled`,
the backend's operator switch) queries the reader's server-side index — see
`docs/plans/FULL_TEXT_SEARCH.md`. It is an **overlay, not a route**: `SearchOverlay` is mounted by
`AppShell` while `searchStore.isOpen`, which is `page.state.searchOpen` on a shallow history entry
(`searchStore.open()`), so Back closes it and the page underneath never unmounts. `/`, the sidebar,
`PlacesBar`, both view switchers and a phone's search button (`PlacesEnd`, or `MobileBottomBar` in the old design) open it;
the old `/search` route just lands on the default view and opens it with `?q=`/`?kind=`. Without
search `/` keeps its old meaning (Saved search on `/saved`, else the old design's switcher), the bottom bar keeps
the Saved-search button on Saved views, and `g` is the old design's switcher. While it's up,
`keyboardStore.suspend()` stands the page's shortcuts down. A hit opens in the overlay's own reader
stack (`useReaderStack({ searchOverlay: true })`, `?read=` as usual; page stacks ignore the param
while `searchOpen` is set) via `resolveSearchHit`: the local copy when this
device has it, else a `contentTruncated` stub article for a feed the reader still follows (the
reader then fetches the archive's stored body), else the external URL. Search needs a connection;
offline the overlay hands the query to Saved search. The signed-in user is cached in localStorage, so
`AppShell` refreshes `/api/auth/me` once per boot — otherwise a plan change or a newly switched-on
feature would only reach an open session via Settings.

### Channels and Library sources

Every channel lists under the sidebar's one **Channels** section (and the phone switcher's and the
dropdown's), whatever it reads from. A feed-mode channel can also take in the Library through
`FilteredView.librarySources` (`'saves'` every save, `'shelf'` just the Shelf), picked under "From
your Library" in `SourcePicker`; a new channel defaults to both (not a seeded one).
`feedView`'s `libraryItems` merges those saves into `combinedAll` as `{type: 'saved'}` rows dated
by `savedAt`, dropping a save of a page the river already shows (by guid or url); an archived save
counts as read, so the unread filter shows the Queue. In a saved search the server matches saves
instead (`'saves'` only; the Shelf alone isn't searched), served as `kind: 'save'` matches that
`matchToRow` turns into this device's save (none if it isn't here), read once archived. Plain
channels' unread counts don't include saves. A channel of saves alone (`utils/savesChannel.ts`'s
`isSavesChannel`: `'saves'`, no feeds, no query or rule) opens as the Library does, under `/saved`,
with Inbox / Archive and the save filters (`savedSourceFilter`, `savedDateFilter`,
`savedReadingLength`, `savedDomainFilter`) and orders, in the toolbar and in the editor's **Which
saves**; it counts its unarchived saves and gets a Home lane. That's what the old `mode: 'saved'`
channels became: `filteredViewsStore` folds one (`foldSavedChannel`) as it loads or syncs in. The
fold isn't pushed; the server keeps the old config until the next edit, so an older build keeps its
Saved channel and a stale copy can't outrank a newer edit.

Channels list in `position` order everywhere (`channelSync.ts`'s `sortByPosition`, ties by
`createdAt`). The sidebar reorders them, and the Library's collections, the same way: a mouse or pen
drag on a row, **Move up** / **Move down** in a long-press menu (the touch path, since a drag would
fight the drawer's scroll; a channel's ⋯ and right-click menus too, while a collection, being a
link, keeps the browser's), or Alt+↑ / Alt+↓ on a focused row. The drag is `hooks/useListDrag.svelte.ts`: the row lifts and follows the
pointer, the rows it passes slide aside by a transform, and it settles into the gap before the order
commits, so the list keeps its DOM order for the whole gesture (`utils/dragReorder.ts` has the
geometry). Collections' order is `PUT /api/shelf/collections` (`shelfStore.reorderCollections`,
optimistic and online like the rest of their writes).
`filteredViewsStore.reorder` renumbers, stamps the channels whose position changed newer (so other
devices pull the new positions), and sends every position to `PUT /api/channels/order`, which moves
rows without touching name or config. The channel upserts set a position only on create, so an edit
from a device with a stale order can't move a channel back. A push that fails leaves
`channelOrderUnsent` set in `metadata`, and the next channel sync sends the order again.

### Saved searches

A channel whose config carries a `query` is a saved search (`utils/searchChannels.ts`'s
`channelQuery`; feed-mode channels only). Its items are **not** the timeline filtered here: the
server matches new items from the channel's sources (the Percolator) and serves them from
`GET /api/channels/:uuid/items`, so a match can be an item this device never loaded. `feedView`
routes such a channel to `searchChannelsStore` — `scopedArticles`, `scopedDocuments` and
`displayedFollowLinks` return the matches (`matchToRow`), so the read, tag and sort filters, the
reader and mark-all-read work unchanged. Read state stays in `itemLabels` under each match's
`itemKey`; the server's unread count is corrected for reads made here since (`searchChannelUnread`).
Offered when `auth.user.savedSearchEnabled` and `limits.maxSavedSearches > 0`
(`canUseSavedSearches`). `FeedPage` opens the active channel in the store; `appManager` refreshes
every saved search's count after the channel sync. See `docs/plans/SAVED_SEARCH_CHANNELS.md`. Not
to be confused with `savedSearch.svelte.ts`, which searches the saved library.

### Highlights

Highlights live in the `highlights` label's opaque `props.highlights` array, merged per-highlight by
id across alias rows (`utils/highlightAliases.ts`). Several things ride that array beyond the quote
itself: `pinnedAt` and `tags` (set from the `/highlights` library, whose pure filter/sort/facet logic
is `utils/highlightLibrary.ts`; tags are per-highlight, separate from item `tag:` labels), `lastReviewedAt` (the review deck's repeat-avoidance, synced for free), `reviewIntent`
(`soon`/`later`/`someday`/`never` — the deck's frequency tuning; `later` is the neutral default, and
even `never` only stops the highlight being dealt, it stays in the list and on Margin), and
`sourceUrl`/`sourceTitle` (source metadata: stamped on every new highlight from its article, and set
on highlights imported from Margin whose article isn't in any local cache — the search index's only
title for an item that was just highlighted).

A change is sent as that highlight's change, never the array: `persistHighlightUnion` compares before
and after (`utils/highlightChanges.ts`) and posts each highlight added, edited (naming the fields it
set) or removed, with when, to `POST /api/highlights`; offline it waits in the sync queue's `highlight`
collection, one entry a highlight. So two devices offline at once keep both changes. The array comes
back in the label delta, and what's still to be sent is laid over it. Fields are opaque to the server,
so any new per-highlight field reaches D1 and syncs across devices with no migration. `utils/highlightSource.ts` is the shared resolver both the list and the deck use so
they degrade identically. See [`docs/plans/HIGHLIGHT_REVIEW.md`](../docs/plans/HIGHLIGHT_REVIEW.md).

#### Saved PDFs: text and original

A saved PDF (`contentType: 'pdf'`) reads as its reflowed text, and `SavedReader` offers a
**Text / Original** toggle (remembered per device in `localStorage['skyreader-pdf-view']`). Original
mounts `feed/PdfViewer.svelte` in place of the text body: PDF.js (`pdfjs-dist`, legacy build,
lazy-imported so it costs nothing until used) draws each page to a canvas near the viewport and drops
it far away, with PDF.js's text layer on top for selection. The text body and its hooks unmount in
Original and re-attach on the way back; paged mode applies to the text only. The bytes come from `GET /api/saved/<rkey>/file`: the
original kept in R2, whether the PDF was uploaded or saved by link (the backend keeps a link's
original at save time, or on first open for an older save; most PDF hosts send no CORS headers). The CSP carries `worker-src 'self' blob:` for PDF.js's worker. PDF.js's image
decoders (OpenJPEG for JPEG 2000, JBIG2 for scans, QCMS for ICC colour) load by fixed filename from
its `wasmUrl` option, as WebAssembly or the JS fallback beside it; without `wasmUrl` those images
simply don't draw. `vite.config.ts`'s `pdfjsDecoders()` copies them to
`/_app/immutable/pdfjs/<pdfjs version>/` (outside the precache, fetched on demand), and they run in
the worker, a static asset the Pages middleware's CSP doesn't cover, so no `'wasm-unsafe-eval'` is
needed. The Original view opens at the zoom that PDF was last left at (`utils/pdfZoom.ts`,
`localStorage['skyreader-pdf-zoom']`, keyed by rkey via `PdfViewer`'s `zoomKey`; fit width is
unstored), and at the place it was last read, on any device: the `pdfPlace` item label on the
save's URI (`itemLabelsStore.getPdfPlace` / `setPdfPlace`, merged by `lastReadAt` like
`readProgress`), passed in as `place` and reported back through `onplace`. A place is the page in
the middle of the view and how far down it (`utils/pdfPlace.ts`), so it holds at any zoom or
width. It also carries the PDF's page count (`pages`), so `getReadActivity` counts Original-view
reading: the place's `lastReadAt` is activity, and when it's newer than any `readProgress` its
position is the progress (`pdfPlaceProgress`, in tenths of a page), so a PDF read only in Original
reaches Continue reading. A place saved before `pages` existed is activity without progress.
The viewer follows `place` (once laid out, on resize, and when a sync lands late) until the
reader scrolls, and reports nothing before that, so opening at the top can't overwrite it. While it's open, AppShell's font-size shortcuts (Shift +, Shift -, Shift 0) zoom it
instead (`claimPdfZoomShortcuts` / `openPdfZoom`). Harness: `/dev/pdf` (`?sample=jpx` for a JPEG 2000 image; highlighting there is live but local).

**The PDF's links work in Original.** After a page's text layer, `drawLinks` reads its
`getAnnotations()` and lays an `<a>` over each Link annotation in a `.pdf-links` layer above the
text layer (so the link, not the text, takes the tap; a link's click stops there and is never a
highlight tap). `utils/pdfLinks.ts` resolves the target up front: a web or mail URL opens in a new
tab (`javascript:`, `file:` and relative URLs are dropped); a destination, explicit or named, or a
`NextPage`-style action becomes a page and a `top` in PDF space. A jump drops a throwaway
`.pdf-jump` element at that point and `scrollIntoView`s it, so it works whichever element scrolls
(the reader overlay, or the window in the harness) and clears the header via `scroll-margin-top`.
Each jump pushes the scroller's offset onto `returnTo`, which the toolbar offers as ← page N;
a zoom change clears it, since an offset means nothing at another scale. The harness's page 1 and
`pdfFixture`'s `links` argument carry sample links.

**Zoom** keeps the point in the middle of the view where it was (`setZoom`, with the browser's own
scroll anchoring off on `.pdf-pages`). A page zoomed past the column spills into the reader's
whole width (`band`, the room beside the column less a 16px gutter), centred on the column while
it fits; only a page wider than all of that scrolls sideways inside `.pdf-pages`.

**Pinch** zooms the pages, not the app: `.pdf-pages` is `touch-action: pan-x pan-y` (and swallows
iOS's `gesturestart`), so two fingers on it are the viewer's. The pages follow the fingers as a
CSS transform, and on letting go `setZoom` lands the zoom (`clampPdfZoom`: anywhere from 50% to
300%, near-fit snapped to fit) with the point that was under the fingers where they let go. The
buttons and shortcuts step to the next of `PDF_ZOOM_STEPS` from wherever a pinch left it.

**Highlights are shared between the views**, because they are the same `TextQuoteSelector`s.
`utils/pdfTextModel.ts` reads every page's `getTextContent()` once and joins the runs the way the
extractor reflowed them (whitespace collapsed, a line-end `[a-z]-` joined to a lowercase
continuation without its hyphen, rotated runs dropped), keeping each character's offset. A
selector from either view then locates in the other with `locateQuote` (exact, then
whitespace-blind), and maps back to slices of runs. pdf.js draws one text-layer span per run
(`TextLayer.textDivs`), so a slice becomes a `Range`, and its rects become `.pdf-mark` boxes in a
layer under the text layer (multiplied into the drawing, so text stays selectable and crisp).
`PdfViewer` only draws and reports: `onselect` (mouse release), `oncommit` (a touch selection let
go of, mirroring the text view's commit-on-collapse) and `onhighlight` (a tap, found by hit-testing
the marks, since the text layer is on top). `SavedReader` hands those to `useHighlights`'s
`offerSelection` / `addHighlight` / `openHighlight`, so the same popover and writes serve both
views. There is no margin in Original, so the popover edits notes itself (`onNote` is dropped), and
a noted highlight wears a dot where it ends. Grab handles and double-click-a-paragraph are
text-view only. Text the extractor dropped (running headers, page numbers) can be highlighted on
the pages but won't show in the text. If you change how the extractor joins lines, change
`buildPdfTextModel` to match, or cross-view highlights stop lining up.

#### The Library: Queue and Shelf

The **Library** is the saves read two ways: the **Queue** (`/saved`, Inbox / Archive) and the
**Shelf** (`/shelf`). `components/library/LibraryIntro.svelte` opens both with a Queue | Shelf
switch (the new desktop design's bar does that instead); a Queue card on the Shelf says **On Shelf**, a Shelf item archived in the Queue says
**Archived** (one `library/LibraryChip` for both), and both item menus group their actions under Queue / Shelf headings
(`PopoverMenu`'s `section`). Home's Continue reading shares the Shelf's `isInProgress` rule but
leaves out archived saves (the Shelf's lane keeps them). The two halves share a layout: a Queue row
(`feed/SavedCard`) has the Shelf list row's anatomy (an icon beside the title; the kind for a book or
PDF, then source and author), and the Queue's Inbox / Archive and sort share one menu on the
switch's row (`library/QueueControls`), where the Shelf keeps its own controls. The inbox, while
it's in saved order and not searched, gets a heading where `utils/saveAge.ts` changes its answer
(the iPhone app's `SaveAge` rule). The header keeps only
Search and Add. See `docs/plans/SHELF_PLAN.md` § The Library.

**Where saves live** (all of them) is linked from one line, `library/QueueBacking`, with the
controls a Shelf collection has for its own link: under the switch on the Queue, and on
the Shelf while Everything is open (under the collection row, where it's hidden, not unmounted, while
a collection is, which has its own link; `returnPath` per page). Unlinked it's a **Link to Semble or Margin** button
(saves are private, so nothing more is said); it opens `shelf/ShelfLinkDialog` with `everything`,
which enables the backing (`POST /api/saved/backing`, default name "Skyreader Queue") and starts
the background copy. Linked, it names the collection, the copy's progress (Pause / Resume / Copy
them in) or the last sync, **Open as room** and **Unlink** (back to private). The private
Atmospheric backup (`backing.provider` `'skyreader'`) has no off switch; its progress,
`library/SpaceBackupStatus`, shows in Settings → Saved articles, which links to `/saved?backing`
(opens the dialog when unlinked). `settings/SaveBackingPicker` is now only the first-run empty
state's choice.

`/shelf` is the reference half of the Library: a view over the same saves, not a second pile
(`stores/shelf.svelte.ts`, `components/shelf/`). A save is on it when its `kept` label says so
(`props.kept` true/false, read across every alias via `itemLabelsStore.getKeptState`), else by kind
(PDFs and EPUBs default on, webpages off), or when it's in a collection. Collections are private,
ordered groups held server-side (`/api/shelf/collections`), keyed by the save's **rkey**, fetched
whole once per account after boot and cached in Dexie `metadata`. Their writes are optimistic,
online and account-only, and roll back with a toast instead of queueing. Taking a save off the Shelf
also removes it from its collections. See `docs/plans/SHELF_PLAN.md`.

#### Saved EPUBs

A saved EPUB (`contentType: 'epub'`, uploaded via `savesStore.uploadFile` → `POST /api/saved/epub`
or saved by link) reads as its text only, one `<section data-epub-chapter="N">` per chapter: the
book's markup is already the text, so there is no Original view and no `PdfViewer` path. Its
pictures arrive as `<img data-epub-src>` (a path in the kept book), which `SavedReader` points at
`savedAssetUrl` after sanitizing (`utils/epubContent.ts`); it's sanitized with no base URL, so the
book's own `#epub-c…` links stay hash links, and `handleFootnoteClick` (`utils/footnoteNav.ts`, run by
the link interception) follows them in place: a note opens beside its marker
(`utils/footnotePreview.ts`), a chapter or heading jumps, turning the page in paged mode. A book opens paged
whatever the reader-wide `readerViewMode`; a switch made while reading it is remembered for that
book alone (`utils/epubViewMode.ts`, `localStorage['skyreader-epub-view']`, keyed by rkey), so
`SavedReader`'s toggles write there, not to the preference, for an EPUB. It shares
the PDF plan flag (`limits.pdfSaves`) and upload limits, with its own size cap
(`limits.maxEpubUploadBytes`). An unreadable or plan-gated EPUB link fails as `PdfExtractionError`
with `format: 'epub'`, saved as the `epub` / `epubUpgrade` note (`utils/saveAnywhere.ts`).
A book's cover is the picture-only section its text opens with (the backend puts the package's
cover there): `toLightSaved` reads its path off the body (`epubCoverPath`) into `coverPath` before
dropping the body, and `savedCoverUrl` turns it into the Shelf cover and Home card image. It's an
owner-only asset URL, so it never goes into `image` or a share.

#### Contents (table of contents)

`SavedReader` offers **Contents** (desktop: beside **Back**; mobile: a row on the ground; `c` on
either) whenever there are two or more entries. It folds the page (below), or in pages and Original
opens a list: a panel on the desktop, a sheet on mobile. In the text
view the list is read off the rendered body by `utils/readerToc.ts`: for a PDF or EPUB, the
`data-toc-title` / `data-toc-level` marks the conversion put on the text (the PDF's outline,
placed by `pdf-extractor`; the book's nav or NCX, by the backend's `services/epub.ts`), else the
article's h1–h6 ranked by the levels used, three deep. Marks are ignored on anything else, since a web
page's own `data-toc-*` means nothing here. In Original, the list is the PDF's outline, read by
`PdfViewer` (`onoutline`, `utils/pdfOutline.ts`) and followed with its `goTo`, which keeps the
← page N way back. Saves made before the marks existed fall back to headings. Entries hold elements,
not ids: a jump is `scrollIntoView` (cleared of the bar by `scroll-margin-top`) or the pager's
`goToElement`. The current entry is worked out when the list opens, not tracked while reading.
Harness: `/dev/book?toc=1`.

#### The page folded down to its highlights or contents

Where the reader scrolls text, **Highlights** (`Shift+H`) and **Contents** fold the page itself
instead of opening a list: `hooks/useReaderFold.svelte.ts` folds, unfolds and holds the selection,
`feed/ReaderFold.svelte` draws the folded page (notes beside it on the desktop, under each highlight
on a phone) and `feed/FoldTools.svelte` its actions (a row above it, or the phone's strip). The
article stays laid out behind it with no height, so its marks can still be measured and unfolding
finds the exact place; never `display: none` it. Anything that listens to the reader's scrolling must
ignore it while `fold.view` is set. Paged mode, a PDF's original pages and editions don't fold:
`canFold`, and `ReaderHighlights` / `ReaderToc` stay for those. Harness: `/dev/marginalia`.

#### Selecting and re-bounding in paged mode

Paged mode has no scroller, so a native selection used to stop at the page edge.
`PagedView` now carries a live selection through every page turn (`onTurn` →
`utils/paginatedSelection.ts` finds a text point strictly inside the newly visible
page and `Selection.extend()`s onto it), and a selection focus that dwells in the
trailing edge zone turns the page by itself. Both are DOM-anchored, so the
`translateX` that shows a page never touches the selection.

An existing highlight can be re-bounded by direct manipulation: clicking one
selects it (`useHighlights.selectedHighlightId`), which raises its toolbar _and_
`HighlightHandles` — a grab knob just off each end of the passage. Dragging a knob
re-bounds it; releasing commits. There is no mode to be in or fall out of, and no
"adjust" state to make visible: the handles are the affordance, and clicking
anywhere else puts them down.

Nothing in the article is mutated during a drag. The highlight's own marks are
dimmed with an inline `background-color`, the dragged bounds are painted as a
fixed overlay, and the pivot boundary stays a live `Range` — so caret hit-testing
(`caretPositionFromPoint`) and the pivot both survive the whole gesture. Geometry
is re-read every frame because the text under a handle moves for reasons that
emit no event: a page turn animates a transform, a font change reflows, a commit
replaces the marks. In paged mode a handle is drawn only when its own end is on
the visible page.

Two constants are coupled and must move together: the knob's touch target
reaches 24px past its line, and `HighlightPopover`'s `gap` is 26px for an
existing highlight — the toolbar is the higher layer, so a smaller gap silently
eats the press that would grab a handle.

The commit replaces the selector in place (`mutateHighlightUnion`'s `selector`
op), so the id, note, review state and Margin linkage survive. Because a
selection can run across pages, it can also outgrow the selector's
5 000-character `exact` cap; over-long selections are refused with a toast
(`exceedsSelectorLimit`) rather than saved silently short.

#### The phone reader: the page and the ground under it

Below the shell line `SavedReader` has no bar. Its page is a card in one of three places
(`hooks/useReaderStage.svelte.ts`, geometry and thresholds in `utils/readerStage.ts`): reading,
**stepped back** (small, with collections and actions under it), or in the **corner** (a list under
it). Under it is `ReaderGround.svelte`, a sibling before the overlay; over it is `ReaderLift.svelte`,
with the strip, Back and the small page's hit area. `SavedReader` hands the ground its actions as
plain rows (`groundActions`, `groundRows`, `shareRows`, `publicRows`), so a new action is one more
row, and a public one goes in `publicRows`. `/daily` still uses `ReaderBottomBar`.

- **The small lift must not touch the scroller.** Moving, resizing or clipping what's scrolling
  under a finger can end the scroll on iOS, so the lift is only drawn: a ring whose shadow paints
  the ground. The page is transformed only once it leaves for the ground (`stage.posed`), and the
  transform comes off when it's back, because a transformed overlay also carries its fixed children.
- **A piece opens on the plain page**, not lifted; moving along the Desk keeps the lift as it was.
  In e2e, `liftPage` (`e2e/phone-reader.ts`) brings the controls.
- **`.screen-edge` tells iOS Safari what's at the bottom edge.** Safari paints behind its address bar
  in the colour of the fixed element there, looking past `pointer-events`, and keeps its last colour
  for one that fills the screen. Keep that element on top of anything the reader puts there.
- **A Desk card and its page must match when the card lifts off.** The card is drawn from what was on
  screen when the piece was left (`Leaf`), so the page goes to that exact scroll (`matchCard`), and
  takes the card's place with no transition.
- **Measure the text only on the page.** Rects are scaled while it's posed, so anything that goes
  somewhere in the text awaits `stage.close()` first.
- A tap on the text toggles the lift after the double-tap delay (a double tap highlights). Taps on
  anything interactive, or that put a menu or selection away, are left alone.
- Pages turned sideways step back from a pull anywhere; pages turned up and down only from the
  strip. Original PDFs keep the pinch for their own zoom.

Harness: `/dev/reader-bar?actions=all&collections=1` at a phone's width (with no backend running, or
its stubbed account is signed out). Tests: `e2e/reader-pull-up.spec.ts`.

#### The `?read=` contract

Any surface that hosts the fullscreen reader (`/feeds`, `/saved`, `/home`,
`/linkblog`, `/highlights`, plus channel views under `?view=`) carries the open
article as `?read=<FeedDisplayItem.key>`, percent-encoded. It is **shallow
routing, not a route**: `useReaderStack` pushes a history entry per reader level
with the URL and a `page.state.readerDepth` tag, so the list underneath never
unmounts and Back still closes the reader and restores its scroll position. The
param is what makes a reload, a bookmark, a shared link and Forward-reopen work —
on a cold load the hook rewrites the current entry to the bare list URL and pushes
the reader's, so closing always lands on the container list. Resolution
(`src/lib/utils/readerLink.ts`) goes saves → articles → documents, with an
`at://` network fallback (and one built-in key first: `skyreader:welcome`, the
welcome tour in `src/lib/content/welcome.ts`, an article with no save behind it, whose text is the docs page `docs-site/src/content/docs/welcome.md` bundled at build time and rendered with marked); an unresolvable key toasts and strips the param. The
hook only gives up (network fallback, then toast) once `appManager.phase` reaches
`ready`/`error` — `isInitialized` is already true all through `refreshing`, which
is exactly when the sync that supplies a feed article is still running.

Because saves are matched first, an article you saved comes back typed `'saved'`
rather than `'article'` when the _URL_ is what opened it. Anything a reader host
does per item type needs a `'saved'` branch: `src/lib/utils/readerSave.ts` is the
shared one for Save/Unsave, and it keys off the save's guid/url, never its display
key (usually the save's `at://` record uri, which the saves store doesn't index).

Consequence for anything that reads the URL: an effect on `$page.url` now re-runs
when a reader opens or closes. Keep such effects idempotent under an added or
removed `read` param — `feedViewStore.setFilters` is the precedent (it no-ops when
the filter set is unchanged; see `src/lib/utils/urlFilters.ts`). The deliberate
trade there: re-selecting the channel you are already in no longer re-applies that
channel's persisted toolbar configuration (leaving and coming back still does).

A surface renders its list, not an empty state, while a `read` param is present
(`FeedPage`) — otherwise a shared link landing on a feed-less or filtered-empty
page would have no reader stack to receive it and would sit there inert.

#### The Desk

The pieces a reader has open, flipped between from inside the reader
(`stores/desk.svelte.ts`, pure list logic in `utils/desk.ts`, UI in `feed/ReaderDesk.svelte`).
Per device and per account, in `localStorage['skyreader-desk:<did>']`: no server state. It also
remembers the last two pieces opened, which is the `` ` `` toggle. A switch is
`switchKeyInReader` (`utils/openInReader.ts`): it **replaces** the open entry's `?read=` with a
`page.state.readerSwap` counter, and the stack that owns the open reader (the search overlay's
while `searchOpen`, else the page's) swaps its top level to match (`useReaderStack`'s
`swapTop`). Replacing, not pushing, so flipping doesn't pile up history and Back still closes the
reader. `SavedReader` resets scroll and the pager's page when its item changes, then restores the
new piece's own place; a page turn still in its debounce is flushed before a switch. A piece
stays, finished or not, until it's taken off, archived or unsaved, and there's no limit. One archived
from elsewhere goes the next time the reader opens something (`tidy`), unless it was archived
already when it was put there (`stays`).

On a phone the Desk is on either side of the page (`hooks/useReaderDesk.svelte.ts`, drawn by
`feed/DeskCards.svelte` and `feed/DeskPicker.svelte`). There's one reader, so only the middle is a
real page and the rest are cards. A move brings a card to the middle, swaps the reader's piece
underneath, and lifts the card off once the text is at its place; until then the overlay is
`arriving` (unseen, and not scaled, so restoring a place measures it as it's read). The open piece
counts as first while it isn't on the Desk, and joins when the reader moves on from it, unless it's
archived. A link's piece is pushed (Back returns), a neighbour swapped; both go through `swapPiece`.
In Pages only the strip moves along, since the text's own sideways swipe turns the page.

## Common Tasks

### Adding a New Lexicon Field

1. Update schema in the repo-root `lexicons/app/skyreader/...` (then republish it; see `docs/OAUTH_SCOPES.md`)
2. Update TypeScript types in `src/lib/types/index.ts`
3. Update Dexie schema version in `src/lib/services/db.ts`
4. Update relevant store and components

### Adding a New Route

1. Create directory in `src/routes/`
2. Add `+page.svelte` (and `+page.ts` if needed)
3. Update navigation in `src/lib/components/Sidebar.svelte`

### Adding a New Store

1. Create `src/lib/stores/name.svelte.ts`
2. Use Svelte 5 runes pattern:

   ```typescript
   class NameStore {
     data = $state<DataType | null>(null);
     loading = $state(false);

     async fetch() {
       this.loading = true;
       try {
         this.data = await api.getData();
       } finally {
         this.loading = false;
       }
     }
   }

   export const nameStore = new NameStore();
   ```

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

### Working with IndexedDB

The app uses Dexie.js for offline storage. Schema is defined in `src/lib/services/db.ts`.

```typescript
// Reading from cache
const cached = await db.subscriptions.toArray();

// Writing to cache
await db.subscriptions.put(subscription);

// Clearing cache
await db.subscriptions.clear();
```

## Environment Variables

### .env

```
VITE_API_URL=http://127.0.0.1:8787
```

For production:

```
VITE_API_URL=https://your-backend.workers.dev
```

## Local Development

1. Ensure backend is running at `http://127.0.0.1:8787`
2. Create `.env` with `VITE_API_URL=http://127.0.0.1:8787`
3. Run `npm run dev`
4. Access via `http://127.0.0.1:5173` (not `localhost`)

## Deployment

1. Set `VITE_API_URL` to your production backend URL
2. Run `npm run build`
3. Deploy `build/` directory to Cloudflare Pages or static host

## Lexicon Schemas

Skyreader's lexicons live in the repo-root `lexicons/` directory, shared by every package. See
the root `CLAUDE.md` and `docs/OAUTH_SCOPES.md` (publishing).

## PWA Features

- **Service Worker**: `src/service-worker.ts` handles caching and offline support
- **Manifest**: `static/manifest.json` defines PWA metadata
- **IndexedDB**: Dexie.js provides offline data storage
- **Sync Queue**: Operations made offline are queued and synced when back online
