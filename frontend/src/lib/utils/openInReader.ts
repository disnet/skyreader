// Open another item over the reader that's up, from inside it: a save's "From …"
// line, or a row of an article's "Saved from this" list.
//
// The reader stack (`useReaderStack`) already reopens a level from a history
// entry deeper than its stack (that's how Forward works), so a push one level
// down, with the item's key as `?read=`, opens it with Back to return.
import { pushState, replaceState } from '$app/navigation';
import { page } from '$app/state';
import { readerUrl } from '$lib/utils/readerLink';

// Page reader stacks mounted now (`useReaderStack`, not the search overlay's).
// A page without one (/daily) would take the push and open nothing.
let pageStacks = 0;

/** The two pages open side by side (`ReaderPages`), if there are. */
interface OpenPages {
  /** Whether the reader is in the one opened first. */
  inOlder: () => boolean;
  /** Go to the one `key` is open in. False when neither is. */
  goTo: (key: string) => boolean;
}
let openPages: OpenPages | null = null;

export function provideOpenPages(pages: OpenPages): () => void {
  openPages = pages;
  return () => {
    if (openPages === pages) openPages = null;
  };
}

/** Count a page reader stack in while it's mounted; returns the count-out. */
export function registerPageReaderStack(): () => void {
  pageStacks += 1;
  return () => {
    pageStacks -= 1;
  };
}

/**
 * Push the item with reader key `key` onto the open reader stack. False where
 * there is no page stack to take it (the search overlay keeps its own, and some
 * pages have none), so the caller can open the page another way.
 */
export function openKeyInReader(key: string, fromLink = true): boolean {
  if (page.state.searchOpen || pageStacks === 0) return false;
  const readerPair = fromLink ? 'link' : undefined;
  if (fromLink && openPages?.goTo(key)) return true;
  // In the older of two pages: it opens beside that one, in the other's place.
  if (fromLink && openPages?.inOlder()) return switchKeyInReader(key, readerPair);
  const depth = page.state.readerDepth ?? 0;
  pushState(readerUrl(new URL(location.href), key), {
    ...page.state,
    readerDepth: depth + 1,
    readerPair,
  });
  return true;
}

// Seeded from the clock so a counter restarted by a reload never repeats one
// still sitting in an older history entry's state.
let swaps = Date.now();

/**
 * Put the item with reader key `key` in place of the one that's open, at the
 * same depth: a Desk switch. Replacing, not pushing, so flipping between two
 * pieces doesn't pile up history and Back still closes the reader. False when
 * no reader is open.
 */
export function switchKeyInReader(key: string, readerPair?: 'link' | 'keep'): boolean {
  const depth = page.state.readerDepth ?? 0;
  if (depth === 0) return false;
  swaps += 1;
  replaceState(readerUrl(new URL(location.href), key), {
    ...page.state,
    readerSwap: swaps,
    readerPair,
  });
  return true;
}
