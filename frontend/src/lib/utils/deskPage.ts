// A piece's page as it lies on the Desk at the top of Home: the stretch of its
// text from where it was left. Only that stretch, as six whole articles would
// cost Home more than the rest of it together.
import { PARAGRAPH_MIN_TEXT, PARAGRAPH_SELECTOR } from '$lib/utils/readerParagraphs';

/** More text than a page on the Desk shows. */
const STRETCH = 2400;

/** What has no place on a picture of a page: it plays, loads or takes a click. */
const LIVE = 'iframe, video, audio, object, embed, button, input, select, textarea, script, style';

/**
 * `html` (already sanitized) from the reader's paragraph `at` on, or null when
 * there's no text in it. Paragraphs are counted as the reader counts them, so
 * its saved place means the same one here.
 */
export function pageFrom(html: string, at: number): string | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const paragraphs = [...doc.body.querySelectorAll(PARAGRAPH_SELECTOR)].filter(
    (el) => (el.textContent?.trim().length ?? 0) >= PARAGRAPH_MIN_TEXT
  );
  if (paragraphs.length === 0) return null;

  const first = Math.min(Math.max(0, at), paragraphs.length - 1);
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
  page.append(range.cloneContents());
  page.querySelectorAll(LIVE).forEach((el) => el.remove());
  // The same ids are in the reader when the piece is open, and links jump to them.
  page.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  return page.innerHTML;
}
