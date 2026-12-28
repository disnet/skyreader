import { articlesStore } from '$lib/stores/articles.svelte';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { sitesStore } from '$lib/stores/sites.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
import { fetchReaderDocument, resolveReaderItem } from '$lib/utils/readerLink';
import type { Site, SitePost } from '$lib/utils/sites';

export function markPostRead(from: Site, post: SitePost) {
  if (from.kind === 'document') {
    const author = post.id.split('/')[2] ?? '';
    void itemLabelsStore.markSocialAsRead(
      'document',
      post.id,
      author,
      post.url ?? '',
      post.title,
      !post.read
    );
  } else {
    void itemLabelsStore.markAsRead(from.rkey, post.id, post.url ?? '', post.title, !post.read);
  }
}

/** What the reader opens for a post, or null when it can't be had. */
export async function postItem(post: SitePost): Promise<FeedDisplayItem | null> {
  return (
    resolveReaderItem(post.id, {
      saves: savesStore.articles,
      getArticle: (guid) => articlesStore.getByGuid(guid),
      documents: socialStore.documents,
    }) ??
    sitesStore.itemFor(post.id) ??
    (await fetchReaderDocument(post.id, fetchCollectionDoc))
  );
}
