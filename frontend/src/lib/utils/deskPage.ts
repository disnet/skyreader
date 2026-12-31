// A piece's page as it lies on the Desk at the top of Home: the stretch of its
// text from where it was left. Only that stretch, as six whole articles would
// cost Home more than the rest of it together.
import { PARAGRAPH_MIN_TEXT, PARAGRAPH_SELECTOR } from '$lib/utils/readerParagraphs';

/** More text than a page on the Desk shows. */
const STRETCH = 2400;

/** What has no place on a picture of a page: it plays, loads or takes a click. */
const LIVE = 'iframe, video, audio, object, embed, button, input, select, textarea, script, style';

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

/** The last paragraph of `STRETCH` more text from `first` on. */
function stretchEnd(paragraphs: Element[], first: number): number {
  let last = first;
  for (let shown = 0; last < paragraphs.length - 1; last++) {
    shown += paragraphs[last].textContent!.length;
    if (shown >= STRETCH) break;
  }
  return last;
}

/** A small table goes whole: its columns are only as wide as all its rows make them. */
function whole(paragraph: Element): Element {
  const table = paragraph.closest('table');
  return table && table.textContent!.length < STRETCH ? table : paragraph;
}

/** A copy of `body` from one paragraph to another, in whatever they're inside. */
function stretch(body: Element, paragraphs: Element[], first: number, last: number) {
  // A range keeps the pictures between paragraphs and whatever they're inside.
  const range = body.ownerDocument.createRange();
  const start = whole(paragraphs[first]);
  if (first === 0) range.setStart(body, 0);
  else range.setStartBefore(start);
  range.setEndAfter(whole(paragraphs[last]));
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
 * `html` (already sanitized) from the reader's paragraph `at` on, or null when
 * there's no such paragraph. Paragraphs are counted as the reader counts them, so
 * its saved place means the same one here.
 */
export function pageFrom(html: string, at: number): string | null {
  const page = pageAt(html, Math.max(0, at), false)?.page;
  page?.querySelector(`[${PLACE_ATTR}]`)?.removeAttribute(PLACE_ATTR);
  return page?.innerHTML ?? null;
}

/**
 * As `pageFrom`, with as much again before it when `above`, and the paragraph marked
 * with `PLACE_ATTR`. `fromTop`: nothing of the text comes before the copy.
 */
export function pageAt(
  html: string,
  at: number,
  above: boolean
): { page: HTMLElement; fromTop: boolean } | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const paragraphs = readerParagraphs(body);
  // The text isn't the one the place was counted in: better no page than a wrong one.
  if (at >= paragraphs.length) return null;
  let first = at;
  for (let shown = 0; above && first > 0 && shown < STRETCH; first--) {
    shown += paragraphs[first - 1].textContent!.length;
  }
  paragraphs[at].setAttribute(PLACE_ATTR, '');
  const { page } = stretch(body, paragraphs, first, stretchEnd(paragraphs, at));
  page.querySelectorAll(LIVE).forEach((el) => el.remove());
  return { page, fromTop: first === 0 };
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
