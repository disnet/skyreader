// The new desktop design (docs/plans/NEW_DESKTOP_DESIGN.md): which place of the top bar a page belongs to.
import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

export type Place = 'home' | 'feeds' | 'queue' | 'shelf' | 'highlights';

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
