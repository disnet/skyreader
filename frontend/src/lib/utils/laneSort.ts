// The orders one of Home's lanes can be put in, and putting it in one.

import type { SavedItem } from '$lib/types';
import { compareSavedNewestFirst } from './savedPile';

/** `own` is the order the reader gave a collection. */
export type LaneSort = 'own' | 'newest' | 'oldest' | 'shortest' | 'longest';

export const LANE_SORT_LABEL: Record<LaneSort, string> = {
  own: 'Collection order',
  newest: 'Newest first',
  oldest: 'Oldest first',
  shortest: 'Shortest first',
  longest: 'Longest first',
};

/** The first is what a lane opens on. Recently saved only holds the newest, so
 *  the oldest of them would say little. */
export const RECENT_SORTS: readonly LaneSort[] = ['newest', 'shortest', 'longest'];
export const COLLECTION_SORTS: readonly LaneSort[] = [
  'own',
  'newest',
  'oldest',
  'shortest',
  'longest',
];

/** Saves of unknown length come last by either length. */
export function sortLane(saves: SavedItem[], sort: LaneSort): SavedItem[] {
  switch (sort) {
    case 'own':
      return saves;
    case 'newest':
      return [...saves].sort(compareSavedNewestFirst);
    case 'oldest':
      return [...saves].sort((a, b) => compareSavedNewestFirst(b, a));
    case 'shortest':
      return [...saves].sort((a, b) => (a.wordCount || Infinity) - (b.wordCount || Infinity) || 0);
    case 'longest':
      return [...saves].sort((a, b) => (b.wordCount || 0) - (a.wordCount || 0));
  }
}
