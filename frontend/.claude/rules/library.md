---
paths:
  - 'src/lib/components/library/**'
  - 'src/lib/components/shelf/**'
  - 'src/lib/components/feed/{SavedCard,SavedListView}.svelte'
  - 'src/lib/stores/{shelf,saves,saveBacking}.svelte.ts'
  - 'src/lib/utils/{shelf,saveAge,savedPile,spaceBackup}.ts'
  - 'src/routes/{saved,shelf}/**'
---

# The Library: Queue and Shelf

The **Shelf** (`/shelf`) is every save. The **Queue** (`/saved`) is the part still to read: **Done** (the
`archived` label underneath) takes a save out of it, and it's still on the Shelf. The words are Done and
**Put back in the Queue**, never archive or inbox, though the code keeps those names. Anything that finishes a
piece from a page goes through `services/finish.ts` (`setDone`, `toggleDone`): one toast, with Undo and the way to
the Shelf, and the piece seen flying there (`utils/flyToShelf.ts`). Only the Save panel's box, which says so
itself, is `shelfStore.setDone`. On a touch screen a save's card is swiped, as on the iPhone: left for
Done, right for a collection (`hooks/useSwipe.svelte.ts`, which posts in Feeds share).

The Queue has no view of what's done, only its search looks there too (`feedViewStore.savedView`, back to `inbox`
when the search ends), and its foot links to `DONE_PATH`. A saved channel still has both views, **To read** and
**Done**. `ShelfPage`'s `?show=queue|done` narrows Everything or a collection. The Queue's sort is in
`library/QueueControls` (on a phone in the new design, behind the page's name). While it's in saved order
and not searched, it gets a heading where `utils/saveAge.ts` changes its answer (the iPhone app's `SaveAge` rule).

`components/library/LibraryIntro.svelte` opens both with a Queue | Shelf switch (the new design's bar does that
instead). Home's Continue reading shares the Shelf's `isInProgress` rule but leaves out what's done.

**Who can see it** is asked in one place, `shelf/WhoCanSee`, of each collection of theirs and of Everything:
**Only you** or **Anyone**. The button beside the name and **Share** (Anyone chosen) both open it, and nothing is
public before **Make public**. Semble, Margin or a bookmark tag comes second, as where it's _kept_
(`shelf/KeptPicker`, shared with `shelf/BringIn`, **Bring one in from another app**). Don't say link, unlink,
back or import for any of this. Rules:

- **Never on the Queue.** All the saves are public or private as Everything, on the Shelf.
- **Never say private before it's known.** `shelf/whoCanSee.ts` answers null until the backing has loaded. While
  Everything is public, a private collection's articles are too, and it says so (**Articles public**).
- **A save says when it's public.** Saves the reader makes go through `services/publicSave.ts` once they land, or
  say it themselves (`/save`). A new way to save has to as well.
- Making it private leaves the other app's copy public, and the question says so.

Underneath, Everything's is the save backing (`POST /api/saved/backing`, default name "Skyreader Queue", then the
background copy, whose progress `shelf/EverythingPublic` shows under the name), and a collection's is its `link`. Private is
`backing.provider` `'skyreader'`: the private space, which has no off switch and whose progress
(`library/SpaceBackupStatus`) is in Settings → Saved articles. `whoCanSeePath` opens the question from elsewhere.

Collections are private, ordered groups held server-side (`/api/shelf/collections`), keyed by the save's
**rkey**, fetched whole once per account after boot and cached in Dexie `metadata`. Their writes are optimistic,
online and account-only, and roll back with a toast instead of queueing. See `docs/plans/SHELF_PLAN.md`.

**The `kept` label** is from when the Shelf held only what was put on it: books and PDFs by default, others by
hand. The server's `shelved` still goes by it, and the iPhone app picks by that whose texts to keep. Here it's read across every
alias (`itemLabelsStore.getKeptState`) for two things: `shelfStore.isReference`, the old rule, which Home's
From your Shelf lane and a channel's `'shelf'` source (**Books, PDFs and collections**) go by; and
`shelfStore.kept`, what was put there by hand and is in no collection, shown as **Kept** while there is any.
Nothing on the web writes it but `letGo`, which clears it.

**Deleting a save** goes through `utils/deleteSaves.ts` (`deleteSavesWithUndo`), which offers Undo and
puts the save back in its collections and on the Desk. `savesStore.remove` / `unsaveByGuid` alone are for
the Save button's toggle, where pressing it again is the way back. Both land in the server's 30-day trash,
listed in Settings by `library/SavedTrash`, unless Semble or Margin backs the saves.
