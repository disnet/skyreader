import { articleText, findAllInDOM, type TextQuoteSelector } from './textSelector';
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
  // the others' live ranges follow, unless they overlap it: those are found again.
  const ranges = find(highlights);
  const quotes = ranges.map((range) => range?.toString());
  highlights.forEach((highlight, i) => {
    const intact = ranges[i]?.toString() === quotes[i];
    const range = intact ? ranges[i] : find([highlight])[0];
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
 * same as another ("* * *"), so the quote has to be found here, not only match.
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
  return same.find((_, i) => ranges[i] && block.contains(ranges[i].startContainer));
}
