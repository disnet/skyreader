import { liveDb } from '$lib/services/liveDb.svelte';
import { itemLabelsStore } from './itemLabels.svelte';
import { preferences } from './preferences.svelte';
import { linkblogStore } from './linkblog.svelte';
import { recommendsStore } from '$lib/stores/recommends.svelte';
import { shareDraftsStore } from './shareDrafts.svelte';
import { myLinkblogStore } from './myLinkblog.svelte';
import { socialStore } from './social.svelte';
import { filteredViewsStore } from './filteredViews.svelte';
import { feedStatusStore } from './feedStatus.svelte';
import { articlesStore } from './articles.svelte';
import { syncStore } from './sync.svelte';
import { savesStore } from './saves.svelte';
import { magazineStore } from './magazine.svelte';
import { searchChannelsStore } from './searchChannels.svelte';
import { followLinksStore } from './followLinks.svelte';
import { feedArchiveStore } from './feedArchive.svelte';
import { canUseSavedSearches, channelMatchKey } from '$lib/utils/searchChannels';
import { fetchAllFeeds, fetchAllDocuments, forceRefreshAllFeeds } from '$lib/services/feedFetcher';
import { api } from '$lib/services/api';
import { dedupeRemoteSubscriptionRecords } from '$lib/services/subscriptionDedup';
import { getMetadata, setMetadata, checkDbHealth } from '$lib/services/db';
import type { Subscription } from '$lib/types';
import { auth } from './auth.svelte';
import { requestPersistentStorage } from '$lib/utils/persistentStorage';

const LAST_REFRESH_KEY = 'lastRefreshAt';

export type AppPhase = 'idle' | 'hydrating' | 'refreshing' | 'ready' | 'error';

/**
 * App Manager - Central orchestrator for data loading
 *
 * Coordinates the cache-first loading strategy:
 * 1. Hydrate: Load from IndexedDB immediately for instant UI
 * 2. Refresh: Sync with backend in background
 *
 * This replaces the scattered initialization logic in +page.svelte
 */
function createAppManager() {
  let phase = $state<AppPhase>('idle');
  let error = $state<string | null>(null);
  let lastRefreshAt = $state<number | null>(null);

  // Derived: is the app initialized?
  let isInitialized = $derived(phase === 'ready' || phase === 'refreshing');
  let isHydrating = $derived(phase === 'hydrating');
  let isRefreshing = $derived(phase === 'refreshing');
  // What the refresh indicators (progress bar, mobile rail) show: the refresh
  // itself, or the saves' article text, which downloads in the background
  // after the refresh settles (a first login's can take a while). Not
  // `isRefreshing`, which also gates the refresh button and the skeletons.
  let isBusy = $derived(phase === 'refreshing' || savesStore.fillingText);
  let hasError = $derived(phase === 'error');

  /**
   * Initialize the app with cache-first loading
   *
   * Phase 1 (Hydrate): Load from IndexedDB for instant display
   * Phase 2 (Refresh): Sync with backend in background
   */
  async function initialize(): Promise<void> {
    if (phase !== 'idle') return;

    phase = 'hydrating';
    error = null;

    try {
      // Verify IndexedDB is accessible before reading from it.
      // On iOS, the DB can become corrupted or evicted after long idle.
      const dbHealthy = await checkDbHealth();
      if (!dbHealthy) {
        console.warn('IndexedDB was reset — starting with empty cache');
      }

      // Load persisted lastRefreshAt from IndexedDB
      const persistedRefreshAt = await getMetadata<number>(LAST_REFRESH_KEY);
      if (persistedRefreshAt) {
        lastRefreshAt = persistedRefreshAt;
      }

      // Phase 1: Hydrate from cache (parallel). savesStore, filteredViewsStore
      // and magazineStore are guest surfaces too — local-only saves, channels
      // and magazine issues; each load() stops at the Dexie cache for guests.
      //
      // Saves and labels read only their cache here. Their server halves (on
      // a first login, the whole saves list and the full label snapshot, each
      // many requests for a large library) run in refreshFromBackend, beside
      // the rest of it instead of ahead of all of it. A guest has no server
      // half: its cache is the data.
      const guestLoads = [
        liveDb.loadSubscriptions(),
        liveDb.loadArticles(),
        itemLabelsStore.loadCached(),
        savesStore.loadCached(),
        filteredViewsStore.load(),
        magazineStore.load(),
      ];
      await Promise.all(
        auth.isGuest ? guestLoads : [...guestLoads, linkblogStore.load(), shareDraftsStore.load()]
      );

      // Feed statuses are NOT seeded here. A feed is healthy until the crawler's
      // health report says otherwise, and that report is the only thing that can
      // ever change a feed's status under the timeline path — see
      // feedStatus.svelte.ts.

      // Initialize pending count and process queue if online
      if (!auth.isGuest) await syncStore.updatePendingCount();
      if (!auth.isGuest && syncStore.isOnline && syncStore.pendingCount > 0) {
        // Process queue in background - don't block initialization
        syncStore.triggerSync();
      }

      // Keep the cache through storage pressure where the browser allows it
      // without asking: losing it means another full first sync (and, for a
      // guest, losing saves that live only here).
      void requestPersistentStorage();

      // Phase 2: Refresh from backend (background, skip when offline)
      // This also syncs channels bidirectionally via filteredViewsStore.syncWithBackend()
      if (syncStore.isOnline) {
        phase = 'refreshing';
        await refreshFromBackend();
      }

      itemLabelsStore.settleStartup();
      phase = 'ready';
      lastRefreshAt = Date.now();
      // Persist to IndexedDB for service worker and cross-session access
      setMetadata(LAST_REFRESH_KEY, lastRefreshAt);
    } catch (e) {
      itemLabelsStore.settleStartup();
      console.error('App initialization failed:', e);
      error = e instanceof Error ? e.message : 'Initialization failed';
      phase = 'error';
    }
  }

  /** Read keys of items on screen that no table holds (see pruneStaleReads). A
   *  follows link's read key is its normalized URL (followLinkReadKey). */
  function heldOnScreen(): string[] {
    const keys = searchChannelsStore.matches.map((m) => m.itemKey);
    for (const link of followLinksStore.links) keys.push(link.urlNormalized);
    for (const link of followLinksStore.riverLinks) keys.push(link.urlNormalized);
    for (const article of feedArchiveStore.items) keys.push(article.guid);
    return keys;
  }

  /**
   * Refresh data from backend
   *
   * - Syncs subscriptions from PDS
   * - Fetches feed content via V2 batch API
   * - Loads social feed
   */
  async function refreshFromBackend(): Promise<number> {
    // Skip entirely when offline - cached data is already loaded
    if (!syncStore.isOnline) return 0;

    const wasPhase = phase;
    if (phase === 'idle' || phase === 'ready') {
      phase = 'refreshing';
    }

    let newArticles = 0;

    try {
      if (auth.isGuest) {
        if (liveDb.subscriptions.length > 0) {
          newArticles = (await fetchAllFeeds(liveDb.subscriptions, articlesStore.savedGuids))
            .newArticles;
        }
        return newArticles;
      }

      // Saves start first: on a first login their list is the longest load
      // here, and what waits on it (highlights, Margin import) should wait as
      // little as it can. They don't depend on the subscription migration.
      const savesLoad = savesStore.load();
      // Labels too: the timeline fetch below waits on them (see there).
      const labelsLoad = itemLabelsStore.load();
      await migrateGuestSubscriptions();
      // Reload every server-backed user collection in the background. Saves must
      // participate here (not only during initialize): another device can add one
      // while this tab stays open, and an explicit refresh is the user's way to
      // pull that new server row into this device's IndexedDB cache. The timeline
      // fetch below must NOT wait on these — its only real dependency is the
      // subscription list, and the saves load in particular can take seconds
      // (external backing serves a full snapshot), which used to hold every new
      // article hostage.
      //
      // `allSettled`, not `all`: these are independent collections, so one of
      // them failing is not a failed refresh. A rejection used to abort the try
      // block before the last-refresh marker below, leaving "last updated" (and
      // the service worker's copy of it) stale even though the timeline had
      // already merged — and it settled the refresh at the FIRST failure while
      // its siblings were still in flight.
      const loads: Array<[string, Promise<unknown>]> = [
        ['saves', savesLoad],
        ['magazine', magazineStore.load()],
        ['shareDrafts', shareDraftsStore.sync()],
        ['social', socialStore.loadFeed(true)],
        // Saved searches read their channels' queries, so they follow the channel sync.
        ['filteredViews', filteredViewsStore.syncWithBackend().then(refreshSearchChannels)],
        // Pull the user's own linkblog so share-state reconciles across devices.
        // Forced each refresh so a share made elsewhere lights up the button here;
        // then reconcile prunes any local share the (complete) pull says is gone.
        ['linkblog', myLinkblogStore.load(true).then(() => linkblogStore.reconcile())],
        ['recommends', recommendsStore.load()],
        // Content-label and unread-count choices are account-wide; this device holds a cached copy.
        ['accountSettings', preferences.syncAccountSettings()],
      ];
      const storeLoads = Promise.allSettled(loads.map(([, p]) => p));

      // Labels stay on the critical path (usually one fast delta; on a first
      // login, the full snapshot): the fetch below reads
      // articlesStore.savedGuids — derived from itemLabelsStore — to keep
      // starred articles out of merge cleanup, and the per-feed limit spares
      // tagged and highlighted ones, so it must see labels set on another
      // device. That holds on a first login too: the timeline's own pages can
      // push a feed past its limit.
      await Promise.all([syncSubscriptions(), labelsLoad]);

      // One-time migration: push existing local custom fields to backend
      await migrateCustomFieldsToBackend();

      // Fetch all feeds (RSS) and standard.site documents in parallel; both
      // source from the proxy and merge client-side.
      if (liveDb.subscriptions.length > 0) {
        const [result] = await Promise.all([
          fetchAllFeeds(liveDb.subscriptions, articlesStore.savedGuids),
          fetchAllDocuments(liveDb.subscriptions),
        ]);
        newArticles = result.newArticles;
      }

      // The refresh isn't done (and phase doesn't reach 'ready') until the
      // store loads settle too. Failures are reported, not thrown: the timeline
      // has already merged by here, so the refresh did happen.
      (await storeLoads).forEach((r, i) => {
        if (r.status === 'rejected') {
          console.error(`Background refresh: ${loads[i][0]} store failed to load:`, r.reason);
        }
      });

      // Everything this device holds has merged by now (articles, documents,
      // saves), so it's the moment to let go of read labels for what it doesn't.
      // Not when the saves failed to load: a partial list would let old saves
      // lose theirs. Once a session; not awaited.
      const savesSettled = (await storeLoads)[0];
      if (savesSettled.status === 'fulfilled') {
        void itemLabelsStore.pruneStaleReads(heldOnScreen());
      }

      lastRefreshAt = Date.now();
      // Persist to IndexedDB for service worker and cross-session access
      setMetadata(LAST_REFRESH_KEY, lastRefreshAt);
    } catch (e) {
      console.error('Background refresh failed:', e);
      // Don't set error phase for background refresh failures
      // The app can still work with cached data
    } finally {
      if (wasPhase === 'idle' || wasPhase === 'ready') {
        phase = 'ready';
      }
    }

    return newArticles;
  }

  /** Every saved search's unread count, and the open one's first page. */
  async function refreshSearchChannels(): Promise<void> {
    // Without them (a lapsed plan, the switch off) every count is dropped.
    const channels = canUseSavedSearches(auth.user)
      ? filteredViewsStore.views.flatMap((v) => {
          const key = channelMatchKey(v);
          return key ? [{ uuid: v.uuid, key }] : [];
        })
      : [];
    await searchChannelsStore.refresh(channels);
  }

  // Runs before reconciliation: otherwise syncSubscriptions would interpret the
  // guest-only rkeys as remote deletions. The bulk endpoint is idempotent, so a
  // failed boot safely retries while the marker remains set.
  async function migrateGuestSubscriptions(): Promise<void> {
    if (!auth.isAuthenticated || !auth.hasGuestData) return;

    let rows = liveDb.subscriptions.filter((subscription) => subscription.feedUrl);

    // The nine curated starter feeds are a sample, not a choice. Pushing them
    // into an account that already HAS a library (someone who tried the reader
    // out and then signed in) would silently add feeds the reader never picked —
    // and mirror them to their PDS with Atmospheric sync on. So they only travel
    // when the account is empty; otherwise they stay local and syncSubscriptions
    // clears them below, leaving the reader's real library untouched.
    const starterRkeys = new Set(auth.starterRkeys());
    if (starterRkeys.size > 0 && rows.some((row) => starterRkeys.has(row.rkey))) {
      const remote = await api.listRecords('app.skyreader.feed.subscription');
      if (remote.records.length > 0) {
        rows = rows.filter((row) => !starterRkeys.has(row.rkey));
      }
    }

    for (let index = 0; index < rows.length; index += 50) {
      await api.bulkCreateSubscriptions(
        rows.slice(index, index + 50).map((subscription) => ({
          rkey: subscription.rkey,
          feedUrl: subscription.feedUrl!,
          title: subscription.title,
          siteUrl: subscription.siteUrl,
          category: subscription.category,
          source: subscription.source,
        }))
      );
    }
    auth.exitGuestMode();
  }

  /**
   * Sync subscriptions from backend PDS
   *
   * Returns lists of added and removed feed URLs for follow-up actions
   */
  async function syncSubscriptions(): Promise<{
    added: string[];
    removed: string[];
    addedSubs: Subscription[];
  }> {
    const result = {
      added: [] as string[],
      removed: [] as string[],
      addedSubs: [] as Subscription[],
    };

    try {
      const response = await api.listRecords<{
        feedUrl?: string;
        title?: string;
        siteUrl?: string;
        category?: string;
        tags?: string[];
        createdAt: string;
        updatedAt?: string;
        sourceType?: string;
        subjectDid?: string;
        collectionNsid?: string;
        customTitle?: string;
        customIconUrl?: string;
        keepPrivate?: boolean;
      }>('app.skyreader.feed.subscription');

      // Build maps for comparison
      const localByRkey = new Map(liveDb.subscriptions.map((s) => [s.rkey, s]));
      const remoteByRkey = new Map(response.records.map((r) => [r.uri.split('/').pop() || '', r]));

      // Collapse PDS records that point at the same feed but carry different
      // rkeys (e.g. the same feed added on two devices). Without this the diff
      // below would re-add every duplicate to the cache on each sync. Keep the
      // oldest record and delete the rest from the PDS so the duplicate source
      // does not reappear.
      const { duplicateRkeys } = dedupeRemoteSubscriptionRecords(
        [...remoteByRkey.entries()].map(([rkey, r]) => ({
          rkey,
          value: r.value,
        }))
      );
      for (const rkey of duplicateRkeys) {
        remoteByRkey.delete(rkey);
        try {
          await api.deleteSubscription(rkey);
        } catch (e) {
          console.error('Failed to delete duplicate PDS subscription:', e);
        }
        const localDup = liveDb.getSubscriptionByRkey(rkey);
        if (localDup?.id != null) {
          await liveDb.deleteSubscription(localDup.id);
          localByRkey.delete(rkey);
          result.removed.push(localDup.feedUrl || '');
          if (localDup.feedUrl) feedStatusStore.clearStatus(localDup.feedUrl);
        }
      }

      // Find added subscriptions (in remote but not local)
      for (const [rkey, record] of remoteByRkey) {
        if (!localByRkey.has(rkey)) {
          const isAtProto = record.value.sourceType?.startsWith('atproto.');
          const subscription: Subscription = {
            rkey,
            feedUrl: record.value.feedUrl,
            title:
              record.value.title || record.value.feedUrl || record.value.subjectDid || 'Untitled',
            siteUrl: record.value.siteUrl,
            category: record.value.category,
            tags: record.value.tags || [],
            createdAt: record.value.createdAt,
            updatedAt: record.value.updatedAt,
            localUpdatedAt: Date.now(),
            fetchStatus: isAtProto ? 'ready' : 'pending',
            sourceType: record.value.sourceType as Subscription['sourceType'],
            subjectDid: record.value.subjectDid,
            collectionNsid: record.value.collectionNsid,
            customTitle: record.value.customTitle,
            customIconUrl: record.value.customIconUrl,
            keepPrivate: record.value.keepPrivate,
          };

          const id = await liveDb.addSubscription(subscription);
          result.added.push(subscription.feedUrl || '');
          result.addedSubs.push({ ...subscription, id });
        }
      }

      // Find removed subscriptions (in local but not remote)
      for (const [rkey, sub] of localByRkey) {
        if (!remoteByRkey.has(rkey)) {
          if (sub.id) {
            await liveDb.deleteSubscription(sub.id);
          }
          result.removed.push(sub.feedUrl || '');
          if (sub.feedUrl) feedStatusStore.clearStatus(sub.feedUrl);
        }
      }

      // Update existing subscriptions with any remote changes
      for (const [rkey, record] of remoteByRkey) {
        const local = localByRkey.get(rkey);
        if (local?.id) {
          // Check if anything changed
          // Preserve local siteUrl if PDS record doesn't have it
          const resolvedSiteUrl = record.value.siteUrl || local.siteUrl;
          // A documents subscription's feedUrl is the publication it's scoped to,
          // and that MOVES: when an author connects an existing publication, the
          // server re-points every follower's row. Take the remote value so this
          // device re-scopes too. (Only for documents — an RSS feedUrl is the
          // identity its cached articles hang off, so it stays local.)
          const resolvedFeedUrl =
            record.value.sourceType === 'atproto.documents' && record.value.feedUrl
              ? record.value.feedUrl
              : local.feedUrl;
          const hasChanges =
            local.title !== (record.value.title || record.value.feedUrl) ||
            local.siteUrl !== resolvedSiteUrl ||
            local.feedUrl !== resolvedFeedUrl ||
            local.category !== record.value.category ||
            local.sourceType !== record.value.sourceType ||
            local.subjectDid !== record.value.subjectDid ||
            local.customTitle !== record.value.customTitle ||
            local.customIconUrl !== record.value.customIconUrl ||
            !!local.keepPrivate !== !!record.value.keepPrivate;

          if (hasChanges) {
            await liveDb.updateSubscription(local.id, {
              title: record.value.title || record.value.feedUrl,
              feedUrl: resolvedFeedUrl,
              siteUrl: resolvedSiteUrl,
              category: record.value.category,
              tags: record.value.tags || [],
              updatedAt: record.value.updatedAt,
              localUpdatedAt: Date.now(),
              sourceType: record.value.sourceType as Subscription['sourceType'],
              subjectDid: record.value.subjectDid,
              customTitle: record.value.customTitle,
              customIconUrl: record.value.customIconUrl,
              keepPrivate: record.value.keepPrivate,
            });
          }
        }
      }

      return result;
    } catch (e) {
      console.error('Failed to sync subscriptions:', e);
      return result;
    }
  }

  /**
   * Force refresh all feeds (bypass cache)
   */
  async function forceRefresh(): Promise<void> {
    phase = 'refreshing';

    try {
      await forceRefreshAllFeeds(liveDb.subscriptions, articlesStore.savedGuids);
      lastRefreshAt = Date.now();
      // Persist to IndexedDB for service worker and cross-session access
      setMetadata(LAST_REFRESH_KEY, lastRefreshAt);
    } catch (e) {
      console.error('Force refresh failed:', e);
    } finally {
      phase = 'ready';
    }
  }

  /**
   * Reset app state (for logout)
   */
  async function reset(): Promise<void> {
    phase = 'idle';
    error = null;
    lastRefreshAt = null;
    feedStatusStore.clearAll();
    articlesStore.resetPagination();
  }

  /**
   * Check if a refresh is needed (stale data)
   */
  function isStale(thresholdMs: number = 5 * 60 * 1000): boolean {
    if (!lastRefreshAt) return true;
    return Date.now() - lastRefreshAt > thresholdMs;
  }

  /**
   * One-time migration: push existing local customTitle/customIconUrl to backend
   */
  async function migrateCustomFieldsToBackend(): Promise<void> {
    try {
      const migrated = await getMetadata<boolean>('customFieldsMigrated');
      if (migrated) return;

      const subsWithCustomFields = liveDb.subscriptions.filter(
        (s) => s.customTitle || s.customIconUrl
      );

      if (subsWithCustomFields.length > 0) {
        console.log(
          `[Migration] Pushing ${subsWithCustomFields.length} custom field(s) to backend...`
        );
        await Promise.all(
          subsWithCustomFields.map((sub) =>
            api
              .updateSubscription(sub.rkey, {
                customTitle: sub.customTitle ?? null,
                customIconUrl: sub.customIconUrl ?? null,
              })
              .catch((err) => {
                console.error(`[Migration] Failed to push custom fields for ${sub.rkey}:`, err);
              })
          )
        );
      }

      await setMetadata('customFieldsMigrated', true);
    } catch (err) {
      console.error('[Migration] Custom fields migration failed:', err);
    }
  }

  return {
    // State
    get phase() {
      return phase;
    },
    get error() {
      return error;
    },
    get lastRefreshAt() {
      return lastRefreshAt;
    },

    // Derived
    get isInitialized() {
      return isInitialized;
    },
    get isBusy() {
      return isBusy;
    },
    get isHydrating() {
      return isHydrating;
    },
    get isRefreshing() {
      return isRefreshing;
    },
    get hasError() {
      return hasError;
    },

    // Actions
    initialize,
    refreshFromBackend,
    syncSubscriptions,
    forceRefresh,
    reset,
    isStale,
  };
}

export const appManager = createAppManager();
