import { savedCoverUrl } from '$lib/services/api';
import type { SavedItem } from '$lib/types';

/** The Shelf's two views that aren't collections of the reader's own (`?collection=`). */
export const EVERYTHING = 'everything';
/** Put on the Shelf by hand, when it held only what was put there, and in no collection. */
export const KEPT = 'kept';

/** What shows in a pile: up to three, the top one first, those with a picture before the rest. */
export function pileCovers(items: SavedItem[]): SavedItem[] {
  const pictured: SavedItem[] = [];
  const plain: SavedItem[] = [];
  for (const save of items) {
    if (pictured.length === 3) break;
    if (savedCoverUrl(save)) pictured.push(save);
    else if (plain.length < 3) plain.push(save);
  }
  return [...pictured, ...plain].slice(0, 3);
}

/** A cover's name while a pile spreads into the page, or gathers again. */
export function coverName(rkey: string): string {
  return `cover-${rkey.replace(/[^\w-]/g, '-')}`;
}
