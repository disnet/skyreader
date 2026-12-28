/**
 * Which of an article's links open a note beside them, and what such a note holds. The web
 * app (utils/footnoteNav.ts, utils/footnotePreview.ts) and the phone apps' reader page
 * (mobile/reader/footnotes.ts) each draw the note their own way.
 */

/** Elements a note's text is a block of. */
const BLOCK_SELECTOR =
  'li, p, aside, div, dd, dt, blockquote, section, footer, figure, figcaption, td, th, article';

/** Past this a "note" is a passage, and the reader is better off going there. */
const MAX_NOTE_CHARS = 4000;

/** Which link text reads as a way back to the reference rather than part of the note. */
const BACK_TEXT = /^(?:↩|↑|\^|⤴|⮌|back|return)[\u{FE0E}\u{FE0F}]?$/iu;

/**
 * The block of text a footnote target stands for. A target is often the note
 * itself (`<li id="fn:1">`), but it can be an empty anchor or a number at the
 * start of the note (`<a id="footnote-1">1</a>` in Substack's markup), so climb
 * from an inline element to the block around it — never past `container`.
 */
export function noteBlock(target: HTMLElement, container: Node): HTMLElement {
  if (target.matches(BLOCK_SELECTOR) && (target.textContent ?? '').trim()) return target;
  const block = target.parentElement?.closest<HTMLElement>(BLOCK_SELECTOR);
  if (!block || block === container || !container.contains(block)) return target;
  return block;
}

/**
 * Whether `link` is the way back from a note to where it's referenced (the ↩
 * at the end of a note), which should keep jumping rather than preview the
 * paragraph it came from.
 */
export function isBackLink(link: Element): boolean {
  if (link.matches('[data-footnote-backref], [role="doc-backlink"]')) return true;
  if (/(?:^|[\s_-])back(?:ref|link)/i.test(link.getAttribute('class') ?? '')) return true;
  if (link.closest('[class*="backlink"], [class*="backref"]')) return true;
  return BACK_TEXT.test((link.textContent ?? '').trim());
}

/**
 * Whether the block a link points at reads as a note to preview, rather than a
 * place to go: not a heading or a chapter (a table of contents), and short.
 */
export function isPreviewable(block: HTMLElement): boolean {
  if (block.matches('h1, h2, h3, h4, h5, h6, section[data-epub-chapter]')) return false;
  if (block.querySelector('h1, h2, h3, h4, h5, h6')) return false;
  const text = (block.textContent ?? '').trim();
  return text.length > 0 && text.length <= MAX_NOTE_CHARS;
}

/**
 * The note's content, safe to show a second time: no ids (they'd duplicate the
 * article's), none of the reader's own decoration (highlight marks, note
 * glyphs, the arrival flash), and no links back to the reference — the reader is
 * already there.
 */
export function noteContent(block: HTMLElement, refIds: Set<string>): DocumentFragment {
  const clone = block.cloneNode(true) as HTMLElement;
  for (const el of clone.querySelectorAll('.highlight-note-marker, .community-note-marker')) {
    el.remove();
  }
  for (const a of clone.querySelectorAll<HTMLElement>('a')) {
    const to = inPageTarget(a);
    if (isBackLink(a) || (to && refIds.has(to))) a.remove();
  }
  // A marker copied in is a button for the note it cites, but no note of its own is showing.
  for (const a of clone.querySelectorAll('a[aria-expanded][data-note-marker]')) {
    a.removeAttribute('aria-expanded');
  }
  // Wikipedia-style backlink wrappers are left empty by the pass above.
  for (const el of clone.querySelectorAll('[class*="backlink"], [class*="backref"]')) {
    if (!(el.textContent ?? '').trim()) el.remove();
  }
  for (const mark of clone.querySelectorAll('mark.highlight, mark.community-highlight')) {
    mark.replaceWith(...mark.childNodes);
  }
  for (const el of [clone, ...clone.querySelectorAll<HTMLElement>('[id], .jump-arrival')]) {
    el.removeAttribute('id');
    el.classList.remove('jump-arrival');
  }
  const fragment = document.createDocumentFragment();
  // A list item or table cell keeps its children only: on its own it would draw
  // a bullet or need a table around it.
  if (clone.matches('li, td, th, dt, dd')) fragment.append(...clone.childNodes);
  else fragment.append(clone);
  return fragment;
}

/** The id an in-page link points at, from the sanitizer's mark or a bare hash. */
export function inPageTarget(link: Element): string | null {
  const marked = link.getAttribute('data-in-page');
  if (marked) return marked;
  const href = link.getAttribute('href');
  if (href && href.startsWith('#') && href.length > 1) {
    try {
      return decodeURIComponent(href.slice(1));
    } catch {
      return href.slice(1);
    }
  }
  return null;
}

/** A short label for the card, from the marker's own text: "1", "iv", "*". */
export function markerLabel(ref: HTMLElement): string {
  const text = (ref.textContent ?? '').replace(/[[\]()]/g, '').trim();
  return text.length > 0 && text.length <= 4 ? text : '';
}

/** The id a link points at in this content, whichever kind of link it is. */
export function linkTargetId(a: Element): string | null {
  const href = a.getAttribute('href');
  if (href && /^#epub-c\d+/.test(href)) return href.slice(1);
  return a.hasAttribute('data-in-page') ? inPageTarget(a) : null;
}

/** The ids at a link and around it, up to `container`. */
export function idsAround(el: HTMLElement, container: Node): Set<string> {
  const ids = new Set<string>();
  for (let at: HTMLElement | null = el; at && at !== container; at = at.parentElement) {
    if (at.id) ids.add(at.id);
  }
  return ids;
}

/** Whether `root` is, holds, or sits in a link that points back at one of `ids`. */
function linksBackTo(root: HTMLElement, ids: Set<string>): boolean {
  if (ids.size === 0) return false;
  const links = [root.closest('a'), ...root.querySelectorAll('a')];
  return links.some((a) => {
    const id = a && linkTargetId(a);
    return Boolean(id && ids.has(id));
  });
}

/** Where a note tends to live: a notes list, an aside, something named for notes. */
const NOTE_PLACE =
  'li, aside, [data-footnote-id], [role~="doc-footnote"], [role~="doc-endnote"], [class*="footnote"], [class*="endnote"], [id^="fn"], [id*="footnote"], [id*="note"]';

/**
 * Whether following `link` to `destination` should show a note beside it rather
 * than go there. A note's way back (the ↩, or Substack's note number, which
 * points at the marker before it) goes back. So does anything that doesn't read
 * as a note: a heading, a chapter, a long passage, or a contents entry pointing
 * at a chapter title set as a plain paragraph.
 */
export function opensBeside(link: HTMLElement, destination: HTMLElement, container: Node) {
  if (isBackLink(link)) return false;
  const ids = idsAround(link, container);
  const precedes = Boolean(
    destination.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING
  );
  // A two-way pair whose other end comes first: this is the way back.
  if (precedes && linksBackTo(destination, ids)) return false;

  const block = noteBlock(destination, container);
  if (!isPreviewable(block)) return false;

  // Reads as a marker: a raised or bracketed number, a symbol.
  const text = (link.textContent ?? '').replace(/[[\]()]/g, '').trim();
  if (
    link.closest('sup') ||
    link.matches('[data-footnote-ref], [role~="doc-noteref"], [data-note-role~="doc-noteref"]')
  ) {
    return true;
  }
  if (text.length > 0 && text.length <= 4) return true;
  // Or points at something that lives where notes do, or that links back to it.
  const place = destination.closest(NOTE_PLACE);
  if (place && container.contains(place) && place !== container) return true;
  return linksBackTo(block, ids);
}

/** Every id (and `<a name>`) in `container`, first one winning, as `findById` does. */
export function idIndex(container: ParentNode): Map<string, HTMLElement> {
  const ids = new Map<string, HTMLElement>();
  for (const el of container.querySelectorAll<HTMLElement>('[id], a[name]')) {
    const name = el.tagName === 'A' ? el.getAttribute('name') : null;
    for (const key of [el.id, name]) if (key && !ids.has(key)) ids.set(key, el);
  }
  return ids;
}
