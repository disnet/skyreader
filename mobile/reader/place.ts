import type { PageTarget } from '../../shared/reader/paginator';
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

/**
 * Places in the article's text. A place is a paragraph and a distance from its start,
 * which runs on past its end through whatever isn't counted as a paragraph (a table, a
 * run of short lines), and back before the first one.
 */
export function createPlaces(content: HTMLElement) {
  // Where each counted paragraph starts in the article's text. Drawing a highlight
  // splits text nodes but leaves the text, and so these, as they were.
  let starts: number[] = [];

  function index() {
    const blocks = Array.from(content.querySelectorAll<HTMLElement>(BLOCK_SELECTORS)).filter(
      (el) => (el.textContent?.trim().length ?? 0) >= MIN_TEXT_LENGTH
    );
    // An article with none is one paragraph.
    if (!blocks.length) blocks.push(content);
    starts = [];
    let length = 0;
    const walker = articleTextWalker(content);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      while (starts.length < blocks.length && blocks[starts.length].contains(node)) {
        starts.push(length);
      }
      length += (node as Text).length;
    }
  }

  /** Every text node with ink, and where it starts. */
  function texts(): Array<{ node: Text; start: number }> {
    const list = [];
    let start = 0;
    const walker = articleTextWalker(content);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      if (/\S/.test(text.data)) list.push({ node: text, start });
      start += text.length;
    }
    return list;
  }

  /** The first text not `isBefore` where the reader is looking, or null past the end. */
  function at(isBefore: (rect: DOMRect) => boolean): ReaderPlace | null {
    const list = texts();
    // Text runs one way down the page, so both searches can go by halves.
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const { node } = list[mid];
      if (isBefore(characterRect(node, node.data.trimEnd().length - 1))) low = mid + 1;
      else high = mid;
    }
    if (low === list.length) return null;
    const { node, start } = list[low];
    let from = 0;
    let to = node.data.trimEnd().length - 1;
    while (from < to) {
      const mid = (from + to) >> 1;
      // A space at the end of a line has no box of its own, so ask the next letter.
      const ink = mid + node.data.slice(mid).search(/\S/);
      if (isBefore(characterRect(node, ink))) from = ink + 1;
      else to = mid;
    }
    return placeOf(start + from);
  }

  /** A distance from the start of the article's text, as a place. */
  function placeOf(position: number): ReaderPlace {
    const paragraph = Math.max(
      0,
      starts.findLastIndex((s) => s <= position)
    );
    return { paragraph, offset: position - starts[paragraph], total: starts.length };
  }

  /**
   * A place as something to turn or scroll to. Looked up each time, since drawing a
   * highlight replaces the text nodes it would otherwise hold.
   */
  function target(place: ReaderPlace): PageTarget {
    // A copy of the article with a different number of paragraphs (it was updated,
    // or another app counted it): land the same share of the way through.
    const matches = place.total === starts.length;
    const paragraph = matches
      ? place.paragraph
      : Math.round((place.paragraph / Math.max(1, place.total)) * starts.length);
    const start = starts[Math.max(0, Math.min(starts.length - 1, paragraph))] ?? 0;
    const position = start + (matches ? place.offset : 0);
    return {
      isConnected: true,
      getBoundingClientRect() {
        const list = texts();
        const { node, start } =
          list.find((t) => t.start + t.node.data.trimEnd().length > position) ?? list.at(-1) ?? {};
        if (!node || start === undefined) return content.getBoundingClientRect();
        const from = Math.max(0, Math.min(node.length - 1, position - start));
        const ink = node.data.slice(from).search(/\S/);
        return characterRect(node, from + Math.max(0, ink));
      },
    };
  }

  return { index, at, target, placeOf };
}
