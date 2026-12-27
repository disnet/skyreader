// The new desktop design (docs/plans/NEW_DESKTOP_DESIGN.md): where its switch is
// offered, and which place of the top bar a page belongs to.
import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

/**
 * Whether this host offers the switch. Not production yet: the design isn't
 * itself until pages open on the ground, so until then it's for staging and
 * local dev.
 */
export function newDesignOffered(hostname: string): boolean {
  return hostname !== 'skyreader.app' && hostname !== 'www.skyreader.app';
}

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
