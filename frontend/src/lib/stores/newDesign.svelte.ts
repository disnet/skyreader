import { browser } from '$app/environment';
import { mobileStore } from '$lib/stores/mediaQuery.svelte';
import { preferences } from '$lib/stores/preferences.svelte';

/** The new design's switch (Settings › Reading). */
export const newDesign = {
  /** Its look: the ground, the places, and what a page is made of. Phones too. */
  get on() {
    return browser && preferences.newDesign;
  },
  /** Its wide layout as well: the bar at the top, and reading beside notes and spines. */
  get active() {
    return this.on && !mobileStore.isMobile;
  },
};
