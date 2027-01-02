import { isWelcomeKey } from '$lib/content/welcome';
import { deskItem } from '$lib/services/deskPageText';
import { isPublicSave } from '$lib/services/publicSave';
import { itemUrl, saveBehind } from '$lib/stores/feedView.svelte';
import type { DeskEntry } from '$lib/utils/desk';
import { toggleItemSave } from '$lib/utils/readerSave';

/**
 * Save the piece just pinned to the Desk, if it isn't yet: only a save is on the
 * reader's other devices. `asked` is false when it was pinned by going on from it, not
 * by the reader's own hand: that much doesn't make anything public.
 */
export async function savePinned(
  entry: DeskEntry,
  asked: boolean,
  stillPinned: () => boolean
): Promise<void> {
  const item = isWelcomeKey(entry.key) ? null : deskItem(entry.key);
  if (!item || item.type === 'saved') return;
  if (!asked && (await isPublicSave(itemUrl(item) ?? undefined))) return;
  if (stillPinned() && !saveBehind(item)) await toggleItemSave(item);
}
