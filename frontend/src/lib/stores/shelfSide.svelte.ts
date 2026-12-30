import { browser } from '$app/environment';
import { SHELF_PATH } from '$lib/utils/viewNav';

export type ShelfSide = 'collections' | 'highlights';

const STORAGE_KEY = 'skyreader-shelf-side';

export const SHELF_SIDES: { side: ShelfSide; label: string; href: string }[] = [
  { side: 'collections', label: 'Collections', href: SHELF_PATH },
  { side: 'highlights', label: 'Highlights', href: '/highlights' },
];

/** Which side of the Shelf this device was left on (the new design), where the bar opens it. */
function createShelfSide() {
  let side = $state<ShelfSide>('collections');
  try {
    if (browser && localStorage.getItem(STORAGE_KEY) === 'highlights') side = 'highlights';
  } catch {
    // No storage: it opens on its collections.
  }

  return {
    get side() {
      return side;
    },
    get href() {
      return SHELF_SIDES.find((s) => s.side === side)!.href;
    },
    set(to: ShelfSide) {
      side = to;
      try {
        localStorage.setItem(STORAGE_KEY, to);
      } catch {
        // Remembered for this tab only.
      }
    },
  };
}

export const shelfSide = createShelfSide();
