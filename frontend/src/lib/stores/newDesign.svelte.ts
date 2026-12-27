import { browser } from '$app/environment';
import { mobileStore } from '$lib/stores/mediaQuery.svelte';
import { preferences } from '$lib/stores/preferences.svelte';
import { newDesignOffered } from '$lib/utils/newDesign';

/** The new desktop design's switch (Settings › Reading). */
export const newDesign = {
  /** Whether Settings shows the switch here. */
  get offered() {
    return browser && newDesignOffered(location.hostname);
  },
  /** Whether it's on screen now: switched on, and wide enough for the framed shell. */
  get active() {
    return this.offered && preferences.newDesign && !mobileStore.isMobile;
  },
};
