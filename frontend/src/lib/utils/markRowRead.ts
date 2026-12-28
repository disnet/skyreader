import { feedViewStore, type RiverItem } from '$lib/stores/feedView.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { markFollowLinkRead } from '$lib/utils/followLinks';

/** Mark a row of the feed list read. It stays in Unread until the view changes. */
export function markRowRead(item: RiverItem) {
  feedViewStore.trackSeenThisSession(item);

  if (item.type === 'article') {
    const article = item.item;
    if (itemLabelsStore.isRead(article.guid)) return;

    const sub = subscriptionsStore.byId.get(article.subscriptionId);
    if (sub) {
      itemLabelsStore.markAsRead(sub.rkey, article.guid, article.url, article.title);
    }
  } else if (item.type === 'document') {
    const doc = item.item;
    if (itemLabelsStore.isSocialRead(doc.recordUri)) return;

    itemLabelsStore.markSocialAsRead(
      'document',
      doc.recordUri,
      doc.authorDid,
      doc.canonicalUrl || '',
      doc.title
    );
  } else if (item.type === 'link') {
    if (!itemLabelsStore.isRead(item.key)) markFollowLinkRead(item.item);
  }
}
