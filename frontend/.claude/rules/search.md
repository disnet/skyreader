---
paths:
  - 'src/lib/components/search/**'
  - 'src/lib/stores/search.svelte.ts'
  - 'src/lib/stores/savedSearch.svelte.ts'
  - 'src/lib/services/savedSearch.ts'
  - 'src/lib/utils/search.ts'
  - 'src/routes/search/**'
---

# Search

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
