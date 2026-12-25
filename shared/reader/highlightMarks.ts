import {
  articleText,
  createSelectorForElement,
  findAllInDOM,
  type TextQuoteSelector,
} from './textSelector';
import { wrapTextRange } from './wrapTextRange';

/** What drawing a highlight needs to know of it. Each app's own type holds more. */
export interface Drawable {
  id: string;
  selector: TextQuoteSelector;
}

/** Lucide's message-circle: the marker after a highlight that has a note. */
export const NOTE_MARKER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></svg>';

export function newHighlightId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
}

/** Wrap `range` in `mark.highlight` elements carrying the highlight's id, in order. */
export function markRange(range: Range, container: HTMLElement, id: string): HTMLElement[] {
  return wrapTextRange(range, container, () => {
    const mark = document.createElement('mark');
    mark.className = 'highlight';
    mark.dataset.highlightId = id;
    return mark;
  });
}

/** Whether two ranges overlap, or one ends where the other starts. */
function touching(a: Range, b: Range): boolean {
  return (
    a.compareBoundaryPoints(Range.END_TO_START, b) <= 0 &&
    a.compareBoundaryPoints(Range.START_TO_END, b) >= 0
  );
}

/**
 * Draw every highlight whose quote is in the text. `drawn` is told each one's marks,
 * empty for a quote that isn't there, before the next is drawn.
 */
export function markAll<T extends Drawable>(
  highlights: readonly T[],
  container: HTMLElement,
  drawn: (highlight: T, marks: HTMLElement[]) => void
) {
  const find = (list: readonly T[]) =>
    findAllInDOM(
      list.map((h) => h.selector),
      container
    );
  // All found in one pass over the text. Drawing one moves text nodes about, which
  // the others' live ranges follow, unless they meet it: those are found again.
  const ranges = find(highlights);
  const meets = ranges.map((range, i) =>
    ranges.slice(0, i).some((earlier) => range && earlier && touching(range, earlier))
  );
  highlights.forEach((highlight, i) => {
    const range = meets[i] ? find([highlight])[0] : ranges[i];
    drawn(highlight, range ? markRange(range, container, highlight.id) : []);
  });
}

/** Take marks out, leaving the text as it was. Remove anything put after them first. */
export function unmark(marks: readonly HTMLElement[]) {
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    mark.replaceWith(...mark.childNodes);
    parent.normalize();
  }
}

/**
 * The highlight that covers exactly this block, if one does. A paragraph can say the
 * same as another ("* * *"), so the quote has to be found here, not only match. When
 * the text around them is the same too, nothing tells them apart, and either will do.
 */
export function highlightOfBlock<T extends Drawable>(
  block: HTMLElement,
  container: HTMLElement,
  highlights: readonly T[]
): T | undefined {
  const text = articleText(block);
  const same = highlights.filter((h) => h.selector.exact === text);
  if (!same.length) return undefined;
  const ranges = findAllInDOM(
    same.map((h) => h.selector),
    container
  );
  const here = same.find((_, i) => ranges[i] && block.contains(ranges[i].startContainer));
  if (here) return here;
  const { prefix, suffix } = createSelectorForElement(block, container);
  return same.find((h) => h.selector.prefix === prefix && h.selector.suffix === suffix);
}
