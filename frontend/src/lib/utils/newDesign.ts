// The new design (docs/plans/NEW_DESKTOP_DESIGN.md): which place of the bar a page belongs to.
import type { IconName } from '$lib/components/Icon.svelte';
import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

export type Place = 'home' | 'feeds' | 'queue' | 'shelf';

/** `key` opens it after `g`. */
export const PLACES: { place: Place; label: string; href: string; icon: IconName; key: string }[] =
  [
    { place: 'home', label: 'Home', href: '/home', icon: 'home', key: 'h' },
    { place: 'feeds', label: 'Feeds', href: FEEDS_PATH, icon: 'rss', key: 'f' },
    { place: 'queue', label: 'Queue', href: SAVED_PATH, icon: 'inbox', key: 'q' },
    { place: 'shelf', label: 'Shelf', href: SHELF_PATH, icon: 'shelf', key: 's' },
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
    // Highlights are the Shelf's other side (ShelfSwitch).
    case SHELF_PATH:
    case '/highlights':
    case '/highlights/review':
      return 'shelf';
    default:
      return null;
  }
}
