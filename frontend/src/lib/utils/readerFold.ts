/**
 * The reader's page folded down to its highlights, or to its headings: what
 * lies between them, read off the rendered article
 * (`hooks/useReaderFold.svelte.ts` does the folding, `feed/ReaderFold.svelte`
 * draws it). Nothing here changes the article.
 */

/** The text folded away between two highlights. */
export interface FoldCrease {
  words: number;
  /** The last heading inside it: the section the text after it is in. */
  heading: string;
  pictures: number;
}

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
/** Not the article's words, or not something to run twice. */
const LEFT_OUT =
  'iframe, video, audio, object, embed, script, style, [data-marginalia], .highlight-note-marker, .community-note-marker';

const HAN_KANA_THAI = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

export function countWords(text: string): number {
  // Written without spaces between words, so they have to be found.
  if (HAN_KANA_THAI.test(text) && typeof Intl.Segmenter === 'function') {
    let n = 0;
    for (const part of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
      if (part.isWordLike) n++;
    }
    return n;
  }
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}’'-]*/gu)?.length ?? 0;
}

/** From the end of `after` (or the start) to the start of `before` (or the end). */
export function rangeBetween(root: HTMLElement, after: Node | null, before: Node | null): Range {
  const range = document.createRange();
  range.selectNodeContents(root);
  if (after) range.setStartAfter(after);
  // An end before the start would drag the start back with it.
  if (before && range.comparePoint(before, 0) >= 0) range.setEndBefore(before);
  else if (before) range.collapse(true);
  return range;
}

export function readCrease(root: HTMLElement, range: Range): FoldCrease {
  if (range.collapsed) return { words: 0, heading: '', pictures: 0 };
  let heading = '';
  for (const el of root.querySelectorAll<HTMLElement>(HEADINGS)) {
    // Wholly inside: a highlighted heading is on the page already.
    if (range.comparePoint(el, 0) < 0) continue;
    if (range.comparePoint(el, el.childNodes.length) > 0) break;
    heading = el.textContent?.replace(/\s+/g, ' ').trim() || heading;
  }
  const pictures = [...root.querySelectorAll('img')].filter((el) => range.intersectsNode(el));
  return { words: countWords(range.toString()), heading, pictures: pictures.length };
}

/** A copy of the text in a crease, to open in place. */
export function creaseContent(range: Range): DocumentFragment {
  const copy = range.cloneContents();
  for (const el of copy.querySelectorAll(LEFT_OUT)) el.remove();
  for (const mark of copy.querySelectorAll('mark')) mark.replaceWith(...mark.childNodes);
  for (const el of copy.querySelectorAll('[id]')) el.removeAttribute('id');
  // The rest of a sentence whose end was highlighted starts with its full stop.
  const first = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
  if (first) first.data = first.data.replace(/^[\s.,;:!?…—–”’)\]]+/, '');
  for (const el of [...copy.querySelectorAll(`p, li, blockquote, ${HEADINGS}`)].reverse()) {
    if (!el.textContent?.trim() && !el.querySelector('img, svg, math')) el.remove();
  }
  return copy;
}

/** Of two nodes, the one that ends later in the article. */
export function laterEnd<T extends Node>(a: T | null, b: T): T {
  if (!a) return b;
  if (a.contains(b)) return a;
  if (b.contains(a)) return b;
  return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? b : a;
}

/** How many of `marks` (in reading order) lie from `el` up to `next`. */
export function countWithin(marks: readonly Node[], el: Node, next: Node | null): number {
  const from = (node: Node, mark: Node) =>
    node.contains(mark) ||
    !!(node.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING);
  return marks.filter((mark) => from(el, mark) && !(next && from(next, mark))).length;
}
