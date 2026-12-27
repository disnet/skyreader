import { untrack } from 'svelte';
import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
import { IDLE_MS } from '$lib/utils/lastVisit';

/**
 * Looking at Feeds is the visit: on arrival, whenever it comes back into view,
 * and every minute while someone is using it (a window left open overnight
 * isn't being looked at), so coming back after a while counts what's new from
 * where this visit ended. The first touch is made at once, before the page
 * first paints, so nothing jumps into place.
 *
 * Call during a component's setup. `active` says whether Feeds is what it shows.
 */
export function useFeedsVisit(active: () => boolean) {
  let tracking = $derived(active());
  if (untrack(() => tracking)) feedsVisitStore.arrive();
  let lastInput = Date.now();
  $effect(() => {
    if (!tracking) return;
    const visible = () => document.visibilityState === 'visible';
    const touch = () => untrack(() => feedsVisitStore.touch());
    const onInput = () => {
      const idle = Date.now() - lastInput >= IDLE_MS;
      lastInput = Date.now();
      // Back at an idle window: another device may have looked meanwhile, and
      // this is a look, so hear about it and count it now, not at the next tick.
      if (idle && visible()) void feedsVisitStore.pull().then(touch);
    };
    const tickActive = () => {
      if (visible() && Date.now() - lastInput < IDLE_MS) touch();
    };
    const onVisibility = () => {
      if (visible()) {
        lastInput = Date.now();
        // Another device may have looked meanwhile: hear about it first.
        void feedsVisitStore.pull().then(touch);
      } else {
        endVisit();
      }
    };
    // The end of a visit: counted as a look only if someone was using it.
    const endVisit = () =>
      untrack(() =>
        Date.now() - lastInput < IDLE_MS
          ? feedsVisitStore.touch(Date.now(), true)
          : feedsVisitStore.flush()
      );
    lastInput = Date.now();
    // Arriving from a channel or a source, where this list stayed mounted.
    untrack(() => feedsVisitStore.arrive());
    const timer = setInterval(tickActive, 60_000);
    const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;
    // Capture: the list scrolls in its own element, and scroll doesn't bubble.
    for (const type of inputs)
      window.addEventListener(type, onInput, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      // Leaving Feeds is the end of the visit.
      if (visible()) endVisit();
      clearInterval(timer);
      for (const type of inputs) window.removeEventListener(type, onInput, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
}
