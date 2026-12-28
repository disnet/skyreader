import type { Place } from '$lib/utils/newDesign';

export type BesidePlace = Exclude<Place, 'home'>;

/**
 * The place standing beside the page being read, as a narrow list (the new
 * desktop design). The reader says whether there's room (`offered`), and the bar
 * of places then opens a place here instead of leaving the page for it.
 */
function createBesideStore() {
  let place = $state<BesidePlace | null>(null);
  let offered = $state(false);
  let listUnder = $state(false);

  return {
    get place() {
      return place;
    },
    get offered() {
      return offered;
    },
    offer(to: boolean) {
      offered = to;
    },
    /** The page is open over Feeds as a list. */
    get listUnder() {
      return listUnder;
    },
    setListUnder(to: boolean) {
      listUnder = to;
    },
    open(to: BesidePlace) {
      place = to;
    },
    toggle(to: BesidePlace) {
      place = place === to ? null : to;
    },
    close() {
      place = null;
    },
  };
}

export const besideStore = createBesideStore();
