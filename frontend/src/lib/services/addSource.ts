// The two ways a site becomes a source, shared by the Add dialog
// (add/AddFeedPanel) and the reader's Follow button (feed/FollowSource): a web
// feed by URL, or a standard.site publication. Each subscribes, then starts the
// first fetch so the source isn't empty when it's opened. Questions the Add
// dialog asks around an add (a private-looking feed, a duplicate across types)
// stay with the dialog.
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { articlesStore } from '$lib/stores/articles.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { fetchSingleFeed, fetchAllDocuments } from '$lib/services/feedFetcher';

export interface PublicationToAdd {
  did: string;
  publicationUri: string;
  name: string;
  url?: string;
  iconUrl?: string;
}

/**
 * Subscribe to a web feed. `title` is a stand-in (the host, say) until the
 * first fetch answers with the feed's own, which replaces it.
 */
export async function addWebFeed(
  feedUrl: string,
  options: { title?: string; siteUrl?: string; keepPrivate?: boolean } = {}
): Promise<number> {
  const id = await subscriptionsStore.add(feedUrl, options.title || new URL(feedUrl).hostname, {
    keepPrivate: options.keepPrivate,
    ...(options.siteUrl ? { siteUrl: options.siteUrl } : {}),
  });
  const sub = subscriptionsStore.getById(id);
  if (sub) {
    void fetchSingleFeed(sub, true, articlesStore.savedGuids).then(async (result) => {
      if (result.success && result.title) {
        try {
          await subscriptionsStore.update(id, {
            title: result.title,
            // Keep the site address given here when the feed names none.
            siteUrl: result.siteUrl || options.siteUrl,
          });
        } catch {
          // Keep the stand-in title.
        }
      }
    });
  }
  return id;
}

/** Subscribe to a standard.site publication (an Atmosphere publication). */
export async function addPublication(site: PublicationToAdd): Promise<number> {
  const id = await subscriptionsStore.add(site.publicationUri, site.name, {
    sourceType: 'atproto.documents',
    subjectDid: site.did,
    siteUrl: site.url,
    feedUrl: site.publicationUri,
  });

  if (site.iconUrl) {
    try {
      await subscriptionsStore.updateLocal(id, { customIconUrl: site.iconUrl });
    } catch {
      // No icon, then.
    }
  }

  socialStore.loadFeed(true);
  // Fetch this publication's documents now so they appear right away (the
  // regular cycle refreshes them too).
  void fetchAllDocuments(subscriptionsStore.subscriptions);
  return id;
}
