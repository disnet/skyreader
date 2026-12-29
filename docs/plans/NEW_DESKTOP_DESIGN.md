# The new desktop design

The desktop app takes after the iPhone app: you arrive at the Desk, on a tinted ground, and pages
open in columns. Phones and touch tablets followed in December 2026, last below. No backend changes.

It ships in pieces behind a switch (Settings › Reading), each leaving the app usable:

1. **The ground and the top bar.** Places in a pill (`PlacesBar`), the rest of the sidebar in the
   account menu, and a rail only in Feeds. _Built._
2. **Home as the Desk.** The open pieces lie at the top as real pages, at the place they were left.
   A piece whose text can't be had shows its picture. Drawn after the rest of Home. With nothing
   on the Desk, there's only its empty place. _Built._
3. **Feeds.** Sites as cards on the ground; the list with sources and channels at its left,
   and what it shows beside its name. _Built._
4. **Queue, Shelf, Highlights** on the ground: the Queue as cards with a picture or the first
   words, each day named over its first; the Shelf's collections as piles of their covers;
   highlights gathered by piece, in columns. Collections are reordered in the Shelf's "All" list,
   by dragging or Alt+arrows. Search is a panel over any place, so it stays as it is. _Built._
5. **Reading on the ground.** A page grows from where it lies, the other Desk pieces are spines
   either side of it, each keeping its place as the reader goes from one to another, notes are beside the text. Leaving a page puts it on the Desk, and the Desk gets an
   empty place to pick something for. Still one live reader (`SavedReader`), no longer covering
   the window. Paged view, original PDFs, books and editions open alone. _Built._
6. **A place beside the page.** Feeds, Queue, Shelf and Highlights as a narrow list while reading,
   opened from the bar; what's chosen there takes the page's place. A page opened from Feeds' List
   brings that list along; otherwise Feeds is by site. _Built._
7. **Two pages side by side.** A link opens beside its source; a wide screen keeps the last two.
   Both are whole readers. `ReaderPages` holds them and what there's one of: the ground, the list,
   the spines, the lock on the page behind, and which page the keys act on. They're the top two
   levels of the reader's history, so Back closes the last opened, and `?read=` names it. _Built._
8. **The default.** On for everyone; new readers start on Sites. Docs updated. _Built._ The old
   sidebar, and the switch back to it, are removed later.

After Tim's first look at it whole: the bar floats and a page scrolls away under it, with its own
control bar; Home's tiles are the Queue's; one old highlight and what's back again stand under the
Desk; Continue reading is gone from Home, being the Desk; New connections and Updates on what
you're watching read news first, then the piece it's about.

Then the old toolbar went. A page opens with its name on the ground (`PageTitle`), and across from it
only what changes how it's shown: Feeds' Sites, List and Expand and the Shelf's two layouts are a
small copy of the bar (`ViewSwitch`), and what a list shows is a few words that open its menu, in
Feeds as in the Queue. Refresh, mark all read, edit and delete are in the ⋯ by the name. The quick
switcher (`g`) is gone, the bar having taken its place, and so is the Queue's Add, the bar's + being
right above. Pages on a sheet with nothing beside them are 64rem wide at most.

Then Feeds lost its name and its rail. It opens with a row of tabs (`FeedTabs`): the sources, whose
arrow opens them all by folder (`SourcesPanel`), then each channel, then More for what doesn't fit.
Across from them are refresh, saying when it last happened, and the switch. No place has a rail now.

The Shelf then lost what was left of the old one: the row of collections with its "All" list, and the
lanes that Home has too. It opens on piles of covers, and a pile opens into its pieces, drawn as the
Queue's cards.

Then the reading page lost most of its bar. What stays over the page is a short row: ways back and to close it, one list
of its contents and highlights, full screen, the one thing to do with the piece (Save, or Archive for
something opened from the Library),
and ⋯. The rest is in ⋯, most used first, and what you'd want once you've read it stands at the
end of the piece (`ReaderEnd`). The daily magazine's reader keeps its own bar.

## Decisions

- The switch was offered on staging and locally until piece 5, to everyone from then, and has been
  on since piece 8. A reader who tried the design and turned it off before that gets it once more.
- The old design isn't kept as an option for good: it goes a while after piece 8.
- Readers who use List in Feeds keep it; new readers start on Sites. A new reader is someone signing
  in on a device that has no Skyreader preferences yet, phones included.
- A half-read piece that isn't on the Desk is found in the Queue, which shows how far along it is.
- From your highlights shows what the review deck would deal first, today's included, and Another
  counts the one it replaces as reviewed. Back again shows only when something is due.
- That row is cards of a width to read, as many as fit up to three, Back again being one of them.
  With too few to fill it they stop at 36rem and the rest stays empty: a passage never stretches.
- A channel's tab is a link, so a right-click is the browser's. Its menu is on the open tab, and moves
  it left or right; dragging stays in the old sidebar. Arrange sites is with the sources, and Mark
  all as read in the menu saying what the list shows.
- Everything, and what's in no collection, are piles too. With no collections yet there are no piles,
  only what's on the Shelf. Piles are dragged into order, or moved from their menus.
- The number keys stay as they are.
- Full screen is one page, in the middle: no bar, list, spines or second page. It keeps to
  the browser's window, never the browser's own full screen. Escape leaves it before anything else closes.
- Rooms, Linkblog, Discover, Manage Sources, Settings and Feedback are in the account menu. Review
  is a button on Highlights. Collections are on the Shelf.
- Going on from a page, or leaving the reader with it open, puts it on the Desk. It stays,
  finished or not, until the reader closes, archives or unsaves it. There's no limit.
- The open pieces keep one order, in the reader and on the Desk, whichever is read next. Two pages
  side by side stand in their places too, with the pieces between them between them.
- The page and each spine have an × that closes the piece: it leaves the Desk, whoever put it there.
  Escape is the page's. The ← beside it, the browser's Back and the places in the bar leave it on the Desk.
- The Desk's empty place is at its right end, on Home and beside the page: a slim one, with its words
  only while the Desk is clear. On Home as many pieces as fit lie open, from the left, and the rest
  are closed to spines: thinner past about 13, and scrolling past about 19 on a laptop, where they
  can be cleared. Beside a page the spines get thinner too, and then the rest are in a "4 more" tile.
- The Desk is only what the reader opened. Home names it, and has no Continue reading, clear or not.
- A piece newly opened goes to the front of the Desk; a link's page goes right after the one it's in.
  The reader puts them in another order by dragging a spine, or a page by its top row.
- A page is only open if the reader opened it: one on most screens, the last two on a wide one.

## On phones and touch tablets

The same design in the phone layout, after the iPhone app. The switch in Settings covers both.

- The places are a pill at the foot of the page, which goes as you scroll down. Search, +, the bell
  and the account menu are at the top right, and scroll away with the page's name.
- A page's name is large and has the first row; what changes the list is under it. In Feeds, the
  name opens the sources and channels, and "Unread · Newest" the view options.
- On Home every piece on the Desk lies open, one to a swipe, with no spines. The box to paste a link
  isn't there (+ does it), and Customize is at the foot.
- The Queue's name is a menu, as on the iPhone: Inbox or Archive, the order, Select, and linking the
  saves. Nothing else stands above its list but the line saying what they're linked to. Search is the
  one button at the top right; without full-text search it filters the Queue instead.
- The Queue is rows, the Shelf two piles across, Highlights cards in one column.
- The reading page is as it was: the page and the ground under it.
