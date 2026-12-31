import {
  feedViewStore,
  isSavedRowArchived,
  setSavedRowArchived,
  type RiverItem,
} from '$lib/stores/feedView.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { markFollowLinkRead } from '$lib/utils/followLinks';

/** Mark a piece read, or unread again (`m`). */
export function toggleItemRead(item: RiverItem) {
  if (item.type === 'article') {
    const article = item.item;
    const sub = subscriptionsStore.subscriptions.find((s) => s.id === article.subscriptionId);
    if (!sub) return;

    if (itemLabelsStore.isRead(article.guid)) {
      itemLabelsStore.markAsUnread(article.guid);
    } else {
      itemLabelsStore.markAsRead(sub.rkey, article.guid, article.url, article.title);
    }
  } else if (item.type === 'document') {
    const doc = item.item;
    if (itemLabelsStore.isSocialRead(doc.recordUri)) {
      itemLabelsStore.markSocialAsUnread(doc.recordUri);
    } else {
      feedViewStore.trackSeenThisSession(item);
      itemLabelsStore.markSocialAsRead(
        'document',
        doc.recordUri,
        doc.authorDid,
        doc.canonicalUrl || '',
        doc.title
      );
    }
  } else if (item.type === 'link') {
    if (itemLabelsStore.isRead(item.key)) {
      itemLabelsStore.markAsUnread(item.key);
    } else {
      feedViewStore.trackSeenThisSession(item);
      markFollowLinkRead(item.item);
    }
  } else if (item.type === 'saved') {
    // A save in a channel reads as read once archived.
    const archived = isSavedRowArchived(item);
    if (!archived) feedViewStore.trackSeenThisSession(item);
    void setSavedRowArchived(item, !archived);
  }
}
