---
paths:
  - 'src/lib/stores/newDesign.svelte.ts'
  - 'src/lib/stores/beside.svelte.ts'
  - 'src/lib/components/{AppShell,PlacesBar,PlacesEnd,Sidebar,NavigationDropdown,Toast,SyncLimitBanner,LimitNotice}.svelte'
  - 'src/lib/stores/toast.svelte.ts'
  - 'src/lib/components/common/{PageTitle,ViewSwitch}.svelte'
  - 'src/lib/components/beside/**'
  - 'src/lib/components/feed/{StaticPageChrome,LinkblogIntro,FeedTabs,SourcesPanel,HomeDesk,HomeLookBack,HomeLaneCard,MobileBottomBar,MobileFeedSwitcher,HomePage,ReaderPages,ReaderSpines,ReaderEnd,DeskTile,DeskFind,DeskRest,SavedReader,SavedCard,ShareMenu}.svelte'
  - 'src/lib/components/feed/openPage.ts'
  - 'src/lib/components/shelf/{ShelfPage,ShelfPiles,ShelfSwitch}.svelte'
  - 'src/lib/components/shelf/pile.ts'
  - 'src/lib/utils/{newDesign,readerPage,readerParagraphs,pieceRow,rowMotion,pageGrow,viewNav,deskPage}.ts'
  - 'src/lib/services/deskPageText.ts'
  - 'src/lib/actions/{pack-cards,shell-toolbar}.ts'
  - 'src/app.css'
---

# The new desktop design

Off until a reader turns it on in Settings › Reading (`preferences.newDesign`, device-local). E2E tests
get the new design all the same; one about the old design says `test.use({ oldDesign: true })`. In `stores/newDesign.svelte.ts`,
`newDesign.on` is the look, on phones too (in CSS, `html.new-design`), and `newDesign.active` its wide
layout: the bar across the top, spines, reading beside notes.

In the phone layout the places are a pill at the foot with search beside it (`MobileBottomBar`, `search.md`) and the rest is `PlacesEnd`
at the top right, which page names stop short of (`--places-end-width`). The window scrolls. Feeds'
name opens its sources and channels (`MobileFeedSwitcher` with `onlyFeeds`), the Queue's is a menu
(`PageTitle`'s `choices`), and Home's Desk is swiped
through (`HomeDesk`'s `swiped`). A sheet runs to the screen's edges, so what's on one keeps
`--sheet-gutter` off them. What follows is the wide layout.

`AppShell` draws `PlacesBar` across the top, and `Sidebar` lists nothing. It stays mounted, since it hosts the add, channel and
edit dialogs. Feeds and its channels open with `FeedTabs` instead of a name: the sources
(`SourcesPanel`) as the first tab, then a tab for each channel.
`placeFor(url)` says which place a page belongs to.

What a sync ran into (`SyncLimitBanner`) is a card in the scroller, under a page's strip and over
the page, not a bar across the window. Limits all speak through `LimitNotice`, or `supporterAction`
(`services/upgrade.ts`) in a toast: neither sells to a Supporter.

Highlights are a side of the Shelf: `/shelf` and `/highlights` are both named Shelf, with `ShelfSwitch`
between them at the same spot on each, so keep their columns alike. The bar's Shelf
always opens its collections.

`/highlights` has no rail in the wide layout: search and sort are in the title row, and views and tags are
a row of chips. A passage is whole (`passage` in `HighlightsPage`; one over `LONG_PASSAGE` has Show more) and
opens its piece at it (`ReaderPages`' `headedTo`), always in the reader: one that isn't on the device is
fetched (`utils/highlightPiece.ts`). Nothing on it sticks. Its ⋯ always shows and has every
action; the three buttons that come up on hover are only quicker. Phones keep the lines that open.

The bar floats: `#app-scroll` starts at the window's top edge, padded by `--places-bar-height`, and
the page scrolls under it. Sticky parts stop below the bar by that padding, `scrollIntoView` by the
matching `scroll-padding-top`, and `appViewportRect()` leaves the covered part out. A page opens
with `PageTitle`: its name, and across from it what changes how it's shown
(`ViewSwitch`). On the ground it stands in the page; above a sheet, `use:shellToolbar` puts it in the
old toolbar's slot, which is moved to the top of the scroller and is empty otherwise. There's no
switcher (`NavigationDropdown`, `g`): that's the old design's.

A toast hangs from the bar (`Toast.svelte`), under the place it's about: `toastStore.add(message, place)`,
or no place for one that's about none, such as a copied link. While reading it lies in the corner instead, off the
page's own buttons (on a phone, low in the middle). It finds the bar in the page, so both bars keep
`aria-label="Places"` and each link its `data-place`. `add` alone is a spinner that stays: follow it with `update`.

Home, sites in Feeds, the Queue, the Shelf and Highlights have no sheet. A page holding `.lies-on-ground` lies on the ground itself:
`app.css` re-points the surface tokens inside it, so its own surfaces need a background. Never put
it around a `SavedReader`, whose page has `.page-on-ground` while it lies there. Lists of posts are on a sheet (`.shell-page`) that scrolls with them,
the linkblog's no wider than its column.

Settings, Manage Sources, Discover, Feedback and Supporter lie on the ground as well, their lists and panels as cards. Each has
`StaticPageChrome` for its name and `static-page` on its column. Their widths are in `StaticPageChrome`, one for both, so the
name stands over the column's edge. Where Settings' sections don't fit beside what's open, the way back takes the name's place.

Home is under the Desk (`HomeDesk`: as many pieces as fit lie open and the rest are closed to spines, `utils/homeDesk.ts`, with the empty place last: `DeskFind`), whose pages `deskPageText` cuts from each piece's text at its
saved place, highlights and all (`drawHighlights`, which also places the ticks down the page's edge). That place is an index into `utils/readerParagraphs.ts`, so count with that. Sites and
highlights pack into columns but stay in reading order in the DOM (`actions/pack-cards.ts`), which
`j` / `k` follow. The Queue's cards are `SavedCard` with `tile` (on a phone, the iPhone app's
card: the title over its source, the picture small on the right), and
Home's lanes follow it in CSS (`HomeLaneCard`). `HomeLookBack` is a few highlights
(`highlightReviewStore.passages`) and what's back again, which goes first. Only pinned collections
have a lane, unless Home had been arranged before that was so (`HomeLayout.collections`). What's half read has no lane here: the Desk is
only what was opened. The Shelf opens on its
collections as piles (`ShelfPiles`: dragged, or moved from their menus), and one opens into its own
page at `?collection=<id>`, or `everything` / `kept` (`shelf/pile.ts`; the old design has Kept too, as a chip).
With no collections and nothing in Kept it's just the saves. New connections, watched updates and what's half
read are on Home only.

Home has no paste box: `DeskFind` takes a link as well as a search, and one pasted on Home itself opens it there.
What an address is comes from `utils/addInput.ts`, and what can be done with it is `add/AddCard`, both shared with the Add
dialog (`add/AddStart`: one field, then rows for what isn't an address). `add/ExtensionOffer` is only in those two,
where someone is pasting a link, never on Home itself.

The reader lies on the ground too (`grounded` in `SavedReader`), unless it's in pages, an original
PDF, a book or an edition, which cover the window as before. `.reader-overlay` is still the scroller,
the window wide and see-through: the page is `.reader-sheet`, fixed behind the text, so notes scroll
with it on the ground beside. `utils/readerPage.ts` lays out page, notes and spines
(`ReaderSpines`, thinner when there are many, then a `DeskTile` each for the pieces there's still no room for and the Desk's empty place, `shareSlots`); the places bar stays over it (z-index 65 over 62). An open page already lies on the Desk, loose until it's kept (`reader.md`, "The Desk"). A page grows from the card it was opened from and goes back to it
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

While reading, the bar's Feeds, Queue and Shelf open beside the page rather than leaving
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
Which collections the piece is in ends the line under its title (`collectButton`), and stands beside the title in the row
once that has scrolled away. It opens `shelf/QuickCollect`, as `l` does in both designs. Looking saves nothing; the first tick
saves the piece. Pinned collections come first, then "Used last", which is read from when each collection was last added to, so nothing keeps it.
Full screen belongs to `ReaderPages` (`at.full`, `at.setFull`): `body.reader-full` hides the places
bar, and the page stands alone in the middle (`fullLayout`). It's never the browser's own full screen, and
what covers the window already (pages, a book) has none. The old design and phones keep theirs.

Keys: `g` and a letter opens a place (`PLACES`' `key`, `keyboardStore.awaitPlace`, registered in `AppShell`),
heard before the reader's own keys; numbers and the `g` switcher are the old design's. `[` and `]` go sideways:
the tabs of Feeds, or the row while reading (`at.along`). In the reader a key acts on the piece being read, never on
the list behind it. Home, the Shelf and Highlights take `j` and `k` from `hooks/usePieceKeys.svelte.ts`, which
goes by the page's `data-step`s: a new card there needs one on its main button, with its reader key for `e`, `p`
and `o` (empty for what isn't a piece). `?` lists what works on this page first, from `utils/shortcutList.ts`: a new key goes there
and on the help page (`guide/keyboard-shortcuts.md`).

Every change has to work with the switch on and off until the old shell goes. See
[the plan](../../../docs/plans/NEW_DESKTOP_DESIGN.md).
