// The tag a Shelf collection links to among the reader's public bookmarks, as
// the backend keys it. Mirrors `normalizeTag` in
// backend/src/services/bookmark-tags.ts: a change to one is a change to both.

/** The longest tag the backend takes (its MAX_TAG_LENGTH). */
export const MAX_BOOKMARK_TAG_LENGTH = 64;

/**
 * Trimmed, a leading `#` dropped, lowercased (tags match without case). Null
 * when nothing is left, it's over MAX_BOOKMARK_TAG_LENGTH, or it holds a
 * control character: the backend refuses those.
 */
export function normalizeBookmarkTag(raw: string): string | null {
  const tag = raw.trim().replace(/^#+/, '').trim().toLowerCase();
  if (!tag || tag.length > MAX_BOOKMARK_TAG_LENGTH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(tag)) return null;
  return tag;
}
