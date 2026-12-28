import { MARGINALIA_ATTR } from '../../shared/reader/textSelector';
import type { ReaderEvent, ReaderPlace } from './messages';

// What starts a new passage. What's in none of them goes with the text around it.
const BLOCKS =
  'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, dt, dd, figcaption, caption, td, th, div, section, article, aside, header, footer, summary';

/** On the page but not said: a footnote's marker, the way back from one, how a word is read, a transcript's times. */
function isUnspoken(element: Element): boolean {
  if (element.closest('annotation, rt, rp, .time')) return true;
  const link = element.closest('a[data-in-page]');
  const raised = element.closest('sup');
  const marker = raised?.querySelector('a') || raised?.closest('a') ? raised : link;
  return !!marker && !/\p{L}/u.test(marker.textContent ?? '');
}

/** The article as it's to be read aloud. */
export function speech(
  content: HTMLElement,
  placeOf: (position: number) => ReaderPlace
): Extract<ReaderEvent, { type: 'speech' }> {
  const walker = document.createTreeWalker(
    content,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (node) =>
      node instanceof Element && node.hasAttribute(MARGINALIA_ATTR)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  );
  const passages: { start: number; text: string }[] = [];
  let block: Element | null = null;
  let length = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      // A line of its own.
      if (node.tagName === 'BR') block = null;
      continue;
    }
    const { data, parentElement } = node as Text;
    const within = parentElement!.closest(BLOCKS);
    if (within !== block) passages.push({ start: length, text: '' });
    block = within;
    passages.at(-1)!.text += isUnspoken(parentElement!)
      ? ' '.repeat(data.length)
      : data.replace(/\s/g, ' ');
    length += data.length;
  }
  return {
    type: 'speech',
    passages: passages
      .filter(({ text }) => /[\p{L}\p{N}]/u.test(text))
      .map(({ start, text }) => {
        const { paragraph, offset } = placeOf(start);
        return { paragraph, offset, text };
      }),
    total: placeOf(0).total,
  };
}
