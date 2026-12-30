import { goto } from '$app/navigation';
import { searchStore } from '$lib/stores/search.svelte';

/** Goes there in place of search in the history, so Back returns to the page it was opened over. */
export function leaveFor(e: MouseEvent, href: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  if (location.pathname + location.search === href) searchStore.close();
  else void goto(href, { replaceState: true });
}
