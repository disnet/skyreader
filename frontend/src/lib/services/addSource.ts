// The two ways a site becomes a source, shared by the Add dialog
// (add/AddFeedPanel), the reader's Follow button (feed/FollowSource) and Home's
// site suggestions: a web feed by URL, or a standard.site publication. Each subscribes, then starts the
// first fetch so the source isn't empty when it's opened. Questions the Add
// dialog asks around an add (a private-looking feed, a duplicate across types)
// stay with the dialog.
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { articlesStore } from '$lib/stores/articles.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { fetchSingleFeed, fetchAllDocuments } from '$lib/services/feedFetcher';
import { api } from '$lib/services/api';
import {
  foundSourceFrom,
  readFoundSource,
  writeFoundSource,
  type FoundSource,
} from '$lib/utils/followSource';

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

// --- Following a site found from a save ------------------------------------
// The reader's Follow button (feed/FollowSource) and Home's "Sites you keep
// saving from" (feed/HomeSiteSuggestions) share these.

/**
 * What can be followed for a site, from this device's memory or, failing that,
 * one discover call on a page of it. Null when the lookup failed (remembered
 * for a few hours, so a blocked site isn't asked on every visit) or the device
 * is offline with nothing remembered.
 */
export async function lookUpFoundSource(
  siteKey: string,
  pageUrl: string
): Promise<FoundSource | null> {
  const cached = readFoundSource(siteKey);
  if (cached) return cached;
  if (!syncStore.isOnline) return null;
  try {
    const answer = foundSourceFrom(await api.discoverFeedsV2(pageUrl));
    writeFoundSource(siteKey, answer);
    return answer;
  } catch {
    writeFoundSource(siteKey, 'failed');
    return null;
  }
}

/**
 * Follow what was found (the publication ahead of the feed) and say so in a
 * toast that opens it. Resolves to the new source's id, or null when the add
 * failed (the toast says why).
 */
export async function followFoundSource(
  found: FoundSource,
  name: string,
  pageUrl: string
): Promise<number | null> {
  let siteUrl: string | undefined;
  try {
    siteUrl = new URL(pageUrl).origin;
  } catch {
    siteUrl = undefined;
  }
  try {
    const id = found.publication
      ? await addPublication(found.publication)
      : found.feedUrl
        ? await addWebFeed(found.feedUrl, { title: name, siteUrl })
        : null;
    if (id == null) return null;
    const toastId = toastStore.add('', 'feeds');
    toastStore.update(
      toastId,
      'success',
      `Following ${name}. Its new posts will show up in Feeds.`,
      { label: 'Open', href: `/feeds?feed=${id}` }
    );
    return id;
  } catch (e) {
    const toastId = toastStore.add('', 'feeds');
    toastStore.update(
      toastId,
      'error',
      e instanceof Error && e.message ? e.message : `Couldn't follow ${name}.`
    );
    return null;
  }
}
