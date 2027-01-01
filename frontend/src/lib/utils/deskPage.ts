// A piece's page as it lies on the Desk at the top of Home: the stretch of its
// text from where it was left. Only that stretch, as six whole articles would
// cost Home more than the rest of it together.
import { markAll, type Drawable } from '$lib/utils/highlightMarks';
import { dressMarks } from '$lib/utils/marginaliaInk';
import { PARAGRAPH_MIN_TEXT, PARAGRAPH_SELECTOR } from '$lib/utils/readerParagraphs';

/** More text than a page on the Desk shows. */
const STRETCH = 2400;

/** More than a whole screen does, on a tablet too. */
const SCREENFUL = 5000;

/** What has no place on a picture of a page: it plays, loads or takes a click. */
const LIVE = 'iframe, video, audio, object, embed, button, input, select, textarea, script, style';

/** A highlight on a page on the Desk. One from an earlier reading is drawn fainter. */
export type DeskHighlight = Drawable & { earlier?: boolean };

/** On the paragraph a piece of a page is placed by (`Leaf`). */
export const PLACE_ATTR = 'data-desk-place';

/** What draws itself only once it's loaded, or not at all in a copy. */
const FRAMED = 'img, iframe, video, audio, object, embed, canvas';

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

function readerParagraphs(body: Element): Element[] {
  return [...body.querySelectorAll(PARAGRAPH_SELECTOR)].filter(
    (el) => (el.textContent?.trim().length ?? 0) >= PARAGRAPH_MIN_TEXT
  );
}

/** The paragraph `length` more text away from `at`: on from it, or back. */
function away(paragraphs: Element[], at: number, length: number, step: 1 | -1): number {
  let i = at;
  for (let shown = 0; paragraphs[i + step]; i += step) {
    // A quote or a list's item has its text counted in what's inside it.
    if (!holdsNext(paragraphs, i)) shown += paragraphs[i].textContent!.length;
    if (shown >= length) break;
  }
  return i;
}

const holdsNext = (paragraphs: Element[], i: number) =>
  !!paragraphs[i + 1] && paragraphs[i].contains(paragraphs[i + 1]);

/** A small table goes whole on a card: its columns are only as wide as all its rows make them. */
function whole(paragraph: Element): Element {
  const table = paragraph.closest('table');
  return table && table.textContent!.length < STRETCH ? table : paragraph;
}

/**
 * A copy of `body` from one paragraph to another, in whatever they're inside.
 * It may start or end further out than asked, where there's a table, or no more
 * paragraphs: what's after the last is never counted as one (`PARAGRAPH_MIN_TEXT`).
 */
function stretch(body: Element, paragraphs: Element[], first: number, last: number, edge = whole) {
  // A range keeps the pictures between paragraphs and whatever they're inside.
  const range = body.ownerDocument.createRange();
  const start = edge(paragraphs[first]);
  if (first === 0) range.setStart(body, 0);
  else range.setStartBefore(start);
  if (last === paragraphs.length - 1) range.setEnd(body, body.childNodes.length);
  else range.setEndAfter(edge(paragraphs[last]));
  const page = body.ownerDocument.createElement('div');
  let content: Node = range.cloneContents();
  // The copy is only what's inside their common parent: put a list's items back
  // in a list.
  for (
    let around = elementOf(range.commonAncestorContainer);
    around && around !== body;
    around = around.parentElement
  ) {
    const wrap = around.cloneNode(false) as HTMLElement;
    wrap.append(content);
    content = wrap;
  }
  page.append(content);
  if (first > 0) countOn(page, body, start);
  // The same ids are in the reader when the piece is open, and links jump to them.
  page.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  return { page, range };
}

/** The numbered lists a copy starts partway through still count from where they were. */
function countOn(page: Element, body: Element, start: Element) {
  const froms: number[] = [];
  for (let el = start; el !== body; el = el.parentElement!) {
    const list = el.parentElement;
    if (!(list instanceof HTMLOListElement)) continue;
    const items = [...list.children].filter((li) => li.tagName === 'LI');
    froms.unshift(list.start + Math.max(0, items.indexOf(el)));
  }
  for (let el = page.firstElementChild; el && froms.length; el = el.firstElementChild) {
    if (el instanceof HTMLOListElement) el.start = froms.shift()!;
  }
}

/**
 * Draws the reader's highlights in `body`, and says where each starts: its share of
 * the way through the text, from 0 to 1. One that isn't in the text has no place.
 */
export function drawHighlights(body: HTMLElement, highlights: readonly DeskHighlight[]): number[] {
  if (highlights.length === 0) return [];
  const starts: Node[] = [];
  markAll(highlights, body, ({ id, earlier }, marks) => {
    if (marks.length === 0) return;
    dressMarks(marks, id);
    for (const mark of marks) {
      // The open reader finds its own marks by this.
      delete mark.dataset.highlightId;
      if (earlier) mark.dataset.reading = 'earlier';
    }
    starts.push(marks[0]);
  });
  const before = new Map<Node, number>();
  let length = 0;
  const walker = body.ownerDocument.createTreeWalker(
    body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) length += node.length;
    else before.set(node, length);
  }
  return starts.map((start) => before.get(start)! / length);
}

/**
 * `body` (already sanitized) from the reader's paragraph `at` on, or null when
 * there's no such paragraph. Paragraphs are counted as the reader counts them, so
 * its saved place means the same one here.
 */
export function pageFrom(body: HTMLElement, at: number): string | null {
  const paragraphs = readerParagraphs(body);
  const first = Math.max(0, at);
  // The text isn't the one the place was counted in: better no page than a wrong one.
  if (first >= paragraphs.length) return null;
  const last = away(paragraphs, first, STRETCH, 1);
  const { page } = stretch(body, paragraphs, first, last, (paragraph) => paragraph);
  page.querySelectorAll(LIVE).forEach((el) => el.remove());
  return page.innerHTML;
}

/**
 * The text either side of the reader's paragraph `at`, a screenful each way, with
 * the paragraph the reader opens at marked: `first`, inside `at` when that only
 * holds others. `fromTop`: nothing of the text comes before.
 */
export function pageAround(
  body: HTMLElement,
  at: number
): { html: string; fromTop: boolean; first: number } | null {
  const paragraphs = readerParagraphs(body);
  if (at >= paragraphs.length) return null;
  let first = at;
  if (at > 0) while (holdsNext(paragraphs, first)) first++;
  paragraphs[first].setAttribute(PLACE_ATTR, '');
  const from = away(paragraphs, first, SCREENFUL, -1);
  const { page } = stretch(body, paragraphs, from, away(paragraphs, first, SCREENFUL, 1));
  // An embed has its room as the reader gives it (SavedReader's `.reader-body iframe`).
  page.querySelectorAll('iframe').forEach((el) => {
    const box = el.ownerDocument.createElement('div');
    box.style.cssText =
      'aspect-ratio:16/9;margin:1rem 0;border-radius:6px;background:var(--color-bg-secondary)';
    el.replaceWith(box);
  });
  page.querySelectorAll(LIVE).forEach((el) => el.remove());
  return { html: page.innerHTML, fromTop: from === 0, first };
}

/**
 * What the open page shows from paragraph `first` to `last`, just as it's drawn,
 * with a little more at either end. What loads or plays keeps the room it takes.
 */
export function pageCopy(
  body: Element,
  paragraphs: Element[],
  first: number,
  last: number
): { html: string; fromTop: boolean } {
  const from = Math.max(0, first - 1);
  paragraphs[first].setAttribute(PLACE_ATTR, '');
  const { page, range } = stretch(
    body,
    paragraphs,
    from,
    Math.min(paragraphs.length - 1, last + 1)
  );
  paragraphs[first].removeAttribute(PLACE_ATTR);
  const drawn = [...body.querySelectorAll<HTMLElement>(FRAMED)].filter((el) =>
    range.intersectsNode(el)
  );
  page.querySelectorAll<HTMLElement>(FRAMED).forEach((copy, i) => keepRoom(copy, drawn[i]));
  // A note open in the text is folded away by the time the piece is back.
  page.querySelectorAll('[data-marginalia]').forEach((el) => el.remove());
  return { html: page.innerHTML, fromTop: from === 0 };
}

function keepRoom(copy: HTMLElement, drawn: HTMLElement | undefined) {
  if (!drawn?.offsetHeight) return;
  const { display, margin, float, verticalAlign } = getComputedStyle(drawn);
  const size = {
    boxSizing: 'border-box',
    width: `${drawn.offsetWidth}px`,
    height: `${drawn.offsetHeight}px`,
  };
  if (copy instanceof HTMLImageElement) {
    copy.loading = 'eager';
    Object.assign(copy.style, size);
    return;
  }
  const box = copy.ownerDocument.createElement('span');
  Object.assign(box.style, size, {
    display: display === 'inline' ? 'inline-block' : display,
    margin,
    float,
    verticalAlign,
    background: 'var(--color-bg-secondary)',
  });
  copy.replaceWith(box);
}
