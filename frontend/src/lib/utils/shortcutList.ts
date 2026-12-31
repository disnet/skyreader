// The new design's shortcuts as `?` lists them: what works on this page first. The keys
// themselves are registered in AppShell, useFeedKeyboardShortcuts, usePieceKeys, SavedReader and
// HighlightReview, so a change to one is a change here (and to the help page).
import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

export interface ShortcutRow {
  /** Pressed one after the other, or either of them (`or`). */
  keys: string[];
  or?: boolean;
  does: string;
}

export interface ShortcutSection {
  title: string;
  rows: ShortcutRow[];
}

type Page = 'reader' | 'sites' | 'feeds' | 'queue' | 'cards' | 'highlights' | 'lookBack';

/** What the reader is looking at, when it has keys of its own. */
export function shortcutPage(url: URL, reading: boolean, bySite: boolean): Page | null {
  if (reading) return 'reader';
  if (url.pathname === '/highlights/review') return 'lookBack';
  if (url.pathname === '/highlights') return 'highlights';
  if (url.pathname === '/home' || url.pathname === SHELF_PATH) return 'cards';
  // A channel of saves works as the Queue does.
  if (url.pathname === SAVED_PATH) return 'queue';
  return url.pathname === FEEDS_PATH ? (bySite ? 'sites' : 'feeds') : null;
}

const row = (keys: string, does: string): ShortcutRow => ({ keys: keys.split(' '), does });
const either = (keys: string, does: string): ShortcutRow => ({ ...row(keys, does), or: true });

/** Two columns to see at once, this page's keys beside the ones that work anywhere, and
 *  under them the other pages'. */
export function shortcutSections(
  page: Page | null,
  { linkblog }: { linkblog: boolean }
): { columns: ShortcutSection[][]; others: ShortcutSection[] } {
  const share = linkblog ? [row('S', 'Share to your linkblog, or unshare')] : [];
  const tabs = either('[ ]', 'The tab to the left or right');

  const pages: Record<Page, ShortcutSection> = {
    reader: {
      title: 'In the reader',
      rows: [
        either('j k', 'Next or previous paragraph'),
        either('[ ]', 'The piece to the left or right on your Desk'),
        row('`', 'Back to the piece open before this one'),
        row('p', 'Pin it to your Desk, or unpin it'),
        row('-', 'Minimize it'),
        row('f', 'Full screen'),
        row('s', 'Save'),
        row('e', 'Done, or back in the Queue'),
        row('l', 'Add it to a collection'),
        row('t', 'Tag'),
        row('o', 'Open the original'),
        row('m', 'Mark a post read or unread'),
        row('h', 'Highlight what’s selected, or the paragraph'),
        either('e E', 'With text selected: more of it, or less'),
        row('c', 'Contents'),
        row('H', 'Its highlights'),
        either('+ _', 'Larger or smaller text, or zoom in a PDF'),
        row(')', 'Text size, or PDF zoom, as it was'),
      ],
    },
    sites: {
      title: 'In Feeds, by site',
      rows: [
        either('j k', 'Next or previous post'),
        row('Enter', 'Open it'),
        row('s', 'Save'),
        row('o', 'Open the original'),
        tabs,
      ],
    },
    feeds: {
      title: 'In Feeds, as a list',
      rows: [
        either('j k', 'Next or previous post'),
        row('Enter', 'Expand it, or close it'),
        row('f', 'Open it in the reader'),
        row('s', 'Save'),
        row('m', 'Mark it read or unread'),
        row('t', 'Tag'),
        row('o', 'Open the original'),
        row('h', 'Highlight the paragraph'),
        row('F', 'Fetch the full article'),
        ...share,
        row('A', 'Mark everything in this feed read'),
        row('u', 'Only unread, or everything'),
        tabs,
      ],
    },
    queue: {
      title: 'In the Queue',
      rows: [
        either('j k', 'Next or previous piece'),
        row('Enter', 'Open it'),
        row('e', 'Done'),
        row('t', 'Tag'),
        row('o', 'Open the original'),
        either('[ ]', 'In a channel, the tab to the left or right'),
      ],
    },
    cards: {
      title: 'On Home and the Shelf',
      rows: [
        either('j k', 'Next or previous piece, or collection'),
        row('Enter', 'Open it'),
        row('e', 'Done with a save, or back in the Queue'),
        row('p', 'Pin it to your Desk, or unpin it'),
        row('o', 'Open the original'),
      ],
    },
    highlights: {
      title: 'In Highlights',
      rows: [either('j k', 'Next or previous highlight'), row('Enter', 'Open the article there')],
    },
    lookBack: {
      title: 'In Look back',
      rows: [
        either('→ ←', 'Next or previous highlight'),
        row('n', 'Write a note'),
        row('o', 'Open the article'),
      ],
    },
  };

  const [places, anywhere]: ShortcutSection[] = [
    {
      title: 'Go to a place',
      rows: [
        row('g h', 'Home'),
        row('g f', 'Feeds'),
        row('g q', 'Queue'),
        row('g s', 'Shelf'),
        row('g H', 'Highlights'),
        row('g r', 'Look back'),
        ...(linkblog ? [row('g l', 'Linkblog')] : []),
        row('g d', 'Discover'),
        row('g m', 'Manage Sources'),
        row('g ,', 'Settings'),
      ],
    },
    {
      title: 'Anywhere',
      rows: [
        row('/', 'Search'),
        row('a', 'Add a site, or save a link'),
        row('?', 'This list'),
        row('Esc', 'Close, or go back'),
      ],
    },
  ];

  const others = (Object.keys(pages) as Page[]).filter((p) => p !== page).map((p) => pages[p]);
  return {
    columns: page ? [[pages[page]], [places, anywhere]] : [[places], [anywhere]],
    others,
  };
}
