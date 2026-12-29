// The new design (docs/plans/NEW_DESKTOP_DESIGN.md): which place of the bar a page belongs to.
import type { IconName } from '$lib/components/Icon.svelte';
import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

export type Place = 'home' | 'feeds' | 'queue' | 'shelf' | 'highlights';

export const PLACES: { place: Place; label: string; href: string; icon: IconName }[] = [
  { place: 'home', label: 'Home', href: '/home', icon: 'home' },
  { place: 'feeds', label: 'Feeds', href: FEEDS_PATH, icon: 'rss' },
  { place: 'queue', label: 'Queue', href: SAVED_PATH, icon: 'inbox' },
  { place: 'shelf', label: 'Shelf', href: SHELF_PATH, icon: 'shelf' },
  { place: 'highlights', label: 'Highlights', href: '/highlights', icon: 'highlighter' },
];

/** The place a page belongs to, or null for one the bar doesn't list (Settings, Rooms, …). */
export function placeFor(url: URL): Place | null {
  switch (url.pathname) {
    case '/home':
      return 'home';
    case FEEDS_PATH:
      return 'feeds';
    case SAVED_PATH:
      // A channel of saves opens under /saved, but channels are listed in Feeds.
      return url.searchParams.has('view') ? 'feeds' : 'queue';
    case SHELF_PATH:
      return 'shelf';
    case '/highlights':
    case '/highlights/review':
      return 'highlights';
    default:
      return null;
  }
}
