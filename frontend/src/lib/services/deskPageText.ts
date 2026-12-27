// The page of a piece lying on the Desk, from its text as this device or the
// reader's library already has it: Home never extracts an article to draw one.
import { db } from '$lib/services/db';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { linkPostContentStore } from '$lib/stores/linkPostContent.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import type { SavedItem } from '$lib/types';
import { pageFrom } from '$lib/utils/deskPage';
import { getDisplayContent } from '$lib/utils/displayItem';
import { getDocumentEffectiveUrl, getExternalArticleLink } from '$lib/utils/linkPost';
import { isFailedSaveBody } from '$lib/utils/saveAnywhere';
import { sanitizeHtml } from '$lib/utils/sanitize';

/** Past this (a book, a long paper) cleaning it takes long enough to feel. */
const TOO_LONG = 500_000;

/** The piece's page from paragraph `place` on, or null when it can't be drawn. */
export async function deskPageText(item: FeedDisplayItem, place: number): Promise<string | null> {
  const body = await bodyOf(item);
  if (!body || body.length > TOO_LONG || isFailedSaveBody(body)) return null;
  const url = item.type === 'document' ? getDocumentEffectiveUrl(item.item) : item.item.url;
  return pageFrom(sanitizeHtml(body, url), place);
}

async function bodyOf(item: FeedDisplayItem): Promise<string | null> {
  if (item.type === 'saved') return savedBody(item.item);
  if (item.type === 'document') {
    // As the reader reads it: a link post is the page it links to, and a plain
    // text body isn't kept in memory.
    const link = getExternalArticleLink(item.item);
    if (link) return linkPostContentStore.get(link)?.content ?? null;
    const doc = item.item;
    const textContent = doc.textContent ?? (await socialStore.getTextContent(doc.recordUri));
    return getDisplayContent({ ...item, item: { ...doc, textContent: textContent ?? undefined } });
  }
  if (item.type !== 'article') return null;
  // The reader shows a saved post's kept copy, which its place is counted in.
  const save = savesStore.getByGuid(item.item.guid);
  const kept = save && (await savedBody(save));
  if (kept) return kept;
  const extracted = linkPostContentStore.get(item.item.url)?.content;
  if (extracted) return extracted;
  if (item.item.content) return item.item.content;
  const row = await db.articles.where('guid').equals(item.item.guid).first();
  return row?.content ?? null;
}

async function savedBody(save: SavedItem): Promise<string | null> {
  // A book's pictures are inside the book, and it's too long besides.
  if (save.contentType === 'epub') return null;
  // Read from a room or a follow's link without saving it: it holds its own text.
  if (!save.rkey) return save.content ?? null;
  return savesStore.getContent(save.rkey, { fromList: true });
}
