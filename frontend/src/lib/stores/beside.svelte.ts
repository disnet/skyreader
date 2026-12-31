import type { Place } from '$lib/utils/newDesign';

export type BesidePlace = Exclude<Place, 'home'>;
export type ShelfSide = 'collections' | 'highlights';

/**
 * The place standing beside the page being read, as a narrow list (the new
 * desktop design). The reader says whether there's room (`offered`), and the bar
 * of places then opens a place here instead of leaving the page for it.
 */
function createBesideStore() {
  let place = $state<BesidePlace | null>(null);
  let shelfSide = $state<ShelfSide>('collections');
  let offered = $state(false);
  let leaveFull: (() => void) | null = null;
  let listUnder = $state(false);

  return {
    get place() {
      return place;
    },
    get offered() {
      return offered;
    },
    /** `whenFull` leaves full screen, where there's room but no bar to open one from. */
    offer(to: boolean, whenFull: (() => void) | null = null) {
      offered = to;
      leaveFull = whenFull;
    },
    /** For a key, which works in full screen too. Whether there's room for a place now. */
    makeRoom() {
      leaveFull?.();
      return offered || leaveFull !== null;
    },
    /** The page is open over Feeds as a list. */
    get listUnder() {
      return listUnder;
    },
    setListUnder(to: boolean) {
      listUnder = to;
    },
    /** Which side of the Shelf its list shows. Its collections, each time it opens. */
    get shelfSide() {
      return shelfSide;
    },
    showShelf(side: ShelfSide) {
      shelfSide = side;
    },
    open(to: BesidePlace) {
      shelfSide = 'collections';
      place = to;
    },
    toggle(to: BesidePlace) {
      shelfSide = 'collections';
      place = place === to ? null : to;
    },
    close() {
      place = null;
    },
  };
}

export const besideStore = createBesideStore();
