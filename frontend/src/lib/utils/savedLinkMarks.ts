// Links in an article's body that go to a page the reader already saved get a
// small bookmark after them (drawn in CSS from `data-saved-link`), so a trail
// already kept reads as kept before it's followed. Only an attribute changes:
// the body's text, which highlights are anchored to, stays as it was.
import { looseKey } from '$lib/utils/articleLinks';
import { urlKey } from '$lib/utils/urlKey';

export const SAVED_LINK_ATTR = 'data-saved-link';

/**
 * Mark (or unmark) every link in `root` by whether `isSaved` knows its page.
 * Links back to the article itself (a permalink, a footnote rewritten to the
 * source) and in-page footnote markers are never marked, nor is a link with no
 * words (a picture), where a mark after it would float beside the image.
 */
export function markSavedLinks(
  root: ParentNode,
  articleUrl: string | null | undefined,
  isSaved: (url: string) => boolean
): void {
  let base: URL | undefined;
  try {
    base = articleUrl ? new URL(articleUrl) : undefined;
  } catch {
    base = undefined;
  }
  const self = base ? looseKey(base.href) : null;
  for (const a of root.querySelectorAll<HTMLElement>('a[href]')) {
    const saved = isSavedLink(a, base, self, isSaved);
    if (saved === a.hasAttribute(SAVED_LINK_ATTR)) continue;
    if (saved) a.setAttribute(SAVED_LINK_ATTR, '');
    else a.removeAttribute(SAVED_LINK_ATTR);
  }
}

function isSavedLink(
  a: HTMLElement,
  base: URL | undefined,
  self: string | null,
  isSaved: (url: string) => boolean
): boolean {
  if (a.hasAttribute('data-note-marker') || a.hasAttribute('data-footnote-ref')) return false;
  if (!(a.textContent ?? '').trim()) return false;
  let url: string;
  try {
    url = new URL(a.getAttribute('href') ?? '', base).href;
  } catch {
    return false;
  }
  if (!urlKey(url) || looseKey(url) === self) return false;
  return isSaved(url);
}
