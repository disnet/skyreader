<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { feedStatusStore } from '$lib/stores/feedStatus.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { fetchSingleFeed, fetchAllDocuments } from '$lib/services/feedFetcher';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { profileService } from '$lib/services/profiles';
  import { api, SubscriptionLimitError } from '$lib/services/api';
  import { isNewsletterSubscription, newsletterSender } from '$lib/utils/newsletters';
  import { isPushSubscription } from '$lib/utils/pushFeeds';
  import { isBskySourceSubscription } from '$lib/utils/bskySources';
  import { getSourceDisplay, isLinkblogPublication } from '$lib/utils/sourceDisplay';
  import { findCrossTypeDuplicates } from '$lib/services/subscriptionDedup';
  import { loadDismissedUnifyHosts, dismissUnifyHost } from '$lib/services/unifyDismiss';
  import Icon from '$lib/components/Icon.svelte';
  import UnifyNotice from '$lib/components/UnifyNotice.svelte';
  import StaticPageChrome from '$lib/components/feed/StaticPageChrome.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import EditFeedModal from '$lib/components/EditFeedModal.svelte';
  import SourceRow from '$lib/components/sources/SourceRow.svelte';
  import SourceList from '$lib/components/sources/SourceList.svelte';
  import ScopeTabs from '$lib/components/sources/ScopeTabs.svelte';
  import SourcesToolbar from '$lib/components/sources/SourcesToolbar.svelte';
  import BulkActionBar from '$lib/components/sources/BulkActionBar.svelte';
  import FolderHeader from '$lib/components/sources/FolderHeader.svelte';
  import FolderDuplicatesNotice from '$lib/components/sources/FolderDuplicatesNotice.svelte';
  import { renameFolder } from '$lib/stores/folders.svelte';
  import {
    folderCounts,
    folderTarget,
    caseDuplicateFolders,
    type CaseDuplicate,
  } from '$lib/utils/folders';
  import SourceSectionHeader from '$lib/components/sources/SourceSectionHeader.svelte';
  import SourcesDiscovery, {
    type AuthorPublication,
  } from '$lib/components/sources/SourcesDiscovery.svelte';
  import FollowsSourceRow from '$lib/components/sources/FollowsSourceRow.svelte';
  import BlueskySavesSourceRows from '$lib/components/sources/BlueskySavesSourceRows.svelte';
  import LimitNotice from '$lib/components/LimitNotice.svelte';
  import { feedLimitLine } from '$lib/utils/limitCopy';
  import { downloadOPML, inOPML } from '$lib/utils/opml-exporter';

  import type { Subscription, BlueskyProfile } from '$lib/types';

  interface DetectedPublication {
    uri: string;
    name: string;
    url: string;
    description?: string;
    iconUrl?: string;
  }

  interface DetectedContent {
    publications: DetectedPublication[];
    loading: boolean;
  }

  // -- State --
  let searchQuery = $state('');
  let editingSubscription = $state<Subscription | null>(null);
  let editModalOpen = $state(false);
  let selectedIds = $state<Set<number>>(new Set());
  let profiles = $state<Map<string, BlueskyProfile>>(new Map());
  let detectedContent = $state<Map<string, DetectedContent>>(new Map());

  // -- Parked feeds: PDS records over the plan's active capacity. Saved to the
  // account and portable, just not serviced or shown in the reader until the user
  // reactivates one (which requires a free active slot). --
  interface ParkedRecord {
    rkey: string;
    title: string;
    subtitle: string;
    iconUrl: string | null;
    fallbackIcon: string;
  }
  let parkedFeeds = $state<ParkedRecord[]>([]);
  let parkedError = $state<string | null>(null);

  // -- Scope: which kind of source the list shows. Replaces the per-section
  // collapse toggles: one control, and parked feeds get a place in it. --
  type Scope = 'all' | 'atmosphere' | 'web' | 'newsletters' | 'pushed' | 'parked';
  let scope = $state<Scope>('all');

  // Checkboxes only appear once the reader asks to select; the everyday list
  // stays quiet. Any source can be selected, and so filed in a folder.
  let selecting = $state(false);

  function stopSelecting() {
    selecting = false;
    selectedIds = new Set();
  }

  // -- Unify duplicates: a site followed both by RSS and on standard.site.
  // "Keep both" dismissals are persisted by host so the notice doesn't nag. --
  let dismissedUnifyHosts = $state<Set<string>>(new Set());

  function dismissUnify(host: string) {
    dismissUnifyHost(host);
    dismissedUnifyHosts = new Set(dismissedUnifyHosts).add(host);
  }

  // Pairs where the same publication is followed by RSS and on standard.site,
  // minus any host the user chose to keep both copies of.
  let unifyPairs = $derived(
    findCrossTypeDuplicates(subscriptionsStore.subscriptions).filter(
      (p) => !dismissedUnifyHosts.has(p.host)
    )
  );

  // Resolve a duplicate by dropping the subscription the user didn't keep.
  // "Keep both" instead persists a dismissal via dismissUnify.
  async function dropSubscription(id: number | undefined) {
    if (id == null) return;
    await subscriptionsStore.remove(id);
  }

  const CONTENT_CACHE_KEY = 'skyreader:detected-content';
  type CachedContent = Omit<DetectedContent, 'loading'>;

  function loadContentCache(): Map<string, CachedContent> {
    try {
      const raw = localStorage.getItem(CONTENT_CACHE_KEY);
      if (!raw) return new Map();
      const obj = JSON.parse(raw) as Record<string, CachedContent>;
      return new Map(Object.entries(obj));
    } catch {
      return new Map();
    }
  }

  function saveContentCache(did: string, content: CachedContent) {
    try {
      const existing = loadContentCache();
      existing.set(did, content);
      const obj: Record<string, CachedContent> = {};
      for (const [k, v] of existing) {
        obj[k] = v;
      }
      localStorage.setItem(CONTENT_CACHE_KEY, JSON.stringify(obj));
    } catch {
      // localStorage full or unavailable
    }
  }

  // -- The Atmosphere: AT Proto sources, one row each, ordered by person --
  interface AtmosphereRow {
    sub: Subscription;
    handle: string;
    name: string;
    avatarUrl: string | null;
  }

  function isAtmosphere(sub: Subscription): boolean {
    return (
      !!sub.subjectDid &&
      (sub.sourceType === 'atproto.documents' || sub.sourceType === 'atproto.collection')
    );
  }

  let atmosphereRows = $derived.by((): AtmosphereRow[] => {
    const rows: AtmosphereRow[] = [];
    for (const sub of subscriptionsStore.subscriptions) {
      if (!isAtmosphere(sub)) continue;
      const profile = profiles.get(sub.subjectDid!);
      rows.push({
        sub,
        handle: profile?.handle || sub.subjectDid!,
        name: profile?.displayName || profile?.handle || sub.subjectDid!,
        avatarUrl: profile?.avatar ?? null,
      });
    }
    rows.sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        (a.sub.customTitle || a.sub.title).localeCompare(b.sub.customTitle || b.sub.title)
    );
    return rows;
  });

  // Publications on those same accounts that the reader hasn't added. They used
  // to sit faded inside the reader's own list; they're suggestions, so they go
  // to Find more with the rest.
  let authorPublications = $derived.by((): AuthorPublication[] => {
    const out: AuthorPublication[] = [];
    const subscribedUris = new Set(
      subscriptionsStore.subscriptions
        .filter((s) => s.sourceType === 'atproto.documents' && s.feedUrl)
        .map((s) => s.feedUrl as string)
    );
    for (const [did, content] of detectedContent) {
      if (!atprotoDids.includes(did)) continue;
      const profile = profiles.get(did);
      for (const pub of content.publications) {
        if (subscribedUris.has(pub.uri)) continue;
        out.push({
          did,
          handle: profile?.handle || did,
          avatarUrl: profile?.avatar ?? null,
          uri: pub.uri,
          name: pub.name,
          url: pub.url,
          iconUrl: pub.iconUrl,
        });
      }
    }
    return out;
  });

  // -- The Web: RSS feeds --
  let websites = $derived.by(() => {
    return [...subscriptionsStore.subscriptions]
      .filter((s) => !s.sourceType || s.sourceType === 'rss')
      .sort((a, b) => (a.customTitle || a.title).localeCompare(b.customTitle || b.title));
  });

  // -- Newsletters: mail to the reader's private address, one row per sender --
  let newsletters = $derived(
    subscriptionsStore.subscriptions
      .filter(isNewsletterSubscription)
      .sort((a, b) => (a.customTitle || a.title).localeCompare(b.customTitle || b.title))
  );

  // -- Your feeds: push feeds an AI app or script posts to, one row per name --
  let pushFeeds = $derived(
    subscriptionsStore.subscriptions
      .filter(isPushSubscription)
      .sort((a, b) => (a.customTitle || a.title).localeCompare(b.customTitle || b.title))
  );

  // A section's sources, by the reader's folders (sorted), then those in none.
  // Any kind of source can be filed in a folder.
  interface FolderGroup<T> {
    name: string;
    items: T[];
  }

  function groupByFolder<T>(
    items: T[],
    subOf: (item: T) => Subscription
  ): { folders: FolderGroup<T>[]; loose: T[] } {
    const byFolder = new Map<string, T[]>();
    const loose: T[] = [];
    for (const item of items) {
      // Trimmed, as the Sources filter and channels read it.
      const folder = subOf(item).category?.trim();
      if (folder) {
        const list = byFolder.get(folder) ?? [];
        list.push(item);
        byFolder.set(folder, list);
      } else {
        loose.push(item);
      }
    }
    const folders = [...byFolder.entries()]
      .map(([name, list]) => ({ name, items: list }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { folders, loose };
  }

  // Your Bluesky likes and bookmarks, once added. Their rows are fixed at the
  // top of the Atmosphere; they're here so they can be selected too.
  let bskySubs = $derived(subscriptionsStore.subscriptions.filter(isBskySourceSubscription));

  // -- Filtering --
  let filteredAtmosphere = $derived(
    searchQuery
      ? atmosphereRows.filter((r) => {
          const q = searchQuery.toLowerCase();
          return (
            r.name.toLowerCase().includes(q) ||
            r.handle.toLowerCase().includes(q) ||
            (r.sub.customTitle || r.sub.title).toLowerCase().includes(q) ||
            (r.sub.siteUrl || '').toLowerCase().includes(q)
          );
        })
      : atmosphereRows
  );

  let filteredNewsletters = $derived(
    searchQuery
      ? newsletters.filter((s) => {
          const q = searchQuery.toLowerCase();
          return (
            (s.customTitle || s.title).toLowerCase().includes(q) ||
            (newsletterSender(s.feedUrl) || '').includes(q)
          );
        })
      : newsletters
  );

  let filteredWebsites = $derived(
    searchQuery
      ? websites.filter((s) => {
          const q = searchQuery.toLowerCase();
          return (
            (s.customTitle || s.title).toLowerCase().includes(q) ||
            (s.feedUrl || '').toLowerCase().includes(q) ||
            (s.siteUrl || '').toLowerCase().includes(q)
          );
        })
      : websites
  );

  let filteredPushFeeds = $derived(
    searchQuery
      ? pushFeeds.filter((s) =>
          (s.customTitle || s.title).toLowerCase().includes(searchQuery.toLowerCase())
        )
      : pushFeeds
  );

  let atmosphereByFolder = $derived(groupByFolder(filteredAtmosphere, (r) => r.sub));
  let websitesByFolder = $derived(groupByFolder(filteredWebsites, (s) => s));
  let newslettersByFolder = $derived(groupByFolder(filteredNewsletters, (s) => s));

  let filteredParked = $derived(
    searchQuery
      ? parkedFeeds.filter((p) => {
          const q = searchQuery.toLowerCase();
          return p.title.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q);
        })
      : parkedFeeds
  );

  let hasNoSources = $derived(
    websites.length === 0 &&
      atmosphereRows.length === 0 &&
      newsletters.length === 0 &&
      pushFeeds.length === 0
  );

  // Only offer the scope control when there's more than one kind to choose from.
  let scopes = $derived(
    (
      [
        {
          id: 'all',
          label: 'All',
          count: websites.length + atmosphereRows.length + newsletters.length + pushFeeds.length,
        },
        { id: 'atmosphere', label: 'Atmosphere', count: atmosphereRows.length },
        { id: 'web', label: 'Web', count: websites.length },
        { id: 'newsletters', label: 'Newsletters', count: newsletters.length },
        { id: 'pushed', label: 'Your feeds', count: pushFeeds.length },
        { id: 'parked', label: 'Parked', count: parkedFeeds.length },
      ] as { id: Scope; label: string; count: number }[]
    ).filter((s) => s.id === 'all' || s.count > 0)
  );

  // A scope that empties out (the last parked feed reactivated) falls back to All.
  $effect(() => {
    if (!scopes.some((s) => s.id === scope)) scope = 'all';
  });

  let showAtmosphere = $derived(scope === 'all' || scope === 'atmosphere');
  let showWeb = $derived(scope === 'all' || scope === 'web');
  let showNewsletters = $derived(scope === 'all' || scope === 'newsletters');
  let showPushFeeds = $derived(scope === 'all' || scope === 'pushed');
  let showParked = $derived(scope === 'all' || scope === 'parked');

  let noMatches = $derived(
    !!searchQuery &&
      (!showAtmosphere || filteredAtmosphere.length === 0) &&
      (!showWeb || filteredWebsites.length === 0) &&
      (!showNewsletters || filteredNewsletters.length === 0) &&
      (!showPushFeeds || filteredPushFeeds.length === 0) &&
      (!showParked || filteredParked.length === 0)
  );

  // -- Selection: every source the list shows, whatever its kind --
  // The Bluesky likes/bookmarks rows show only when not searching.
  let showBskyRows = $derived(showAtmosphere && !searchQuery);

  let allVisibleIds = $derived.by(() => {
    const subs: Subscription[] = [];
    if (showBskyRows) subs.push(...bskySubs);
    if (showAtmosphere) subs.push(...filteredAtmosphere.map((r) => r.sub));
    if (showWeb) subs.push(...filteredWebsites);
    if (showNewsletters) subs.push(...filteredNewsletters);
    if (showPushFeeds) subs.push(...filteredPushFeeds);
    const ids: number[] = [];
    for (const s of subs) {
      if (s.id != null) ids.push(s.id);
    }
    return ids;
  });

  // What Select can act on in this scope, search aside (so the control doesn't
  // flicker away while typing).
  let canSelect = $derived(
    (showAtmosphere && (atmosphereRows.length > 0 || bskySubs.length > 0)) ||
      (showWeb && websites.length > 0) ||
      (showNewsletters && newsletters.length > 0) ||
      (showPushFeeds && pushFeeds.length > 0)
  );

  // A source that leaves view (another scope, or a search) leaves the
  // selection, so a bulk action never touches a source the reader can't see.
  $effect(() => {
    const visible = new Set(allVisibleIds);
    const current = untrack(() => selectedIds);
    if ([...current].some((id) => !visible.has(id))) {
      selectedIds = new Set([...current].filter((id) => visible.has(id)));
    }
  });

  // A scope with nothing to select (Parked) leaves select mode.
  $effect(() => {
    if (!canSelect) selecting = false;
  });

  let allSelected = $derived(
    allVisibleIds.length > 0 && allVisibleIds.every((id) => selectedIds.has(id))
  );
  let selectionCount = $derived(selectedIds.size);

  function toggleSelectAll() {
    selectedIds = allSelected ? new Set() : new Set(allVisibleIds);
  }

  function toggleSelect(id: number) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds = next;
  }

  // -- Actions --
  function handleEdit(sub: Subscription) {
    editingSubscription = sub;
    editModalOpen = true;
  }

  // What removing costs, beyond the source itself. A newsletter can't be
  // unsubscribed at the source from here, so removing one blocks its sender
  // (unblock from Settings → Newsletters).
  function removeNote(sub: Subscription): string | null {
    if (isNewsletterSubscription(sub)) return 'Its mail will stop reaching Skyreader.';
    if (isPushSubscription(sub))
      return "If an app posts to it again, it comes back. To stop that, revoke the app's password or disconnect it in Settings.";
    return null;
  }

  // `confirmed`: the row's phone menu already asked, with a second tap.
  async function handleRemove(sub: Subscription, confirmed = false) {
    const note = removeNote(sub);
    const prompt = `Remove "${sub.customTitle || sub.title}"?${note ? ` ${note}` : ''}`;
    if (sub.id && (confirmed || confirm(prompt))) {
      await subscriptionsStore.remove(sub.id);
    }
  }

  function closeEditModal() {
    editModalOpen = false;
    editingSubscription = null;
  }

  function getFaviconUrl(sub: Subscription): string | null {
    if (sub.customIconUrl) return sub.customIconUrl;
    const url = sub.siteUrl || sub.feedUrl;
    if (!url) return null;
    try {
      const host = new URL(url).hostname;
      // A newsletter or push feed's own url names no site.
      return host ? `https://icons.duckduckgo.com/ip3/${host}.ico` : null;
    } catch {
      return null;
    }
  }

  function getSubtitle(sub: Subscription): string {
    if (!sub.sourceType || sub.sourceType === 'rss') {
      try {
        return new URL(sub.siteUrl || sub.feedUrl || '').hostname;
      } catch {
        return '';
      }
    }
    return '';
  }

  // Strip protocol/trailing slash so a publication URL reads cleanly inline.
  function formatPublicationUrl(url: string): string {
    return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  // Subtitle for a subscribed Atmosphere source: whose it is, then what it is.
  // With no per-person header above the rows, the handle always leads.
  function getAtmosphereSubtitle(sub: Subscription, handle: string): string {
    const who = handle.startsWith('did:') ? handle : '@' + handle;
    if (sub.sourceType === 'atproto.collection') return `${who} · Collection`;
    if (isLinkblogPublication(sub.feedUrl, sub.siteUrl)) return `${who} · Linkblog`;
    return sub.siteUrl ? `${who} · ${formatPublicationUrl(sub.siteUrl)}` : who;
  }

  // -- Bulk operations --
  // Bumped when a bulk remove takes out your Bluesky likes or bookmarks, so
  // their rows re-read whether they're on.
  let bskyRowsVersion = $state(0);

  async function bulkDelete() {
    const count = selectionCount;
    const subs = [...selectedIds].map((id) => subscriptionsStore.getById(id));
    const prompt = subs.some((sub) => sub && isNewsletterSubscription(sub))
      ? `Remove ${count} source${count > 1 ? 's' : ''}? Mail from the newsletters among them will stop reaching Skyreader.`
      : `Remove ${count} source${count > 1 ? 's' : ''}?`;
    if (!confirm(prompt)) return;
    try {
      for (const id of [...selectedIds]) {
        await subscriptionsStore.remove(id);
      }
    } finally {
      if (subs.some((sub) => sub && isBskySourceSubscription(sub))) bskyRowsVersion++;
      stopSelecting();
    }
  }

  // Every folder, trimmed, with how many sources it holds across all sections.
  let folderSizes = $derived(folderCounts(subscriptionsStore.subscriptions));
  let folders = $derived([...folderSizes.keys()].sort((a, b) => a.localeCompare(b)));
  let folderDuplicates = $derived(caseDuplicateFolders(subscriptionsStore.subscriptions));
  let folderError = $state<string | null>(null);

  // Rename a folder, or merge it into the folder `to` already names (each of
  // `from`). Says how many sources couldn't move, if any.
  async function moveFolders(from: string[], to: string) {
    folderError = null;
    let failed = 0;
    try {
      for (const name of from) failed += (await renameFolder(name, to)).failed;
    } catch (err) {
      console.error('[Sources] Folder rename failed:', err);
      folderError = `Couldn’t finish moving sources to “${to}”. Try again in a moment.`;
      return;
    }
    if (failed > 0) {
      folderError = `${failed} source${failed > 1 ? 's' : ''} couldn’t move to “${to}”. Try again in a moment.`;
    }
  }

  async function mergeDuplicates(set: CaseDuplicate) {
    await moveFolders(set.others, set.keep);
  }

  let selectedHasCategory = $derived.by(() => {
    for (const id of selectedIds) {
      const sub = subscriptionsStore.getById(id);
      if (sub?.category) return true;
    }
    return false;
  });

  async function assignToFolder(folderName: string) {
    // A new folder spelled like one the reader has but for case joins it.
    await subscriptionsStore.bulkUpdateLocal([...selectedIds], {
      category: folderTarget(folderName, folders),
    });
    selectedIds = new Set();
  }

  async function removeFromFolder() {
    await subscriptionsStore.bulkUpdateLocal([...selectedIds], {
      category: null,
    });
    selectedIds = new Set();
  }

  // -- Parked feeds --
  async function loadParked() {
    try {
      const res = await api.getParkedSubscriptions();
      parkedFeeds = res.records.map((r) => {
        const v = r.value;
        const isAtProto = (v.sourceType || '').startsWith('atproto.');
        const display = getSourceDisplay(v.sourceType as Subscription['sourceType'], v.feedUrl);
        let subtitle = '';
        if (!isAtProto) {
          try {
            subtitle = new URL(v.feedUrl).hostname;
          } catch {
            subtitle = v.feedUrl;
          }
        } else {
          subtitle = isLinkblogPublication(v.feedUrl)
            ? 'linkblog'
            : formatPublicationUrl(v.feedUrl);
        }
        return {
          rkey: r.uri.split('/').pop() || '',
          title: v.customTitle || v.title || v.feedUrl,
          subtitle,
          iconUrl: v.customIconUrl || null,
          fallbackIcon: display.iconName,
        };
      });
    } catch (e) {
      console.error('Failed to load parked feeds:', e);
    }
  }

  async function reactivate(rec: ParkedRecord) {
    parkedError = null;
    try {
      await api.activateSubscription(rec.rkey);
      parkedFeeds = parkedFeeds.filter((p) => p.rkey !== rec.rkey);
      // Now returned by /api/records/list — pull it into the reader and warm it.
      await appManager.syncSubscriptions();
      void fetchAllDocuments(subscriptionsStore.subscriptions);
    } catch (e) {
      // The backend's 403 arrives as a typed error, so this reads the type
      // rather than sniffing the message text for the word "limit".
      parkedError =
        e instanceof SubscriptionLimitError
          ? feedLimitLine(subscriptionsStore.maxSubscriptions, { onSources: true })
          : 'Could not reactivate this feed.';
    }
  }

  // Park an active feed: flips it to parked (kept + portable, just not serviced)
  // and drops it from the reader on resync. Non-destructive — unlike Remove, the
  // PDS record stays, so it can be reactivated later without re-adding.
  async function park(sub: Subscription) {
    try {
      await api.parkSubscription(sub.rkey);
      await appManager.syncSubscriptions();
      await loadParked();
    } catch (e) {
      console.error('Failed to park feed:', e);
    }
  }

  async function removeParked(rec: ParkedRecord, confirmed = false) {
    if (!confirmed && !confirm(`Remove "${rec.title}"? This deletes it from your account.`)) return;
    try {
      await api.deleteSubscription(rec.rkey);
      parkedFeeds = parkedFeeds.filter((p) => p.rkey !== rec.rkey);
    } catch (e) {
      console.error('Failed to remove parked feed:', e);
    }
  }

  onMount(() => {
    dismissedUnifyHosts = loadDismissedUnifyHosts();
    // Seed detected-content from cache so unsubscribed publications show instantly.
    detectedContent = new Map(
      [...loadContentCache().entries()].map(([did, c]) => [did, { ...c, loading: false }])
    );
    void loadParked();
  });

  // The AT Proto accounts we have subscriptions for. Subscriptions sync in
  // after mount, so profile + content fetching must REACT to this set rather
  // than snapshot it once — otherwise a fresh load (empty cache) never resolves
  // names/avatars or detects more of a person's publications.
  let atprotoDids = $derived([
    ...new Set(
      subscriptionsStore.subscriptions.filter((s) => s.subjectDid).map((s) => s.subjectDid!)
    ),
  ]);

  // Plain (non-reactive) guards so the effect fires each request at most once.
  const profilesRequested = new Set<string>();
  const detectRequested = new Set<string>();

  $effect(() => {
    const dids = atprotoDids;
    if (dids.length === 0) return;

    const needProfiles = dids.filter((d) => !profilesRequested.has(d));
    if (needProfiles.length > 0) {
      needProfiles.forEach((d) => profilesRequested.add(d));
      profileService.getProfiles(needProfiles).then((fetched) => {
        const next = new Map(profiles);
        for (const [k, v] of fetched) next.set(k, v);
        profiles = next;
      });
    }

    for (const did of dids) {
      if (detectRequested.has(did)) continue;
      detectRequested.add(did);

      if (!detectedContent.has(did)) {
        const next = new Map(detectedContent);
        next.set(did, { publications: [], loading: true });
        detectedContent = next;
      }

      api
        .detectContent(did)
        .then((result) => {
          const content = { publications: result.publications };
          saveContentCache(did, content);
          const updated = new Map(detectedContent);
          updated.set(did, { ...content, loading: false });
          detectedContent = updated;
        })
        .catch(() => {
          const updated = new Map(detectedContent);
          updated.set(did, {
            publications: detectedContent.get(did)?.publications ?? [],
            loading: false,
          });
          detectedContent = updated;
        });
    }
  });
</script>

<svelte:head>
  <title>Sources - Skyreader</title>
</svelte:head>

<StaticPageChrome title="Manage Sources" />

{#snippet webRow(sub: Subscription)}
  {@const status = sub.feedUrl ? feedStatusStore.getStatus(sub.feedUrl) : undefined}
  <SourceRow
    iconUrl={getFaviconUrl(sub)}
    title={sub.customTitle || sub.title}
    subtitle={getSubtitle(sub)}
    hasError={status?.status === 'error' || status?.status === 'circuit-open'}
    errorDetails={sub.feedUrl ? feedStatusStore.getErrorDetails(sub.feedUrl) : null}
    subscribed={true}
    selected={sub.id != null && selectedIds.has(sub.id)}
    fallbackIcon="rss"
    onToggleSelect={selecting ? () => sub.id && toggleSelect(sub.id) : undefined}
    onEdit={() => handleEdit(sub)}
    onRefresh={() => fetchSingleFeed(sub, true, articlesStore.savedGuids)}
    onPark={() => park(sub)}
    onRemove={(confirmed) => handleRemove(sub, confirmed)}
    removeNote={removeNote(sub)}
  />
{/snippet}

{#snippet atmosphereRow(row: AtmosphereRow)}
  {@const display = getSourceDisplay(row.sub.sourceType, row.sub.feedUrl, row.sub.siteUrl)}
  <SourceRow
    iconUrl={row.sub.customIconUrl || row.avatarUrl}
    iconRound={!row.sub.customIconUrl}
    title={row.sub.customTitle || row.sub.title}
    subtitle={getAtmosphereSubtitle(row.sub, row.handle)}
    subscribed={true}
    selected={row.sub.id != null && selectedIds.has(row.sub.id)}
    fallbackIcon={display.iconName}
    onToggleSelect={selecting ? () => row.sub.id && toggleSelect(row.sub.id) : undefined}
    onRemove={(confirmed) => handleRemove(row.sub, confirmed)}
    removeNote={removeNote(row.sub)}
    onPark={() => park(row.sub)}
    onEdit={row.sub.sourceType === 'atproto.documents' ? () => handleEdit(row.sub) : null}
  />
{/snippet}

{#snippet newsletterRow(sub: Subscription)}
  <SourceRow
    iconUrl={getFaviconUrl(sub)}
    title={sub.customTitle || sub.title}
    subtitle={newsletterSender(sub.feedUrl) ?? ''}
    subscribed={true}
    selected={sub.id != null && selectedIds.has(sub.id)}
    fallbackIcon="mail"
    onToggleSelect={selecting ? () => sub.id && toggleSelect(sub.id) : undefined}
    onEdit={() => handleEdit(sub)}
    onPark={() => park(sub)}
    onRemove={(confirmed) => handleRemove(sub, confirmed)}
    removeNote={removeNote(sub)}
  />
{/snippet}

{#snippet pushFeedRow(sub: Subscription)}
  <SourceRow
    iconUrl={sub.customIconUrl ?? null}
    title={sub.customTitle || sub.title}
    subtitle=""
    subscribed={true}
    selected={sub.id != null && selectedIds.has(sub.id)}
    fallbackIcon="send"
    onToggleSelect={selecting ? () => sub.id && toggleSelect(sub.id) : undefined}
    onEdit={() => handleEdit(sub)}
    onPark={() => park(sub)}
    onRemove={(confirmed) => handleRemove(sub, confirmed)}
    removeNote={removeNote(sub)}
  />
{/snippet}

<div class="sources-page static-page" class:lies-on-ground={newDesign.on}>
  <SourcesToolbar
    {searchQuery}
    onSearchChange={(v) => (searchQuery = v)}
    onAdd={() => sidebarStore.openAddFeedModal()}
  />

  {#if !hasNoSources && (scopes.length > 2 || canSelect)}
    <div class="scope-bar">
      {#if scopes.length > 2}
        <ScopeTabs
          options={scopes}
          value={scope}
          label="Show sources"
          onchange={(id) => (scope = id)}
        />
      {/if}
      <span class="scope-gap"></span>
      {#if !selecting && subscriptionsStore.subscriptions.some(inOPML)}
        <button class="scope-action" onclick={() => downloadOPML(subscriptionsStore.subscriptions)}>
          Export OPML
        </button>
      {/if}
      {#if canSelect}
        <button
          class="scope-action"
          aria-pressed={selecting}
          onclick={() => (selecting ? stopSelecting() : (selecting = true))}
        >
          {selecting ? 'Done' : 'Select'}
        </button>
      {/if}
    </div>
  {/if}

  {#if selecting && allVisibleIds.length > 0}
    <div class="select-all-row">
      <label class="select-all">
        <input type="checkbox" checked={allSelected} onchange={toggleSelectAll} />
        Select all
      </label>
    </div>
  {/if}

  {#if selectionCount > 0}
    <BulkActionBar
      {selectionCount}
      {folders}
      hasCategory={selectedHasCategory}
      onAssignToFolder={assignToFolder}
      onRemoveFromFolder={removeFromFolder}
      onBulkDelete={bulkDelete}
      onClearSelection={() => (selectedIds = new Set())}
    />
  {/if}

  {#if folderError}
    <p class="folder-error" role="alert">{folderError}</p>
  {/if}

  {#if folderDuplicates.length > 0 && !selecting}
    <FolderDuplicatesNotice sets={folderDuplicates} onMerge={mergeDuplicates} />
  {/if}

  {#if unifyPairs.length > 0}
    <div class="unify-list">
      {#each unifyPairs as pair (`${pair.host}:${pair.rss.id}:${pair.standard.id}`)}
        <UnifyNotice
          {pair}
          onKeepRss={() => dropSubscription(pair.standard.id)}
          onKeepStandard={() => dropSubscription(pair.rss.id)}
          onKeepBoth={() => dismissUnify(pair.host)}
        />
      {/each}
    </div>
  {/if}

  {#if hasNoSources && !searchQuery}
    <!-- First run: no sources yet -->
    <div class="onboarding">
      <h2>Build your library</h2>
      <p>
        Follow RSS feeds, standard.site blogs, and the linkblogs of people you know on Bluesky. Use <strong
          >Add source</strong
        > above, or start from the suggestions below.
      </p>
    </div>
    <section class="sources-section">
      <SourceSectionHeader title="The Atmosphere" />
      <SourceList>
        <FollowsSourceRow />
        <BlueskySavesSourceRows />
      </SourceList>
    </section>
  {:else}
    {#if noMatches}
      <p class="section-empty">No sources match “{searchQuery}”.</p>
    {/if}

    <!-- THE ATMOSPHERE -->
    {#if showAtmosphere && (!searchQuery || filteredAtmosphere.length > 0)}
      <section class="sources-section">
        <SourceSectionHeader title="The Atmosphere" count={atmosphereRows.length} />
        {#if showBskyRows}
          <SourceList>
            <FollowsSourceRow />
            {#key bskyRowsVersion}
              <BlueskySavesSourceRows
                {selecting}
                {selectedIds}
                onToggleSelect={(id) => toggleSelect(id)}
              />
            {/key}
          </SourceList>
        {/if}
        {#each atmosphereByFolder.folders as folder (folder.name)}
          <SourceList>
            {#snippet header()}
              <FolderHeader
                name={folder.name}
                count={folder.items.length}
                folders={folderSizes}
                onRename={(to) => moveFolders([folder.name], to)}
              />
            {/snippet}
            {#each folder.items as row (row.sub.rkey)}
              {@render atmosphereRow(row)}
            {/each}
          </SourceList>
        {/each}
        {#if atmosphereByFolder.loose.length > 0}
          <SourceList
            label={atmosphereByFolder.folders.length > 0 ? 'Not in a folder' : null}
            count={atmosphereByFolder.loose.length}
          >
            {#each atmosphereByFolder.loose as row (row.sub.rkey)}
              {@render atmosphereRow(row)}
            {/each}
          </SourceList>
        {/if}
        {#if atmosphereRows.length === 0 && !searchQuery}
          <p class="section-note">
            No blogs or linkblogs yet. Find people in <strong>Find more</strong> below.
          </p>
        {/if}
      </section>
    {/if}

    <!-- THE WEB -->
    {#if showWeb && (!searchQuery || filteredWebsites.length > 0)}
      <section class="sources-section">
        <SourceSectionHeader title="The Web" count={websites.length} />
        {#each websitesByFolder.folders as folder (folder.name)}
          <SourceList>
            {#snippet header()}
              <FolderHeader
                name={folder.name}
                count={folder.items.length}
                folders={folderSizes}
                onRename={(to) => moveFolders([folder.name], to)}
              />
            {/snippet}
            {#each folder.items as sub (sub.id)}
              {@render webRow(sub)}
            {/each}
          </SourceList>
        {/each}
        {#if websitesByFolder.loose.length > 0}
          <SourceList
            label={websitesByFolder.folders.length > 0 ? 'Not in a folder' : null}
            count={websitesByFolder.loose.length}
          >
            {#each websitesByFolder.loose as sub (sub.id)}
              {@render webRow(sub)}
            {/each}
          </SourceList>
        {/if}
        {#if websites.length === 0 && !searchQuery}
          <p class="section-note">
            No RSS feeds yet. Use <strong>Add source → RSS feed</strong> to follow a blog or site.
          </p>
        {/if}
      </section>
    {/if}

    <!-- NEWSLETTERS: created by mail arriving at the reader's address, so
         there's nothing to add or refresh here. Removing one blocks its sender. -->
    {#if showNewsletters && newsletters.length > 0 && (!searchQuery || filteredNewsletters.length > 0)}
      <section class="sources-section">
        <SourceSectionHeader title="Newsletters" count={newsletters.length} />
        {#each newslettersByFolder.folders as folder (folder.name)}
          <SourceList>
            {#snippet header()}
              <FolderHeader
                name={folder.name}
                count={folder.items.length}
                folders={folderSizes}
                onRename={(to) => moveFolders([folder.name], to)}
              />
            {/snippet}
            {#each folder.items as sub (sub.id)}
              {@render newsletterRow(sub)}
            {/each}
          </SourceList>
        {/each}
        {#if newslettersByFolder.loose.length > 0}
          <SourceList
            label={newslettersByFolder.folders.length > 0 ? 'Not in a folder' : null}
            count={newslettersByFolder.folders.length > 0 ? newslettersByFolder.loose.length : null}
          >
            {#each newslettersByFolder.loose as sub (sub.id)}
              {@render newsletterRow(sub)}
            {/each}
          </SourceList>
        {/if}
        <p class="section-note">
          Your newsletter address is in <a href="/settings/newsletters">Settings</a>. Removing a
          newsletter here stops its mail reaching Skyreader.
        </p>
      </section>
    {/if}

    <!-- YOUR FEEDS: push feeds, made by an AI app or script posting to them, so
         there's nothing to add or refresh here. -->
    {#if showPushFeeds && pushFeeds.length > 0 && (!searchQuery || filteredPushFeeds.length > 0)}
      <section class="sources-section">
        <SourceSectionHeader title="Your feeds" count={pushFeeds.length} />
        <SourceList label={null} count={null}>
          {#each filteredPushFeeds as sub (sub.id)}
            {@render pushFeedRow(sub)}
          {/each}
        </SourceList>
        <p class="section-note">
          Feeds your AI apps and scripts post to. Who can post is in
          <a href="/settings/ai-apps">Settings</a>.
        </p>
      </section>
    {/if}
  {/if}

  <!-- PARKED: feeds over the active limit, or parked by hand. Saved and
       portable, just not fetched. -->
  {#if showParked && filteredParked.length > 0}
    <section class="sources-section">
      <SourceSectionHeader title="Parked" count={parkedFeeds.length} />
      <!-- The upgrade prompt belongs here only when the cap is what put these
           feeds here. A reader can also park a feed by hand at any count, and
           telling someone with 3 of 100 feeds that they're over their limit is
           both false and a pitch for a plan they don't need. -->
      {#if !subscriptionsStore.canAddMore}
        <div class="parked-notice">
          <LimitNotice kind="feeds">
            <p>
              Over your {subscriptionsStore.maxSubscriptions}-feed active limit. These stay saved to
              your account. Reactivate one to read it, parking or removing an active feed first if
              you're full.
            </p>
          </LimitNotice>
        </div>
      {:else}
        <p class="section-note above">
          Kept on your account, just not fetched. Reactivate one to read it again.
        </p>
      {/if}
      {#if parkedError}
        <p class="parked-error">{parkedError}</p>
      {/if}
      <SourceList>
        {#each filteredParked as rec (rec.rkey)}
          <SourceRow
            iconUrl={rec.iconUrl}
            title={rec.title}
            subtitle={rec.subtitle}
            subscribed={false}
            fallbackIcon={rec.fallbackIcon}
            onReactivate={() => reactivate(rec)}
            onRemove={(confirmed) => removeParked(rec, confirmed)}
            removeNote="This deletes it from your account."
          />
        {/each}
      </SourceList>
    </section>
  {/if}

  <!-- FIND MORE: suggestions come after the reader's own sources, in the same
       rows, so the page is about what you follow first. -->
  {#if !searchQuery && scope === 'all'}
    <SourcesDiscovery {authorPublications} />
  {/if}
</div>

<EditFeedModal open={editModalOpen} subscription={editingSubscription} onclose={closeEditModal} />

<style>
  .sources-page {
    max-width: 640px;
    margin: 0 auto;
    padding: 3.5rem 1rem 5rem;
  }

  @media (--shell-mobile) {
    .sources-page {
      padding-top: 0.5rem;
      padding-bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 5rem);
    }
  }

  .sources-section + .sources-section {
    margin-top: 2rem;
  }

  /* Scope control: which kind of source the list shows, plus Export and Select. */
  .scope-bar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: -0.25rem 0 1.5rem;
  }

  .scope-gap {
    margin-left: auto;
  }

  /* On a phone the kinds of source get a line of their own. */
  @media (max-width: 640px) {
    .scope-bar {
      flex-wrap: wrap;
    }

    .scope-bar > :global([role='tablist']) {
      flex-basis: 100%;
    }
  }

  .scope-action:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .scope-action {
    flex-shrink: 0;
    padding: 0.3125rem 0.5rem;
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-primary);
    background: none;
    border: none;
    border-radius: var(--radius-md, 6px);
    cursor: pointer;
  }

  .scope-action:hover {
    background: var(--color-primary-wash, rgba(0, 102, 204, 0.1));
  }

  .select-all {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
    user-select: none;
  }

  .select-all-row {
    display: flex;
    justify-content: flex-end;
    margin: -1rem 0 1rem;
    padding: 0 0.25rem;
  }

  .select-all input {
    margin: 0;
    cursor: pointer;
  }

  .onboarding {
    padding: 0.5rem 0.25rem 0;
    margin-bottom: 2rem;
  }

  .onboarding h2 {
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-tight);
    margin: 0 0 0.375rem;
  }

  .onboarding p {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    line-height: var(--leading-normal);
    margin: 0;
    max-width: 56ch;
  }

  .onboarding strong,
  .section-note strong {
    font-weight: var(--weight-semibold);
    color: var(--color-text);
  }

  .section-note {
    margin: 0.5rem 0.25rem 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    line-height: var(--leading-normal);
  }

  .section-note.above {
    margin: 0 0.25rem 0.625rem;
  }

  .section-empty {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    margin: 0.5rem 0.25rem 1.5rem;
  }

  .parked-notice {
    margin-bottom: 0.75rem;
  }

  .parked-error {
    font-size: var(--text-xs);
    color: var(--color-error);
    margin: 0 0.25rem 0.5rem;
  }

  .folder-error {
    margin: 0 0.25rem 1rem;
    font-size: var(--text-sm);
    color: var(--color-error, #dc2626);
  }

  /* Unify notice: a site followed both by RSS and on standard.site. */
  .unify-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-bottom: 1.5rem;
  }

  /* Quiet on the ground, where the blue is too faint for small text. */
  :global(html.new-design) .scope-action {
    color: var(--color-text-secondary);
  }

  :global(html.new-design) .scope-action:hover,
  :global(html.new-design) .scope-action[aria-pressed='true'] {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }
</style>
