import { goto } from '$app/navigation';
import {
  isSavedRowArchived,
  saveBehind,
  setSavedRowArchived,
  type FeedDisplayItem,
} from '$lib/stores/feedView.svelte';
import { deskStore } from '$lib/stores/desk.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { DeskEntry } from '$lib/utils/desk';
import { flyToShelf } from '$lib/utils/flyToShelf';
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
  // A post that was put on the Desk without being saved isn't on the Shelf.
  const saved = saveBehind(item);
  const shelved = done && !!saved;
  if (shelved && fly) flyToShelf(item.key);
  void setSavedRowArchived(item, done);

  if (toast !== null) toastStore.remove(toast);
  const id = (toast = toastStore.add(''));
  const undo = () => {
    // Deleted since: there's nothing to put back.
    if (saved && !savesStore.articles.some((s) => s.rkey === saved.rkey)) return;
    void setSavedRowArchived(item, !done);
    if (!done || !place || deskStore.has(place.entry.key)) return;
    const { entry, at } = place;
    deskStore.place(entry, at);
    // As it was, unless another is loose by now.
    if (entry.loose && !deskStore.entries.some((e) => e.loose)) deskStore.loosen(entry);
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
