import { goto } from '$app/navigation';
import {
  isSavedRowArchived,
  saveBehind,
  setSavedRowArchived,
  type FeedDisplayItem,
} from '$lib/stores/feedView.svelte';
import { deskStore } from '$lib/stores/desk.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { RoomItem, SavedItem } from '$lib/types';
import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
import type { DeskEntry } from '$lib/utils/desk';
import { flyToShelf } from '$lib/utils/flyToShelf';
import { haveReadIt } from '$lib/utils/sharedCollection';
import { DONE_PATH, SHELF_PATH } from '$lib/utils/viewNav';

/**
 * Done with a piece, or put back in the Queue: the one way every page does it, so
 * each says the same thing about where the piece went, and offers the same Undo.
 * (`archived` is the label underneath.)
 */

/** Where a piece lies on the Desk, to put it back there. */
export type DeskPlace = { entry: DeskEntry; at: number } | null;

export function deskPlace(key: string): DeskPlace {
  const at = deskStore.entries.findIndex((e) => e.key === key);
  return at < 0 ? null : { entry: deskStore.entries[at], at };
}

// One at a time: going down the Queue with `e` would pile them up.
let toast: number | null = null;

export function setDone(
  item: FeedDisplayItem,
  done: boolean,
  /** `place`: where it lay, when it's off the Desk by now. `fly: false` where the page has flown off itself. */
  { place = deskPlace(item.key), fly = true }: { place?: DeskPlace; fly?: boolean } = {}
): void {
  // A post that was put on the Desk without being saved isn't on the Shelf, nor is a page
  // fetched only to read (it has no rkey).
  const behind = saveBehind(item);
  const saved = behind?.rkey ? behind : undefined;
  const shelved = done && !!saved;
  if (shelved && fly) flyToShelf(item.key);
  void setSavedRowArchived(item, done);

  if (toast !== null) toastStore.remove(toast);
  const id = (toast = toastStore.add('', shelved ? 'shelf' : done ? undefined : 'queue'));
  const undo = () => {
    // Deleted since: there's nothing to put back.
    if (saved && !savesStore.articles.some((s) => s.rkey === saved.rkey)) return;
    void setSavedRowArchived(item, !done);
    if (!done || !place || deskStore.has(place.entry.key)) return;
    const { entry, at } = place;
    deskStore.place(entry, at, false);
    // As it was, unless another is loose by now.
    if (entry.loose && !deskStore.entries.some((e) => e.loose))
      deskStore.loosen(entry, entry.unpinned);
  };
  toastStore.update(
    id,
    'success',
    shelved ? "Done. It's on your Shelf" : done ? 'Done' : 'Back in your Queue',
    {
      label: 'Undo',
      run: undo,
      also:
        shelved && location.pathname !== SHELF_PATH
          ? { label: 'Show', run: () => void goto(DONE_PATH) }
          : undefined,
    }
  );
}

export function toggleDone(item: FeedDisplayItem): void {
  setDone(item, !isSavedRowArchived(item));
}

/**
 * Done with a piece read in a shared collection: their own `save` of it is done, if
 * they have one, and it's one more in the collection's anonymous count (`count`,
 * absent where they aren't counted). Pressed again, a save goes back in the Queue;
 * the count stands.
 */
export function finishShared(
  item: RoomItem,
  name: string,
  save: SavedItem | undefined,
  count?: (item: RoomItem) => void
) {
  const wasDone = save ? shelfStore.isDone(save) : item.readByMe;
  if (save) toggleDone({ type: 'saved', item: save, key: savedItemDisplayKey(save) });
  if (wasDone || !count) return;
  if (!item.readByMe) count(item);
  if (save) return;
  const readers = item.readCount + (item.readByMe ? 0 : 1);
  toastStore.update(toastStore.add(''), 'success', `Done. ${haveReadIt(readers, name)}`);
}
