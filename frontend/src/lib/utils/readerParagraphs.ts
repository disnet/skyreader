// What the reader counts as a paragraph. A reading place is saved as an index
// into these, so everything that finds one has to count the same way.
export const PARAGRAPH_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, li';
/** Shorter than this (a caption's credit, a stray heading) isn't counted. */
export const PARAGRAPH_MIN_TEXT = 20;

/**
 * Where a paragraph went when the text around it was replaced (a feed's excerpt by
 * the page's full text). `at` itself if the new text has it, else the nearest
 * before it, since an excerpt's last one is often cut short, else after it.
 */
export function sameParagraph(
  was: string[],
  at: number,
  now: string[]
): { from: number; to: number } | null {
  const order = [...was.keys()].sort(
    (a, b) => Number(a > at) - Number(b > at) || Math.abs(a - at) - Math.abs(b - at)
  );
  // A line that repeats ("Read more") could be any of its copies: a last resort.
  const once = (list: string[], text: string) => list.indexOf(text) === list.lastIndexOf(text);
  const sure = order.filter((i) => once(was, was[i]) && once(now, was[i]));
  for (const from of [...sure, ...order]) {
    let to = -1;
    now.forEach((text, i) => {
      if (text === was[from] && (to < 0 || Math.abs(i - from) < Math.abs(to - from))) to = i;
    });
    if (to >= 0) return { from, to };
  }
  return null;
}
