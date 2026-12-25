/**
 * Article text captured by Skyreader is reader HTML written from someone
 * else's page, so it is never handed to innerHTML. It's parsed inert with
 * DOMParser (no scripts run, nothing loads), then rebuilt from an allowlist:
 * text and simple structure only. Links keep an http(s) href and open in a new
 * tab; every other attribute, every image and every embed is dropped. A
 * wrapper with text of its own, outside any block we keep, becomes a paragraph.
 */

/** Kept as they are, children and all. */
const KEEP = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
  'em', 'i', 'strong', 'b', 'u', 's', 'sub', 'sup', 'small', 'mark', 'q', 'cite', 'abbr', 'time',
  'figure', 'figcaption', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
  'dl', 'dt', 'dd', 'a',
]);

/** Dropped with everything inside them. */
const DROP = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'frame', 'frameset',
  'img', 'picture', 'video', 'audio', 'source', 'track', 'svg', 'math', 'canvas',
  'form', 'input', 'button', 'select', 'textarea', 'head', 'title', 'meta', 'link', 'base',
]);

const WRAPPERS = new Set(['div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'address', 'center']);

/** Elements past this are dropped, so one enormous capture can't stall the canvas. */
const MAX_ELEMENTS = 5_000;

export function readerFragment(html: string, doc: Document = document): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const out = doc.createDocumentFragment();
  let budget = MAX_ELEMENTS;

  const copy = (from: Node, into: Node) => {
    for (const child of Array.from(from.childNodes)) {
      if (budget <= 0) return;
      if (child.nodeType === Node.TEXT_NODE) {
        into.appendChild(doc.createTextNode(child.textContent ?? ''));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = (child as Element).localName;
      if (DROP.has(tag)) continue;
      budget--;
      if (!KEEP.has(tag)) {
        const loose = into === out && WRAPPERS.has(tag) && [...child.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
        if (loose) {
          const p = doc.createElement('p');
          copy(child, p);
          into.appendChild(p);
          continue;
        }
        // Other wrappers (div, section, span, article…) give way to their children.
        copy(child, into);
        continue;
      }
      const el = doc.createElement(tag);
      if (tag === 'a') {
        const href = safeHref((child as Element).getAttribute('href'));
        if (href) {
          el.setAttribute('href', href);
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noreferrer noopener');
        }
      }
      copy(child, el);
      into.appendChild(el);
    }
  };

  copy(parsed.body, out);
  return out;
}

function safeHref(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    // Relative links have no page to resolve against here.
    return null;
  }
}
