---
paths:
  - 'src/lib/stores/{filteredViews,feedView,searchChannels,channelAutoUpdate}.svelte.ts'
  - 'src/lib/utils/{channelLogic,channelName,channelSync,savesChannel,searchChannels,sourceFilter,dragReorder,followsChannel}.ts'
  - 'src/lib/hooks/useListDrag.svelte.ts'
  - 'src/lib/components/FilteredViewModal.svelte'
  - 'src/lib/components/feed/{ChannelEditor,SourcePicker,SearchChannelStatus,SearchQueryPreview,MobileFeedSwitcher}.svelte'
  - 'src/lib/components/sidebar/**'
  - 'src/lib/components/feed/FeedPage.svelte'
  - 'src/lib/components/Sidebar.svelte'
---

# Channels and saved searches

## Channels and Library sources

Every channel lists under the sidebar's one **Channels** section (and the phone switcher's and the
dropdown's), whatever it reads from. A feed-mode channel can also take in the Library through
`FilteredView.librarySources` (`'saves'` every save, `'shelf'` books, PDFs and what's in collections), picked under "From
your Library" in `SourcePicker`; a new channel defaults to both (not a seeded one).
`feedView`'s `libraryItems` merges those saves into `combinedAll` as `{type: 'saved'}` rows dated
by `savedAt`, dropping a save of a page the river already shows (by guid or url); an archived save
counts as read, so the unread filter shows the Queue. In a saved search the server matches saves
instead (`'saves'` only; `'shelf'` alone isn't searched), served as `kind: 'save'` matches that
`matchToRow` turns into this device's save (none if it isn't here), read once archived. Plain
channels' unread counts don't include saves. A channel of saves alone (`utils/savesChannel.ts`'s
`isSavesChannel`: `'saves'`, no feeds, no query or rule) opens as the Library does, under `/saved`,
with To read / Done and the save filters (`savedSourceFilter`, `savedDateFilter`,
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

## Saved searches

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
