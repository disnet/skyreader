---
paths:
  - 'src/lib/components/feed/{SavedReader,ReaderToc,ReaderFold,FoldTools,ReaderGround,ReaderLift,ReaderBottomBar,ReaderDesk,DeskCards,DeskPicker,DeskSheet,ReaderPages,CollectionReader}.svelte'
  - 'src/lib/hooks/{useReaderStack,useReaderFold,useReaderStage,useReaderDesk}.svelte.ts'
  - 'src/lib/stores/desk.svelte.ts'
  - 'src/lib/utils/{desk,readerToc,readerFold,readerStage,readerLink,readerSave,openInReader,urlFilters}.ts'
  - 'src/lib/content/welcome.ts'
  - 'src/lib/components/feed/FeedPage.svelte'
---

# The reader: contents, folding, the phone page, `?read=` and the Desk

## Contents (table of contents)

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

## The page folded down to its highlights or contents

Where the reader scrolls text, **Highlights** (`Shift+H`) and **Contents** fold the page itself
instead of opening a list: `hooks/useReaderFold.svelte.ts` folds, unfolds and holds the selection,
`feed/ReaderFold.svelte` draws the folded page (notes beside it on the desktop, under each highlight
on a phone) and `feed/FoldTools.svelte` its actions (a row above it, or the phone's strip). The
article stays laid out behind it with no height, so its marks can still be measured and unfolding
finds the exact place; never `display: none` it. Anything that listens to the reader's scrolling must
ignore it while `fold.view` is set. Paged mode, a PDF's original pages and editions don't fold:
`canFold`, and `ReaderHighlights` / `ReaderToc` stay for those. Harness: `/dev/marginalia`.

## The phone reader: the page and the ground under it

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
- **A piece opens on the plain page**, not lifted; moving along the Desk keeps the lift as it was. Until
  it lifts, `.page-back` above the title is the way out (it scrolls away), and `ReaderEnd` under the text
  has the strip's Done, or Save where there's no Done.
  In e2e, `liftPage` (`e2e/phone-reader.ts`) brings the controls.
- The strip leads with `liftPlace`, as on the iPhone: where a save is filed, or for a piece from
  Feeds, saved or not, its site and age, with Save in words. All of it steps the page back.
- **`.screen-edge` tells iOS Safari what's at the bottom edge.** Safari paints behind its address bar
  in the colour of the fixed element there, looking past `pointer-events`, and keeps its last colour
  for one that fills the screen. Keep that element on top of anything the reader puts there.
- **A Desk card and its page must match when the card lifts off.** The card shows the piece's own
  formatted text (`Leaf`): a copy of what was on screen when it was left, or, for one not open here yet, drawn from its
  stored text around its saved place (`deskLeaf`). `SavedReader`'s `leafPage` draws it, so it has the
  reader's own styles: never style a card's text apart. In Pages
  that place is only about where the page has it. The page then goes to the card's exact
  scroll (`matchCard`), and takes its place with no transition.
- **Measure the text only on the page.** Rects are scaled while it's posed, so anything that goes
  somewhere in the text awaits `stage.close()` first.
- A tap on the text toggles the lift after the double-tap delay (a double tap highlights). Taps on
  anything interactive, or that put a menu or selection away, are left alone.
- Pages turned sideways step back from a pull anywhere; pages turned up and down only from the
  strip. Original PDFs keep the pinch for their own zoom.

Harness: `/dev/reader-bar?actions=all&collections=1` at a phone's width (with no backend running, or
its stubbed account is signed out). Tests: `e2e/reader-pull-up.spec.ts`.

## The `?read=` contract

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

## The Desk

A name for the code only. Readers see only the pin: **Pin** keeps a piece, **Unpin** lets it go, and the set is what's
**pinned**. The loose piece isn't pinned, so its × says **Close** (`offLabel`) and no count calls it pinned (`moreLabel`).

The pieces a reader has open, flipped between from inside the reader
(`stores/desk.svelte.ts`, pure list logic in `utils/desk.ts`, UI in `feed/ReaderDesk.svelte`).
In `localStorage['skyreader-desk:<did>']`, and what's pinned on all the reader's devices ("Syncing the
Desk" below). It also remembers the last two pieces opened, which is the `` ` `` toggle. A switch is
`switchKeyInReader` (`utils/openInReader.ts`): it **replaces** the open entry's `?read=` with a
`page.state.readerSwap` counter, and the stack that owns the open reader (the search overlay's
while `searchOpen`, else the page's) swaps its top level to match (`useReaderStack`'s
`swapTop`). Replacing, not pushing, so flipping doesn't pile up history and Back still closes the
reader. `SavedReader` resets scroll and the pager's page when its item changes, then restores the
new piece's own place; a page turn still in its debounce is flushed before a switch. The piece
opened last lies loose, and the next one opened takes its place (`layOnDesk`). It's kept by going on from it, moving or
minimizing it, or the pin. One the reader unpinned (`unpinned`) isn't kept by moving along the Desk from it, or a phone's
swipe would pin it again; a link from it to a new page still keeps it. In words it's **Pin** and **Pinned**; a loose one isn't named, only drawn at an angle. A kept piece stays, finished or not, until it's taken off, archived or unsaved, and there's no limit. One archived
from elsewhere goes the next time the reader opens something (`tidy`), unless it was archived
already when it was put there (`fromArchive`).

**Syncing the Desk.** Each pinned save has a `desk` label with its `place` (lower is further left;
`itemLabels.svelte.ts` sends and fetches it, `deskStore` decides). Every change to the Desk goes
through `commit`, which sends what differs, and only the pieces that moved; `takeIn` lays it as the
labels say. An entry's `pin` is the label it had last: with that label gone, it was taken off
elsewhere. Rules:

- The label goes under the save's guid, else its uri, else its rkey, as on the server, never its address.
  A save the server hasn't got yet (`uri` is `''`) waits.
- Loose pieces are never sent. Pinning a post saves it (`services/deskSave.ts`), but only the Pin itself
  (`asked`) does unless saves are known to be private: going on, minimizing, moving and Undo don't publish.
- A change is queued before it's sent (`queueDesk`), dated when the reader made it, and replaces an
  earlier one to the same piece.
- Done on the web doesn't clear the label itself; taking the piece off (`tidy`) does. Until then a label
  older than `archived` isn't put on a Desk.
- The first time, a device adds its own pins with a time long past (`join`), so a removal elsewhere wins.
- The phone apps read the same places; two alike stand by rkey.

On a phone the Desk is on either side of the page (`hooks/useReaderDesk.svelte.ts`, drawn by
`feed/DeskCards.svelte` and `feed/DeskPicker.svelte`). There's one reader, so only the middle is a
real page and the rest are cards. A move brings a card to the middle, swaps the reader's piece
underneath, and lifts the card off once the text is at its place; until then the overlay is
`arriving` (unseen, and not scaled, so restoring a place measures it as it's read). The open piece
counts as first while it isn't on the Desk, and joins when the reader moves on from it, unless it's
archived. A link's piece is pushed (Back returns), a neighbour swapped; both go through `swapPiece`.
The pin is on the small page's foot (`DeskCards`).
In Pages only the strip moves along, since the text's own sideways swipe turns the page.
