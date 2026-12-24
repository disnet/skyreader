import type { PageTarget } from '../../shared/reader/paginator';
import { firstVisibleTextPoint } from '../../shared/reader/paginatedSelection';
import { articleTextWalker } from '../../shared/reader/textSelector';
import type { ReaderPlace } from './messages';

// The web app's reading progress counts the same blocks (useParagraphTracking), so
// a paragraph number means the same one in both.
const BLOCK_SELECTORS = 'p, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, li';
const MIN_TEXT_LENGTH = 20;

function characterRect(node: Text, offset: number): DOMRect {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, node.length));
  return range.getBoundingClientRect();
}

/** The last character with ink in `block`. */
function lastCharacterRect(block: HTMLElement): DOMRect {
  const walker = articleTextWalker(block);
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (/\S/.test(node.textContent ?? '')) last = node as Text;
  }
  return last ? characterRect(last, last.data.trimEnd().length - 1) : block.getBoundingClientRect();
}

export function createPlaces(content: HTMLElement) {
  let blocks: HTMLElement[] = [];
  // Blocks with no other listed block inside: these follow one another on the page,
  // which is what lets `at` search them by halves. Kept as indexes into `blocks`.
  let leaves: number[] = [];

  function index() {
    blocks = Array.from(content.querySelectorAll<HTMLElement>(BLOCK_SELECTORS)).filter(
      (el) => (el.textContent?.trim().length ?? 0) >= MIN_TEXT_LENGTH
    );
    leaves = [];
    blocks.forEach((block, i) => {
      const next = blocks[i + 1];
      if (!next || !block.contains(next)) leaves.push(i);
    });
  }

  /** Where the text first shown in `window` is. `isBefore`: a rect ends before it. */
  function at(window: DOMRect, isBefore: (rect: DOMRect) => boolean): ReaderPlace | null {
    if (!leaves.length) return null;
    let low = 0;
    let high = leaves.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (isBefore(lastCharacterRect(blocks[leaves[mid]]))) low = mid + 1;
      else high = mid;
    }
    const paragraph = leaves[low];
    const place = { paragraph, offset: 0, total: blocks.length };
    const block = blocks[paragraph];
    const point = firstVisibleTextPoint(block, window);
    if (!point) return place;
    const walker = articleTextWalker(block);
    let offset = 0;
    for (let node = walker.nextNode(); node && node !== point.node; node = walker.nextNode()) {
      offset += (node as Text).length;
    }
    // The point sits just after the first visible character; the place is that one.
    return { ...place, offset: offset + point.offset - 1 };
  }

  /**
   * A place as something to turn or scroll to. Its position is looked up each time,
   * since drawing a highlight replaces the text nodes it would otherwise hold.
   */
  function target(place: ReaderPlace): PageTarget | null {
    // A copy of the article with a different number of paragraphs (it was updated,
    // or another app counted it): land the same share of the way through.
    const matches = place.total === blocks.length;
    const paragraph = matches
      ? place.paragraph
      : Math.round((place.paragraph / Math.max(1, place.total)) * blocks.length);
    const block = blocks[Math.max(0, Math.min(blocks.length - 1, paragraph))];
    if (!block) return null;
    return {
      get isConnected() {
        return block.isConnected;
      },
      getBoundingClientRect() {
        let left = matches ? place.offset : 0;
        const walker = articleTextWalker(block);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node as Text;
          if (left < text.length) {
            // Whitespace has no box of its own at the edge of a line.
            const ink = text.data.slice(left).search(/\S/);
            if (ink >= 0) return characterRect(text, left + ink);
            left = 0;
          } else left -= text.length;
        }
        return block.getBoundingClientRect();
      },
    };
  }

  return { index, at, target };
}
