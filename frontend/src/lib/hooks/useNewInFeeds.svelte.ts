import { articlesStore } from '$lib/stores/articles.svelte';
import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { preferences } from '$lib/stores/preferences.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { shownByContentLabels } from '$lib/utils/contentLabels';
import { arrivedSince, isFeedsHome } from '$lib/utils/lastVisit';

/**
 * Whether something unread has arrived since the reader last looked at Feeds
 * (stores/feedsVisit.svelte.ts). Not while Feeds is open: being there is the
 * looking.
 */
export function useNewInFeeds(url: () => URL, enabled: () => boolean) {
  const isNew = $derived.by(() => {
    if (!enabled() || isFeedsHome(url())) return false;
    const since = feedsVisitStore.lastSeen;
    if (since === null) return false;
    const now = Date.now();
    if (
      articlesStore.allArticles.some(
        (a) => arrivedSince(a, since, now) && !itemLabelsStore.isRead(a.guid)
      )
    ) {
      return true;
    }
    return socialStore.documents.some(
      (d) =>
        arrivedSince(d, since, now) &&
        shownByContentLabels(d.labels, preferences.contentLabels) &&
        !itemLabelsStore.isSocialRead(d.recordUri)
    );
  });
  return {
    get isNew() {
      return isNew;
    },
  };
}
