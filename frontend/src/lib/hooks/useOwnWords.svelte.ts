import { laneOpening } from '$lib/components/feed/homeLane';
import { savesStore } from '$lib/stores/saves.svelte';
import { htmlToText } from '$lib/utils/htmlToText';

/** A save's first words from its text, for a tile with no picture or description
 *  to show. `wanted` gives the save while they're needed, else null. */
export function useOwnWords(wanted: () => { rkey: string; title: string } | null) {
  let found = $state<{ rkey: string; words?: string } | null>(null);
  let rkey = $derived(wanted()?.rkey);
  let title = $derived(wanted()?.title ?? '');
  $effect(() => {
    if (!rkey) return;
    const save = rkey;
    const about = title;
    let left = false;
    void savesStore
      .getContent(save, { fromList: true })
      .then((body) => {
        if (!left) found = { rkey: save, words: laneOpening(htmlToText(body ?? ''), about) };
      })
      .catch(() => {});
    return () => (left = true);
  });
  return {
    get words() {
      return found && found.rkey === rkey ? found.words : undefined;
    },
  };
}
