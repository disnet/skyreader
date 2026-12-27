// A piece's page as it lies on the Desk at the top of Home: the stretch of its
// text from where it was left. Only that stretch, as six whole articles would
// cost Home more than the rest of it together.
import { PARAGRAPH_MIN_TEXT, PARAGRAPH_SELECTOR } from '$lib/utils/readerParagraphs';

/** More text than a page on the Desk shows. */
const STRETCH = 2400;

/** What has no place on a picture of a page: it plays, loads or takes a click. */
const LIVE = 'iframe, video, audio, object, embed, button, input, select, textarea, script, style';

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

/**
 * `html` (already sanitized) from the reader's paragraph `at` on, or null when
 * there's no such paragraph. Paragraphs are counted as the reader counts them, so
 * its saved place means the same one here.
 */
export function pageFrom(html: string, at: number): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const paragraphs = [...doc.body.querySelectorAll(PARAGRAPH_SELECTOR)].filter(
    (el) => (el.textContent?.trim().length ?? 0) >= PARAGRAPH_MIN_TEXT
  );
  const first = Math.max(0, at);
  // The text isn't the one the place was counted in: better no page than a wrong one.
  if (first >= paragraphs.length) return null;

  let last = first;
  for (let shown = 0; last < paragraphs.length - 1; last++) {
    shown += paragraphs[last].textContent!.length;
    if (shown >= STRETCH) break;
  }

  // A range keeps the pictures between paragraphs and whatever they're inside.
  const range = doc.createRange();
  if (first === 0) range.setStart(doc.body, 0);
  else range.setStartBefore(paragraphs[first]);
  range.setEndAfter(paragraphs[last]);
  const page = doc.createElement('div');
  let content: Node = range.cloneContents();
  // The copy is only what's inside their common parent: put a list's items back
  // in a list, still counting from where they were.
  for (
    let around = elementOf(range.commonAncestorContainer);
    around && around !== doc.body;
    around = around.parentElement
  ) {
    const wrap = around.cloneNode(false) as HTMLElement;
    if (wrap instanceof HTMLOListElement) {
      const items = [...around.children].filter((el) => el.tagName === 'LI');
      const from = items.findIndex((li) => li.contains(paragraphs[first]));
      if (from > 0) wrap.start = (around as HTMLOListElement).start + from;
    }
    wrap.append(content);
    content = wrap;
  }
  page.append(content);
  page.querySelectorAll(LIVE).forEach((el) => el.remove());
  // The same ids are in the reader when the piece is open, and links jump to them.
  page.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  return page.innerHTML;
}
