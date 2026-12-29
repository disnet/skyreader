---
paths:
  - 'src/lib/components/library/**'
  - 'src/lib/components/shelf/**'
  - 'src/lib/components/feed/{SavedCard,SavedListView}.svelte'
  - 'src/lib/stores/{shelf,saves,saveBacking}.svelte.ts'
  - 'src/lib/utils/{shelf,saveAge,savedPile,spaceBackup}.ts'
  - 'src/lib/components/settings/SaveBackingPicker.svelte'
  - 'src/routes/{saved,shelf}/**'
---

# The Library: Queue and Shelf

The **Library** is the saves read two ways: the **Queue** (`/saved`, Inbox / Archive) and the
**Shelf** (`/shelf`). `components/library/LibraryIntro.svelte` opens both with a Queue | Shelf
switch (the new desktop design's bar does that instead); a Queue card on the Shelf says **On Shelf**, a Shelf item archived in the Queue says
**Archived** (one `library/LibraryChip` for both), and both item menus group their actions under Queue / Shelf headings
(`PopoverMenu`'s `section`). Home's Continue reading shares the Shelf's `isInProgress` rule but
leaves out archived saves (the Shelf's lane keeps them). The two halves share a layout: a Queue row
(`feed/SavedCard`) has the Shelf list row's anatomy (an icon beside the title; the kind for a book or
PDF, then source and author), and the Queue's Inbox / Archive and sort share one menu on the
switch's row (`library/QueueControls`; on a phone in the new design, behind the page's name), where the Shelf keeps its own controls. The inbox, while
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

**Deleting a save** goes through `utils/deleteSaves.ts` (`deleteSavesWithUndo`), which offers Undo and
puts the save back in its collections and on the Desk. `savesStore.remove` / `unsaveByGuid` alone are for
the Save button's toggle, where pressing it again is the way back. Both land in the server's 30-day trash,
listed in Settings by `library/SavedTrash`, unless Semble or Margin backs the saves.
