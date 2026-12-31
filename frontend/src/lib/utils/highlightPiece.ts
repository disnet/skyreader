import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
import type { HighlightSource } from '$lib/utils/highlightSource';
import { fetchReaderDocument } from '$lib/utils/readerLink';
import { articleForReader, isOpenFailedBody, savedCopyFor } from '$lib/utils/roomArticle';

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
  // Its text, but under the highlights' own key: only that has them.
  if (save) return { type: 'saved', item: save, key: source.itemKey };
  const article = await articleForReader({
    url: source.url,
    title: source.title,
    author: source.author,
  });
  // Seeing only why it couldn't be fetched isn't reading it again.
  if (isOpenFailedBody(article.content)) {
    return { type: 'saved', item: article, key: `unfetched:${source.itemKey}` };
  }
  // Under that key here too. As its guid as well: saved
  // from the reader, it's saved under that key, and they stay with it.
  return {
    type: 'saved',
    item: { ...article, itemGuid: source.itemKey },
    key: source.itemKey,
  };
}
