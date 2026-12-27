import { MARGINALIA_ATTR, passageText } from '../../shared/reader/textSelector';
import type { ReaderEvent } from './messages';

interface OutlineParams {
  content: HTMLElement;
  /** Each highlight's marks, by its id. */
  highlights: () => Array<{ id: string; marks: HTMLElement[] }>;
  /** Where something starts on the screen. */
  screenTop: (element: Element) => number;
  /** Where on the screen the reading is. */
  readingLine: () => number;
}

/**
 * The article folded down to its highlights or its headings, for the app to draw: what each
 * says and where it is on the screen, and the text folded away between highlights.
 */
export function createOutline({ content, highlights, screenTop, readingLine }: OutlineParams) {
  const isBefore = (a: Node, b: Node) =>
    !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const endsBefore = (a: Node, b: Node) => isBefore(a, b) && !a.contains(b);

  /** Marks of overlapping highlights lie one in the other, either way round. */
  const endsLater = (a: Node, b: Node) => {
    const [end, other] = [document.createRange(), document.createRange()];
    end.setStartAfter(a);
    other.setStartAfter(b);
    return end.compareBoundaryPoints(Range.START_TO_START, other) > 0;
  };

  const inOrder = () =>
    highlights()
      .filter(({ marks }) => marks.length)
      .sort((a, b) => (isBefore(a.marks[0], b.marks[0]) ? -1 : 1));

  const headings = () =>
    [...content.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(
      (heading) => heading.textContent?.trim() && !heading.closest(`[${MARGINALIA_ATTR}]`)
    );

  /** What's from the end of one to the start of the next, a line per block. */
  function between(from: Element | null, to: Element | null): string[] {
    const range = document.createRange();
    range.selectNodeContents(content);
    if (from) range.setStartAfter(from);
    // One can start inside the one before it.
    if (to) {
      if (from && !endsBefore(from, to)) return [];
      range.setEndBefore(to);
    }
    // The full stop after a highlight isn't text left out.
    const lines = passageText(range).split('\n');
    // The list item was begun before the highlight.
    if (from?.closest('li')) lines[0] = lines[0].replace(/^\s*(•|\d+\.)\s*/, '');
    return lines
      .map((line, i) => (i === 0 && from ? line.replace(/^[\s.,:;!?)\]”’"']+/, '') : line).trim())
      .filter((line) => /[\p{L}\p{N}]/u.test(line));
  }

  function read(): Extract<ReaderEvent, { type: 'outline' }> {
    const marked = inOrder();
    // The one that ends last so far: a short one can lie inside a long one.
    let last: HTMLElement | null = null;
    const outlined = marked.map(({ id, marks }) => {
      const before = between(last, marks[0]);
      const end = marks.at(-1)!;
      if (!last || endsLater(end, last)) last = end;
      return { id, y: screenTop(marks[0]), before };
    });
    const titles = headings();
    const line = readingLine();
    const here = titles.findLastIndex((title) => screenTop(title) <= line);
    return {
      type: 'outline',
      highlights: outlined,
      after: last ? between(last, null) : [],
      headings: titles.map((title, i) => {
        const next = titles[i + 1];
        const count = marked.filter(
          ({ marks: [start] }) => isBefore(title, start) && (!next || isBefore(start, next))
        ).length;
        const text = title.textContent!.replace(/\s+/g, ' ').trim();
        return { text, y: screenTop(title), highlights: count, isHere: i === here };
      }),
    };
  }

  return {
    read,
    headings,
    highlight: (id: string) => highlights().find((it) => it.id === id)?.marks[0],
    /** Where each now is on the screen, as `read` lists them. */
    tops: () => ({
      highlights: inOrder().map(({ marks }) => screenTop(marks[0])),
      headings: headings().map(screenTop),
    }),
  };
}
