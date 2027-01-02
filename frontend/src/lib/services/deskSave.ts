import { isWelcomeKey } from '$lib/content/welcome';
import { deskItem } from '$lib/services/deskPageText';
import { saveBehind } from '$lib/stores/feedView.svelte';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import type { DeskEntry } from '$lib/utils/desk';
import { toggleItemSave } from '$lib/utils/readerSave';

/**
 * Save the piece just pinned to the Desk, if it isn't yet: only a save is on the
 * reader's other devices. `asked`: they pressed Pin. Going on from it, minimizing it
 * or Undo pins it too, but that much doesn't make anything public.
 */
export async function savePinned(
  entry: DeskEntry,
  asked: boolean,
  stillPinned: () => boolean
): Promise<void> {
  const item = isWelcomeKey(entry.key) ? null : deskItem(entry.key);
  if (!item || item.type === 'saved') return;
  if (!asked) {
    if (syncStore.isOnline) await saveBackingStore.loadIfOld();
    // Not known to be private counts as public.
    if (saveBackingStore.backing?.provider !== 'skyreader') return;
  }
  if (stillPinned() && !saveBehind(item)) await toggleItemSave(item);
}
