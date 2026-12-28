import { browser } from '$app/environment';
import { mobileStore } from '$lib/stores/mediaQuery.svelte';
import { preferences } from '$lib/stores/preferences.svelte';

/** The new desktop design's switch (Settings › Reading). */
export const newDesign = {
  /** Whether it's on screen now: switched on, and wide enough for the framed shell. */
  get active() {
    return browser && preferences.newDesign && !mobileStore.isMobile;
  },
};
