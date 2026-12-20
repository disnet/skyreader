import { MAX_EXACT_LENGTH, selectorFromText, type TextQuoteSelector } from '../../../../shared/reader/textSelector';
/**
 * Finding a highlighted passage again inside an article's text, and telling
 * whether a highlight and a save are about the same page.
 */

/**
 * Whether two URLs name the same article: same host (ignoring www.), path
 * (ignoring a trailing slash) and query (ignoring utm_ tracking), any #hash.
 */
export function sameArticle(a: string | undefined, b: string | undefined): boolean {
  const ka = articleKey(a);
  return ka !== null && ka === articleKey(b);
}

export function articleKey(raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const params = [...url.searchParams].filter(([k]) => !k.toLowerCase().startsWith('utm_')).sort(([x], [y]) => x.localeCompare(y));
  const query = params.length ? `?${new URLSearchParams(params)}` : '';
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return `${host}${path}${query}`;
}

/** Quotes, dashes and spacing differ between a highlight and a later capture of the page. */
function fold(ch: string): string {
  switch (ch) {
    case '‘':
    case '’':
    case '‛':
    case '′':
      return "'";
    case '“':
    case '”':
    case '‟':
    case '″':
      return '"';
    case '–':
    case '—':
    case '−':
      return '-';
    case ' ':
      return ' ';
    default: {
      // Keep one character per character, so offsets still line up (e.g. 'İ' lowercases to two).
      const lower = ch.toLowerCase();
      return lower.length === 1 ? lower : ch;
    }
  }
}

/** Collapse whitespace and fold look-alike characters, keeping each kept character's offset in the input. */
function normalize(text: string): { text: string; map: number[] } {
  let out = '';
  const map: number[] = [];
  let space = true; // drop leading whitespace
  for (let i = 0; i < text.length; i++) {
    const ch = fold(text[i]);
    if (/\s/.test(ch)) {
      if (!space) {
        out += ' ';
        map.push(i);
        space = true;
      }
      continue;
    }
    space = false;
    out += ch;
    map.push(i);
  }
  if (out.endsWith(' ')) {
    out = out.slice(0, -1);
    map.pop();
  }
  return { text: out, map };
}

/**
 * Whether `passage` is in `text`, matched as findPassage matches: ignoring
 * case, spacing and quote styles, or by its opening words if not whole.
 */
export function hasPassage(text: string, passage: string): boolean {
  const hay = normalize(text).text;
  const needle = normalize(passage).text;
  if (!needle) return false;
  if (hay.includes(needle)) return true;
  const head = needle.split(' ').slice(0, 8).join(' ');
  return head.length >= 12 && head !== needle && hay.includes(head);
}

/**
 * A Range over `passage` in the text under `root`, or null if it isn't there.
 * Matching ignores case, spacing and curly-versus-straight quotes, and the
 * passage may cross element boundaries. If the whole passage isn't found
 * (the page changed since it was highlighted), its opening words are tried.
 */
export function findPassage(root: Node, passage: string, { textLayer = false } = {}): Range | null {
  const doc = root.ownerDocument ?? (root as Document);
  // A PDF's text layer splits words across spans and marks line ends with <br>: there, only a <br> is a space.
  const walker = doc.createTreeWalker(root, textLayer ? 5 /* SHOW_TEXT | SHOW_ELEMENT */ : 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  const starts: number[] = [];
  let all = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType !== 3) {
      if ((n as Element).tagName === 'BR') all += ' ';
      continue;
    }
    nodes.push(n as Text);
    starts.push(all.length);
    all += (n as Text).data;
    // Block boundaries often carry no whitespace of their own in the DOM.
    if (!textLayer) all += ' ';
  }
  const hay = normalize(all);
  const needle = normalize(passage).text;
  if (!needle) return null;

  let at = hay.text.indexOf(needle);
  let len = needle.length;
  if (at < 0) {
    // Fall back to the first several words, which is enough to scroll to.
    const head = needle.split(' ').slice(0, 8).join(' ');
    if (head.length < 12 || head === needle) return null;
    at = hay.text.indexOf(head);
    len = head.length;
    if (at < 0) return null;
  }

  const locate = (offset: number): { node: Text; offset: number } => {
    // Last text node starting at or before this offset in `all`.
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    const node = nodes[lo];
    return { node, offset: Math.min(offset - starts[lo], node.data.length) };
  };
  const start = locate(hay.map[at]);
  const end = locate(hay.map[at + len - 1] + 1);
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/**
 * A quote selector for a selection in a PDF's text layer, read as
 * `findPassage` reads that layer: a <br> (pdf.js's line end) is a space, so
 * words either side of a line break stay apart. `Range.toString()` would run
 * them together. Null when the selection doesn't start and end in its text.
 */
export function textLayerSelector(range: Range, root: Node): TextQuoteSelector | null {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 5 /* SHOW_TEXT | SHOW_ELEMENT */);
  let all = '';
  let start = -1;
  let end = -1;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType !== 3) {
      if ((n as Element).tagName === 'BR') all += ' ';
      continue;
    }
    if (n === range.startContainer) start = all.length + range.startOffset;
    if (n === range.endContainer) end = all.length + range.endOffset;
    all += (n as Text).data;
  }
  if (start < 0 || end <= start) return null;
  // The selection's own ends trimmed, as a reader means the words, not the spaces around them.
  while (start < end && /\s/.test(all[start])) start++;
  while (end > start && /\s/.test(all[end - 1])) end--;
  if (end <= start) return null;
  return selectorFromText(all, start, Math.min(end, start + MAX_EXACT_LENGTH));
}
