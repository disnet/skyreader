import { goto } from '$app/navigation';
import { page } from '$app/state';
import {
  isSavedRowArchived,
  setSavedRowArchived,
  type FeedDisplayItem,
} from '$lib/stores/feedView.svelte';
import { deskStore } from '$lib/stores/desk.svelte';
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
  if (done && fly) flyToShelf(item.key);
  void setSavedRowArchived(item, done);

  if (toast !== null) toastStore.remove(toast);
  const id = (toast = toastStore.add(''));
  const undo = () => {
    void setSavedRowArchived(item, !done);
    if (!done || !place || deskStore.has(place.entry.key)) return;
    const { entry, at } = place;
    deskStore.place(entry, at);
    // As it was, unless another is loose by now.
    if (entry.loose && !deskStore.entries.some((e) => e.loose)) deskStore.loosen(entry);
  };
  toastStore.update(id, 'success', done ? "Done. It's on your Shelf" : 'Back in your Queue', {
    label: 'Undo',
    run: undo,
    also:
      done && page.url.pathname !== SHELF_PATH
        ? { label: 'Show', run: () => void goto(DONE_PATH) }
        : undefined,
  });
}

export function toggleDone(item: FeedDisplayItem): void {
  setDone(item, !isSavedRowArchived(item));
}
