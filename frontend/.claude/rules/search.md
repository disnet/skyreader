---
paths:
  - 'src/lib/components/search/**'
  - 'src/lib/stores/search.svelte.ts'
  - 'src/lib/stores/savedSearch.svelte.ts'
  - 'src/lib/services/{savedSearch,deviceSearch}.ts'
  - 'src/lib/utils/recentSearches.ts'
  - 'src/lib/utils/search.ts'
  - 'src/routes/search/**'
---

# Search

Search (Supporter, `utils/search.ts`'s `canUseSearch`: the plan flag _and_ `user.searchEnabled`,
the backend's operator switch) queries the reader's server-side index — see
`docs/plans/FULL_TEXT_SEARCH.md`. It is an **overlay, not a route**: `SearchOverlay` is mounted by
`AppShell` while `searchStore.isOpen`, which is `page.state.searchOpen` on a shallow history entry
(`searchStore.open()`), so Back closes it and the page underneath never unmounts. `/`, the sidebar,
`PlacesBar`, both view switchers and a phone's search button (`MobileBottomBar`) open it;
the old `/search` route just lands on the default view and opens it with `?q=`/`?kind=`. While it's up,
`keyboardStore.suspend()` stands the page's shortcuts down. A hit opens in the overlay's own reader
stack (`useReaderStack({ searchOverlay: true })`, `?read=` as usual; page stacks ignore the param
while `searchOpen` is set) via `resolveSearchHit`: the local copy when this
device has it, else a `contentTruncated` stub article for a feed the reader still follows (the
reader then fetches the archive's stored body), else the external URL.  The signed-in user is cached in localStorage, so
`AppShell` refreshes `/api/auth/me` once per boot — otherwise a plan change or a newly switched-on
feature would only reach an open session via Settings.

Without full search, and for everyone offline (`searchStore.onDevice`), the overlay looks through this
device's saves and highlights instead (`services/deviceSearch.ts`, which answers in the server's
shape). In the new design its button is there on every plan. Without full search `/` is still Saved
search on `/saved`, and in the old design the switcher elsewhere (as `g` is).

On a phone in the new design the field stands at the foot in the bar's place (`atFoot`), so its sizes
match `MobileBottomBar`'s, and the Shelf's front and its highlights have no find field of their own.
Before typing, `LookAround` shows recent searches (kept on the device per account, gone with
`clearAllData`) and the views with no place in the bar. **A new view goes in that list, not in the
bar.**
