import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
import type { HighlightSource } from '$lib/utils/highlightSource';
import { fetchReaderDocument } from '$lib/utils/readerLink';
import { articleForReader, savedCopyFor } from '$lib/utils/roomArticle';

/**
 * The piece a highlight is from, for the reader: the one on this device, else
 * fetched and not saved. Feed posts age out of the device, and a highlight made on
 * Margin may be on a page Skyreader never had. Null when there's no address to
 * fetch either.
 */
export async function highlightPieceForReader(
  source: HighlightSource
): Promise<FeedDisplayItem | null> {
  if (source.displayItem) return source.displayItem;
  const document = await fetchReaderDocument(source.itemKey, fetchCollectionDoc);
  if (document) return document;
  if (!source.url) return null;
  const save = await savedCopyFor(source.url);
  if (save) return { type: 'saved', item: save, key: savedItemDisplayKey(save) };
  const article = await articleForReader({
    url: source.url,
    title: source.title,
    author: source.author,
  });
  // Under the highlights' own key, so the page is marked with them. As its guid too: saved
  // from the reader, it's saved under that key, and they stay with it.
  return {
    type: 'saved',
    item: { ...article, itemGuid: source.itemKey },
    key: source.itemKey,
  };
}
