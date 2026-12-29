<script lang="ts">
  import { LINK_SAVES_HINT } from '$lib/constants/publicApps';
  import { isArchiveFeedSource } from '$lib/utils/newsletters';
  import { appScrollTo } from '$lib/utils/appScroll';
  import { onMount, onDestroy, tick, untrack } from 'svelte';
  import { page } from '$app/stores';
  import { browser } from '$app/environment';
  import { READ_PARAM } from '$lib/utils/readerLink';
  import { auth } from '$lib/stores/auth.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { linkblogStore } from '$lib/stores/linkblog.svelte';
  import { myLinkblogStore } from '$lib/stores/myLinkblog.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { shellToolbar } from '$lib/actions/shell-toolbar';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { feedViewStore } from '$lib/stores/feedView.svelte';
  import { librarySelection } from '$lib/stores/librarySelection.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { unreadCounts } from '$lib/stores/unreadCounts.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { followLinksStore } from '$lib/stores/followLinks.svelte';
  import { searchChannelsStore } from '$lib/stores/searchChannels.svelte';
  import { channelMatchKey } from '$lib/utils/searchChannels';
  import SearchChannelStatus from '$lib/components/feed/SearchChannelStatus.svelte';
  import { followLinkReadKey } from '$lib/utils/followLinks';
  import { markRowRead } from '$lib/utils/markRowRead';
  import { grantFollowsAccess } from '$lib/utils/followsChannel';
  import { appManager } from '$lib/stores/app.svelte';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { viewTitleStore } from '$lib/stores/viewTitle.svelte';
  import { profileService } from '$lib/services/profiles';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LibraryEmptyState from '$lib/components/LibraryEmptyState.svelte';
  import LoadingState from '$lib/components/LoadingState.svelte';
  import { delayedShow } from '$lib/utils/delayedShow.svelte';
  import WelcomePage from '$lib/components/feed/WelcomePage.svelte';
  import FeedPageHeader from '$lib/components/feed/FeedPageHeader.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import FeedTabs from './FeedTabs.svelte';
  import RefreshButton from './RefreshButton.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import FeedListView from '$lib/components/feed/FeedListView.svelte';
  import SitesView from '$lib/components/sites/SitesView.svelte';
  import SavedListView from '$lib/components/feed/SavedListView.svelte';
  import SavedSearchBar from '$lib/components/feed/SavedSearchBar.svelte';
  import EditFeedModal from '$lib/components/EditFeedModal.svelte';
  import FeedErrorNotice from '$lib/components/feed/FeedErrorNotice.svelte';
  import { feedStatusStore } from '$lib/stores/feedStatus.svelte';
  import MobileBottomBar from '$lib/components/feed/MobileBottomBar.svelte';
  import MobileFeedSwitcher from '$lib/components/feed/MobileFeedSwitcher.svelte';
  import { perfBegin, PERF_SHEET_OPEN } from '$lib/utils/perfMarks';
  import MobileFilterSheet from '$lib/components/feed/MobileFilterSheet.svelte';
  import PullToRefresh from '$lib/components/PullToRefresh.svelte';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import NotificationList from '$lib/components/NotificationList.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { useScrollDirection } from '$lib/hooks/useScrollDirection.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import type { Subscription, BlueskyProfile } from '$lib/types';
  import { useScrollMarkAsRead } from '$lib/hooks/useScrollMarkAsRead.svelte';
  import { useFeedKeyboardShortcuts } from '$lib/hooks/useFeedKeyboardShortcuts.svelte';
  import { goto } from '$app/navigation';
  import { channelPath, FEEDS_PATH } from '$lib/utils/viewNav';
  import LinkblogIntro from '$lib/components/feed/LinkblogIntro.svelte';
  import LibraryIntro from '$lib/components/library/LibraryIntro.svelte';
  import QueueControls from '$lib/components/library/QueueControls.svelte';
  import SavedFromBanner from '$lib/components/library/SavedFromBanner.svelte';
  import QueueBacking from '$lib/components/library/QueueBacking.svelte';
  import LinkblogListView from '$lib/components/feed/LinkblogListView.svelte';
  import { shareDraftsStore } from '$lib/stores/shareDrafts.svelte';

  // `linkblog` renders the current user's own linkblog (their shared documents)
  // through the same feed UI as the main feed.
  let { mode = 'feed' }: { mode?: 'feed' | 'linkblog' } = $props();

  // Scroll-hide state — drives the mobile bottom bar's hide-on-scroll. The
  // desktop header stays pinned, so its inline filter/style rows are left open
  // while scrolling (they close on click-outside) rather than snapping shut.
  const scrollDirection = useScrollDirection();
  let feedSwitcherOpen = $state(false);
  let filterSheetOpen = $state(false);
  let notifSheetOpen = $state(false);
  let readerOpen = $state(false);
  let filterSheetInitialTab = $state<'filters' | 'channel'>('filters');
  let editingChannelId = $state<number | null>(null);
  let channelCreateMode = $state(false);
  let channelCreateInitialType = $state<'feed' | 'saved' | null>(null);

  function handleEditChannel(id: number) {
    feedSwitcherOpen = false;
    editingChannelId = id;
    channelCreateMode = false;
    channelCreateInitialType = null;
    filterSheetInitialTab = 'channel';
    filterSheetOpen = true;
  }

  function handleCreateChannel(type: 'feed' | 'saved' = 'feed') {
    feedSwitcherOpen = false;
    editingChannelId = null;
    channelCreateMode = true;
    channelCreateInitialType = type;
    filterSheetInitialTab = 'channel';
    filterSheetOpen = true;
  }

  function scrollToTop() {
    appScrollTo({ top: 0, behavior: 'smooth' });
  }

  let hasActiveFilters = $derived(feedViewStore.hasActiveFilters);

  // Profile for sharer filter title
  let sharerProfile = $state<BlueskyProfile | null>(null);

  // Fetch sharer profile when filter changes
  $effect(() => {
    const sharerDid = feedViewStore.sharerFilter;
    if (sharerDid) {
      profileService.getProfile(sharerDid).then((p) => {
        sharerProfile = p;
      });
    } else {
      sharerProfile = null;
    }
  });

  // Sync URL filters to feedViewStore
  // Use untrack for setFilters to prevent re-running when saved view data changes
  // (syncToolbarToSavedView updates filteredViewsStore which setFilters reads from)
  $effect(() => {
    // The linkblog view isn't URL-param driven; it's set via setMyLinkblogMode.
    if (mode === 'linkblog') return;
    const url = $page.url;
    const typeParam = url.searchParams.get('type');
    const contentType: 'documents' | null = typeParam === 'documents' ? typeParam : null;
    const filters = {
      feed: url.searchParams.get('feed'),
      // The Saved surface is now its own route; treat /saved as the saved view
      // (the legacy ?saved=true still works for old deep links).
      saved: url.pathname === '/saved' ? 'true' : url.searchParams.get('saved'),
      sharer: url.searchParams.get('sharer'),
      following: url.searchParams.get('following'),
      feeds: null,
      contentType,
      view: url.searchParams.get('view'),
      category: url.searchParams.get('category'),
      // A channel is its own filter, so `from` only applies to the Queue itself.
      from:
        url.pathname === '/saved' && !url.searchParams.get('view')
          ? url.searchParams.get('from')
          : null,
    };
    untrack(() => feedViewStore.setFilters(filters));
  });

  // The URL effect above runs before `filteredViewsStore` has hydrated from
  // Dexie (Phase 1) — and long before a channel created on another device
  // arrives from the backend sync (Phase 2) — so a cold load of a `?view=` link
  // misses the channel lookup and leaves the toolbar on defaults. Re-run the
  // apply whenever the channel list changes; it no-ops unless a lookup is
  // actually pending, and the store clears the pending key before its own
  // write-backs so this can't loop.
  $effect(() => {
    void filteredViewsStore.views;
    untrack(() => feedViewStore.applyPendingViewConfig());
  });

  // Canonicalize a linkblog deep link. "Open in Skyreader" on a public linkblog
  // points at /?feed=<publicationUri> (or /?feed=<did>) — a stable, cross-user
  // identifier the page can emit without knowing the visitor's local DB. Once
  // subscriptions hydrate, swap it for the numeric subscription id so the sidebar
  // highlights and subsequent in-app navigation match every other feed link.
  $effect(() => {
    if (mode === 'linkblog') return;
    const feed = $page.url.searchParams.get('feed');
    if (!feed || /^\d+$/.test(feed)) return;
    const subs = subscriptionsStore.subscriptions;
    const match = feed.startsWith('at://')
      ? subs.find((s) => s.sourceType === 'atproto.documents' && s.feedUrl === feed)
      : feed.startsWith('did:')
        ? subs.find((s) => s.sourceType === 'atproto.documents' && s.subjectDid === feed)
        : undefined;
    if (match?.id != null) {
      const url = new URL($page.url);
      url.searchParams.set('feed', String(match.id));
      goto(url.pathname + url.search, { replaceState: true, keepFocus: true, noScroll: true });
    }
  });

  // Tab visibility state
  let lastVisibleTime = $state(Date.now());
  const STALE_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes
  // Floor between delta-only pulls, so a flapping tab doesn't poll.
  const DELTA_MIN_INTERVAL_MS = 60 * 1000;
  // Gentle while-open cadence. A tab left open all afternoon used to observe
  // nothing another device did; this is what makes read state converge without
  // adding a push channel (deliberately out of scope — the delta is cheap and
  // the product is calm).
  const DELTA_POLL_INTERVAL_MS = 5 * 60 * 1000;
  let deltaPollTimer: ReturnType<typeof setInterval> | null = null;

  // Reference to FeedListView or SavedListView component for accessing article elements
  let feedListView = $state<ReturnType<typeof FeedListView> | null>(null);
  let savedListView = $state<ReturnType<typeof SavedListView> | null>(null);
  let sitesView = $state<ReturnType<typeof SitesView> | null>(null);

  let isSavedView = $derived(feedViewStore.isSavedView);

  // Feeds by site is offered for Feeds itself, a folder, and one source it has a
  // page for. A channel or a person's posts are a list. Told by the URL, since
  // the store's filters apply a moment after this mounts.
  let sitesScope = $derived.by((): { rkey: string | null; folder: string | null } | null => {
    if (mode !== 'feed' || $page.url.pathname !== FEEDS_PATH) return null;
    const { searchParams } = $page.url;
    for (const [key, value] of searchParams) {
      if (value && ![READ_PARAM, 'feed', 'category'].includes(key)) return null;
    }
    const feed = searchParams.get('feed');
    if (!feed) {
      if (subscriptionsStore.subscriptions.length === 0) return null;
      return { rkey: null, folder: searchParams.get('category') };
    }
    const sub = subscriptionsStore.byId.get(Number(feed));
    if (!sub || sitesStore.isMissing(sub.rkey)) return null;
    const isSite = isArchiveFeedSource(sub.sourceType) || sub.sourceType === 'atproto.documents';
    return isSite ? { rkey: sub.rkey, folder: null } : null;
  });
  let showSites = $derived(sitesScope !== null && preferences.feedsBySite);

  type FeedLayout = 'sites' | 'list' | 'expanded';
  let layout = $derived<FeedLayout>(
    showSites ? 'sites' : preferences.expandAllItems ? 'expanded' : 'list'
  );

  function setLayout(to: FeedLayout) {
    // A source with no page of its own keeps to the list without giving up on sites elsewhere.
    if (sitesScope) preferences.setFeedsBySite(to === 'sites');
    if (to !== 'sites') preferences.setExpandAllItems(to === 'expanded');
    if (to !== 'expanded') feedViewStore.resetSelection();
  }

  function getArticleElements(): HTMLElement[] {
    if (isSavedView) {
      return savedListView?.getArticleElements() ?? [];
    }
    return feedListView?.getArticleElements() ?? [];
  }

  function scrollToCenter() {
    if (isSavedView) {
      savedListView?.scrollToCenter();
    } else {
      feedListView?.scrollToCenter();
    }
  }

  // Feeds in the new design has no list at its side: channels and sources are tabs over it,
  // or in the sheet a phone's page name opens.
  let showTabs = $derived(newDesign.active && mode === 'feed');

  // Edit modal state
  let editingSubscription = $state<Subscription | null>(null);
  let editModalOpen = $state(false);

  function handleEditFeed(feedId = Number(feedViewStore.feedFilter)) {
    const sub = subscriptionsStore.byId.get(feedId);
    if (sub) {
      editingSubscription = sub;
      editModalOpen = true;
    }
  }

  function openSwitcher() {
    perfBegin(PERF_SHEET_OPEN);
    feedSwitcherOpen = true;
  }

  function openOptions() {
    filterSheetInitialTab = 'filters';
    editingChannelId = feedViewStore.activeFilteredView?.id ?? null;
    channelCreateMode = false;
    filterSheetOpen = true;
  }

  function closeEditModal() {
    editModalOpen = false;
    editingSubscription = null;
  }

  // Get page title based on filter
  let pageTitle = $derived.by(() => {
    if (mode === 'linkblog') return 'Linkblog';
    if (feedViewStore.viewFilter) {
      const fv = feedViewStore.activeFilteredView;
      return fv?.name || 'Channel';
    }
    if (feedViewStore.categoryFilter) {
      return feedViewStore.categoryFilter;
    }
    if (feedViewStore.feedFilter) {
      const sub = subscriptionsStore.byId.get(parseInt(feedViewStore.feedFilter!));
      return sub?.customTitle || sub?.title || 'Feed';
    }
    if (feedViewStore.savedFilter) return 'Queue';
    if (feedViewStore.followingFilter) return 'Following';
    if (feedViewStore.sharerFilter) {
      return sharerProfile?.displayName || sharerProfile?.handle || 'Articles';
    }
    return 'Feeds';
  });

  // On a phone the Queue's name is a menu of what its page can show and do, as
  // the iPhone app's is, so nothing else stands above the list.
  let backingOpen = $state(false);
  let queueChoices = $derived.by(() => {
    if (!mobileStore.isMobile || feedViewStore.isSavedChannel) return undefined;
    const oldest = feedViewStore.currentSortOrder === 'oldest';
    const view = (value: 'inbox' | 'archive', label: string) => ({
      section: 'Show',
      icon: value,
      label,
      active: feedViewStore.savedView === value,
      onclick: () => feedViewStore.setSavedView(value),
    });
    const order = (label: string, icon: string, active: boolean) => ({
      section: 'Sort',
      icon,
      label,
      active,
      onclick: () => {
        if (!active) feedViewStore.toggleSortOrder();
      },
    });
    return [
      view('inbox', 'Inbox'),
      view('archive', 'Archive'),
      order('Newest first', 'arrow-down', !oldest),
      order('Oldest first', 'arrow-up', oldest),
      ...(librarySelection.available
        ? [
            {
              icon: 'check',
              label: librarySelection.active ? 'Done selecting' : 'Select',
              onclick: () =>
                librarySelection.active ? librarySelection.end() : librarySelection.start(),
            },
          ]
        : []),
      ...(saveBackingStore.backing?.provider === 'skyreader'
        ? [
            {
              icon: 'link',
              label: 'Link to Semble or Margin',
              hint: LINK_SAVES_HINT,
              disabled: !syncStore.isOnline,
              onclick: () => (backingOpen = true),
            },
          ]
        : []),
    ];
  });

  // The crawler's error for the single feed being viewed (e.g. the site blocks
  // the fetcher), so a broken feed says so here, not only in Manage Sources.
  let feedErrorDetails = $derived.by(() => {
    if (mode === 'linkblog' || !feedViewStore.feedFilter) return null;
    const feedUrl = subscriptionsStore.byId.get(parseInt(feedViewStore.feedFilter))?.feedUrl;
    return feedUrl ? feedStatusStore.getErrorDetails(feedUrl) : null;
  });

  // Get unread count for the current view
  let viewUnreadCount = $derived.by(() => {
    if (mode === 'linkblog') return 0;
    if (feedViewStore.feedFilter) {
      return unreadCounts.feedCounts.get(parseInt(feedViewStore.feedFilter)) || 0;
    }
    if (feedViewStore.savedFilter) {
      return 0;
    }
    if (feedViewStore.sharerFilter) {
      return unreadCounts.getUnreadForSharer(feedViewStore.sharerFilter);
    }
    if (feedViewStore.followingFilter) {
      return unreadCounts.totalSocial;
    }
    // "All" view
    return unreadCounts.totalArticles + unreadCounts.totalSocial;
  });

  $effect(() => {
    viewTitleStore.set(pageTitle, preferences.showUnreadCounts ? viewUnreadCount : 0);
    return () => viewTitleStore.set('');
  });

  // Mark an item as read by its stable key
  function markItemAsReadByKey(key: string) {
    const items = feedViewStore.currentItems;
    const item = items.find((i) => i.key === key);
    if (item) markRowRead(item);
  }

  // Initialize scroll-to-mark-as-read hook
  const scrollMarkAsRead = useScrollMarkAsRead({
    getArticleElements,
    getItemKey: (index) => feedViewStore.currentItems[index]?.key,
    enabled: () => preferences.scrollToMarkAsRead,
    onMarkAsRead: markItemAsReadByKey,
  });

  // Setup/teardown scroll-to-mark-as-read observer when content changes
  $effect(() => {
    const _items = feedViewStore.currentItems;
    const _enabled = preferences.scrollToMarkAsRead;

    tick().then(() => {
      scrollMarkAsRead.setupObserver();
    });
  });

  async function markAllAsReadInCurrentFeed() {
    if (!feedViewStore.feedFilter) return;

    const feedId = parseInt(feedViewStore.feedFilter);
    const sub = subscriptionsStore.byId.get(feedId);
    if (!sub) return;

    const allFeedArticles = articlesStore.getForSubscription(feedId);

    const articlesToMark = allFeedArticles
      .filter((a) => !itemLabelsStore.isRead(a.guid))
      .map((a) => ({
        subscriptionRkey: sub.rkey,
        articleGuid: a.guid,
        articleUrl: a.url,
        articleTitle: a.title,
      }));

    if (articlesToMark.length === 0) return;

    if (articlesToMark.length > 100) {
      if (!confirm(`Mark ${articlesToMark.length} items as read?`)) return;
    }

    // Track in session sets so items stay visible (greyed out) in unread filter
    feedViewStore.trackItemsAsReadThisSession(
      articlesToMark.map((a) => a.articleGuid),
      []
    );

    // Scoped to the feed so the server marks its whole canonical window, not
    // just the slice this device happens to hold — otherwise another device
    // holding older items would still show them unread after this. Only RSS:
    // atproto sources aren't in the archive and reconcile by digest instead.
    const isRss = isArchiveFeedSource(sub.sourceType);
    await itemLabelsStore.markAllAsRead(
      articlesToMark,
      isRss && sub.feedUrl
        ? { feedUrl: sub.feedUrl, beforeSeq: unreadCounts.serverCountsHead }
        : undefined
    );
  }

  async function markAllAsReadInCurrentView() {
    // A saved search: every match, not just the pages loaded so far.
    if (feedViewStore.isSearchChannel && !(await searchChannelsStore.loadAll())) {
      const id = toastStore.add('');
      toastStore.update(id, 'error', "Some matches didn't load, so they're still unread.");
    }
    // Every follows link, not just the pages the river has loaded so far. Two
    // tries: the reader is waiting on this.
    if (feedViewStore.showFollowLinks && !(await followLinksStore.loadEveryLink(1))) {
      const id = toastStore.add('');
      toastStore.update(
        id,
        'error',
        "Some links from your follows didn't load, so they're still unread."
      );
    }
    // Use all filtered items (not just paginated/displayed) for articles
    const allArticles = feedViewStore.filteredArticles;
    const allDocuments = feedViewStore.displayedDocuments;

    const articlesToMark: Array<{
      subscriptionRkey: string;
      articleGuid: string;
      articleUrl: string;
      articleTitle: string;
    }> = [];
    const documentUrisToTrack: string[] = [];

    for (const article of allArticles) {
      if (!itemLabelsStore.isRead(article.guid)) {
        const sub = subscriptionsStore.byId.get(article.subscriptionId);
        if (sub) {
          articlesToMark.push({
            subscriptionRkey: sub.rkey,
            articleGuid: article.guid,
            articleUrl: article.url,
            articleTitle: article.title,
          });
        }
      }
    }

    for (const doc of allDocuments) {
      if (!itemLabelsStore.isSocialRead(doc.recordUri)) {
        documentUrisToTrack.push(doc.recordUri);
      }
    }

    // Follows links are read like articles, under their own key; there's no
    // subscription behind one. Kept apart from articlesToMark: the whole-view
    // server call below covers subscribed feeds only, so links go per item.
    const linksToMark: typeof articlesToMark = [];
    for (const link of feedViewStore.displayedFollowLinks) {
      const key = followLinkReadKey(link);
      if (!itemLabelsStore.isRead(key)) {
        linksToMark.push({
          subscriptionRkey: '',
          articleGuid: key,
          articleUrl: link.url,
          articleTitle: link.title ?? link.site,
        });
      }
    }

    const totalCount = articlesToMark.length + linksToMark.length + documentUrisToTrack.length;
    if (totalCount === 0) return;

    if (totalCount > 100) {
      if (!confirm(`Mark ${totalCount} items as read?`)) return;
    }

    // Track in session sets so items stay visible (greyed out) in unread filter
    feedViewStore.trackItemsAsReadThisSession(
      [...articlesToMark, ...linksToMark].map((a) => a.articleGuid),
      documentUrisToTrack
    );

    // Build social items for bulk marking
    const socialItemsToMark: Array<{
      type: 'document';
      itemUri: string;
      authorDid: string;
      itemUrl: string;
      itemTitle?: string;
    }> = [];

    for (const doc of allDocuments) {
      if (documentUrisToTrack.includes(doc.recordUri)) {
        socialItemsToMark.push({
          type: 'document',
          itemUri: doc.recordUri,
          authorDid: doc.authorDid,
          itemUrl: doc.canonicalUrl || '',
          itemTitle: doc.title,
        });
      }
    }

    // Mark all using bulk operations
    const promises: Promise<void>[] = [];
    if (articlesToMark.length > 0) {
      // The all-feeds server variant only applies to the unfiltered view: a
      // channel or source filter means the user asked to clear THAT set, and
      // marking every subscribed feed would read as the action doing far more
      // than it said. Filtered views keep the per-item path.
      const wholeView =
        !feedViewStore.feedFilter &&
        !feedViewStore.viewFilter &&
        !feedViewStore.sharerFilter &&
        !feedViewStore.categoryFilter;
      promises.push(
        itemLabelsStore.markAllAsRead(
          articlesToMark,
          wholeView ? { beforeSeq: unreadCounts.serverCountsHead } : undefined
        )
      );
    }
    if (linksToMark.length > 0) {
      promises.push(itemLabelsStore.markAllAsRead(linksToMark));
    }
    if (socialItemsToMark.length > 0) {
      promises.push(itemLabelsStore.markAllSocialAsRead(socialItemsToMark));
    }
    await Promise.all(promises);
  }

  // Keyboard shortcuts hook
  const keyboardShortcuts = useFeedKeyboardShortcuts({
    scrollToCenter,
    markAllAsReadInCurrentFeed,
    openSavedReader: () => savedListView?.openSelectedReader(),
    openFullscreenReader: () => feedListView?.openSelectedReader(),
    sites: () => (showSites ? sitesView : null),
  });

  async function removeFeed(id = Number(feedViewStore.feedFilter)) {
    if (confirm('Are you sure you want to remove this subscription?')) {
      const isOpen = id === Number(feedViewStore.feedFilter);
      await subscriptionsStore.remove(id);
      if (isOpen) goto(FEEDS_PATH);
    }
  }

  async function handleVisibilityChange() {
    if (document.visibilityState === 'visible' && auth.isAuthenticated) {
      // Check if data is actually stale using persisted lastRefreshAt
      if (appManager.isStale(STALE_THRESHOLD_MS)) {
        console.log('Data is stale, refreshing...');
        await appManager.refreshFromBackend();
        feedViewStore.clearReadThisSession();
      } else {
        // Not stale enough for a full refresh, but coming back to this tab is
        // exactly when someone expects their phone's reading to be here. A
        // delta-only pull is two indexed queries that usually return nothing,
        // so it gets a one-minute gate rather than the full refresh's thirty.
        void itemLabelsStore.pullDelta(DELTA_MIN_INTERVAL_MS);
      }
    }
    lastVisibleTime = Date.now();
  }

  // Follows links: for a view that includes the source, and for the "shared by"
  // line on any river card whose article your follows also shared. The store
  // reuses an answer for a few minutes, and a "no permission" one for the
  // session, so this costs nothing per navigation.
  $effect(() => {
    if (mode === 'linkblog' || !auth.isAuthenticated) return;
    untrack(() => void followLinksStore.load());
  });

  // Every link, sorted oldest first or most shared first: no page can be placed
  // until all of them are in. A walk that gave up starts again on the next fresh
  // first page (riverEpoch).
  $effect(() => {
    void followLinksStore.riverEpoch;
    if (feedViewStore.needsEveryFollowLink) untrack(() => void followLinksStore.loadEveryLink());
  });

  async function handleRefreshWithToast() {
    if (showSites) {
      const rkey = sitesScope?.rkey;
      await Promise.all([
        sitesStore.refresh(),
        rkey && sitesStore.loadPosts(rkey),
        appManager.refreshFromBackend(),
      ]);
      return;
    }
    if (feedViewStore.showFollowLinks) void followLinksStore.load(true);
    const newArticles = await appManager.refreshFromBackend();
    feedViewStore.clearReadThisSession();
    if (newArticles > 0) {
      const id = toastStore.add(`${newArticles} new article${newArticles === 1 ? '' : 's'}`);
      toastStore.update(id, 'success');
    } else {
      const id = toastStore.add('All caught up!');
      toastStore.update(id, 'success');
    }
  }

  onMount(async () => {
    if (mode === 'linkblog') {
      feedViewStore.setMyLinkblogMode(true);
      myLinkblogStore.load();
    }

    // Before initialize(), not after: it awaits the network refresh, while the
    // list is already up from the local cache — so j/k and friends did nothing
    // until a sync finished (seconds, on a slow connection). Each shortcut
    // checks for items itself.
    keyboardShortcuts.register();

    if (auth.isAuthenticated) {
      // Use the new centralized app initialization.
      await appManager.initialize();
    }

    scrollMarkAsRead.init();

    document.addEventListener('visibilitychange', handleVisibilityChange);
    lastVisibleTime = Date.now();

    deltaPollTimer = setInterval(() => {
      // Skipped when hidden or offline — pullDelta no-ops offline, and a hidden
      // tab has no one to show the result to (visibilitychange covers the
      // return). Same scheduling shape as the notifications timer.
      if (!auth.isAuthenticated) return;
      if (document.visibilityState !== 'visible') return;
      void itemLabelsStore.pullDelta(DELTA_MIN_INTERVAL_MS);
    }, DELTA_POLL_INTERVAL_MS);
  });

  // The linkblog stream carries unposted drafts alongside published entries, so
  // an empty published set is not an empty page.
  let hasLinkblogDrafts = $derived(mode === 'linkblog' && shareDraftsStore.list.length > 0);

  // The list is empty because something is still loading. A network refresh
  // only counts when there's nothing local to show at all (a first sync, or the
  // shares view, which has no local cache): a view that's empty because it's all
  // read showed a skeleton for the whole refresh, then an empty state anyway.
  let wantSkeleton = $derived(
    (appManager.isHydrating ||
      (appManager.isRefreshing &&
        (feedViewStore.viewMode === 'shares' || articlesStore.allArticles.length === 0)) ||
      (mode === 'linkblog' && myLinkblogStore.loading && !myLinkblogStore.loaded) ||
      (feedViewStore.showFollowLinks && !followLinksStore.loaded && !followLinksStore.error) ||
      (feedViewStore.isSearchChannel &&
        !searchChannelsStore.loaded &&
        !searchChannelsStore.error &&
        syncStore.isOnline)) &&
      feedViewStore.currentItems.length === 0 &&
      !hasLinkblogDrafts
  );
  // Held back briefly: hydrating from IndexedDB usually beats it, and a skeleton
  // that flashes for a frame reads as a glitch, not as loading.
  const showSkeleton = delayedShow(() => wantSkeleton, 150);

  // Is a `?read=` link waiting to be honoured? The reader stack lives inside the
  // list views, so a surface that swaps its list for an empty state would
  // swallow the link — a shared or bookmarked article landing on a feed-less or
  // filtered-empty page would show a bare empty state with an unexplained param
  // still in the address bar. While the param is there the list mounts instead
  // (empty, and covered by the reader anyway); the hook then either opens the
  // article or toasts and strips the param, which brings the empty state back.
  let readerLinkPending = $derived.by(() => {
    // `$page` notifies on every push, pop and navigation and is the trigger; the
    // live location is the truth, because shallow routing moves the address bar
    // without touching `$page.url` (see `useReaderStack`).
    void $page.state;
    if (!browser) return false;
    return new URL(location.href).searchParams.has(READ_PARAM);
  });

  // A saved search's matches come from the server: open the channel's in the
  // store when it's the one showing, again when its query or sources are
  // edited, and let go of it when it isn't showing.
  $effect(() => {
    const view = feedViewStore.activeFilteredView;
    const uuid = view?.uuid;
    const key = channelMatchKey(view);
    const signedIn = auth.isAuthenticated;
    untrack(() => {
      if (uuid && key && signedIn) void searchChannelsStore.open(uuid, key);
      else searchChannelsStore.close();
    });
  });

  // A page of matches the read filter empties isn't the end of the search:
  // fetch the next until something shows or nothing's left.
  $effect(() => {
    if (
      feedViewStore.isSearchChannel &&
      feedViewStore.currentItems.length === 0 &&
      searchChannelsStore.loaded &&
      searchChannelsStore.hasMore &&
      !searchChannelsStore.loadingMore &&
      !searchChannelsStore.moreFailed
    ) {
      untrack(() => void searchChannelsStore.loadMore());
    }
  });

  // Reset selection when any filter changes
  $effect(() => {
    const _ = [
      feedViewStore.feedFilter,
      feedViewStore.savedFilter,
      feedViewStore.sharerFilter,
      feedViewStore.followingFilter,
      feedViewStore.contentTypeFilter,
      feedViewStore.viewFilter,
    ];
    feedViewStore.resetSelection();
  });

  // This page owns the saved search row, so it owns the window in which search
  // exists at all: the global `/` shortcut asks the store whether there is a
  // row to open. The view filters can't answer that — they survive unmount.
  $effect(() => {
    savedSearchStore.setSurfaceActive(isSavedView);
  });

  onDestroy(() => {
    if (mode === 'linkblog') {
      feedViewStore.setMyLinkblogMode(false);
    }
    // Leaving the surface ends the search; a stale query must not come back
    // pre-applied (and silently emptying the list) on the next visit.
    savedSearchStore.setSurfaceActive(false);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    if (deltaPollTimer) clearInterval(deltaPollTimer);
  });
</script>

{#snippet backing()}
  <QueueBacking offer={!mobileStore.isMobile} bind:linkOpen={backingOpen} />
{/snippet}

{#snippet queueTools()}
  <!-- A phone pulls the list down to refresh. -->
  {#if !mobileStore.isMobile || !syncStore.isOnline}
    <RefreshButton
      lastRefreshAt={appManager.lastRefreshAt}
      isRefreshing={appManager.isRefreshing}
      onRefresh={handleRefreshWithToast}
    />
  {/if}
  {#if !mobileStore.isMobile}
    <button
      class="search-saved"
      aria-label="Search saved items"
      aria-pressed={savedSearchStore.open}
      title="Search saved (/)"
      onclick={() => savedSearchStore.toggle()}
    >
      <Icon name="search" size={16} />
    </button>
  {/if}
  <!-- On a phone the Queue's are behind its name. -->
  {#if !mobileStore.isMobile || feedViewStore.isSavedChannel}
    <div class="queue-tools">
      {#if mobileStore.isMobile}
        <!-- Its sort and filters: the Queue's own menu has neither for a channel. -->
        <button
          class="search-saved"
          aria-haspopup="dialog"
          aria-label="View options"
          onclick={openOptions}
        >
          <Icon name="filter" size={16} />
        </button>
      {/if}
      <QueueControls />
    </div>
  {/if}
{/snippet}

<EditFeedModal open={editModalOpen} subscription={editingSubscription} onclose={closeEditModal} />

{#if !auth.isAuthenticated}
  <WelcomePage />
{:else}
  <!-- Lift any floating action bar above the fixed mobile nav while it's visible;
       drops to 0 when the nav hides on scroll so the bar settles to the bottom. -->
  <div
    class="feed-page"
    style:--mobile-nav-lift={mobileStore.isMobile && !readerOpen && scrollDirection.controlsVisible
      ? 'var(--bottom-bar-height)'
      : '0px'}
  >
    {#if !readerOpen && !(newDesign.on && isSavedView)}
      <FeedPageHeader
        title={pageTitle}
        feedId={feedViewStore.feedFilter ? parseInt(feedViewStore.feedFilter) : undefined}
        {layout}
        canShowSites={sitesScope !== null}
        lastRefreshAt={appManager.lastRefreshAt}
        isRefreshing={appManager.isRefreshing}
        onLayout={mode === 'linkblog' ? undefined : setLayout}
        onRefresh={handleRefreshWithToast}
        onMarkAllAsRead={!feedViewStore.savedFilter && !showSites
          ? markAllAsReadInCurrentView
          : undefined}
        {showTabs}
        onOpenSwitcher={mode === 'linkblog' ? undefined : openSwitcher}
        onOpenOptions={openOptions}
        onEdit={feedViewStore.feedFilter || showTabs ? handleEditFeed : undefined}
        onDelete={feedViewStore.feedFilter || showTabs ? removeFeed : undefined}
        showSourceFilter={mode !== 'linkblog' &&
          !feedViewStore.feedFilter &&
          !feedViewStore.savedFilter &&
          !feedViewStore.sharerFilter &&
          !feedViewStore.followingFilter}
        onEditChannel={(id) => sidebarStore.openChannelModal(id)}
      />
    {/if}

    <div class="feed-page-body" class:by-site={showSites} class:library={isSavedView}>
      {#if mode === 'linkblog'}
        <LinkblogIntro />
      {/if}
      {#if isSavedView && !readerOpen}
        {#if newDesign.on}
          <!-- A channel of saves is one of Feeds' channels; the Queue is a place. -->
          {#if feedViewStore.isSavedChannel && !mobileStore.isMobile}
            <div use:shellToolbar>
              <FeedTabs title={pageTitle} onEditSource={handleEditFeed} onRemoveSource={removeFeed}>
                {@render queueTools()}
              </FeedTabs>
            </div>
          {:else}
            <div class="lies-on-ground">
              <PageTitle
                title={queueChoices && feedViewStore.savedView === 'archive'
                  ? 'Archive'
                  : pageTitle}
                note={feedViewStore.isSavedChannel ? undefined : backing}
                choices={queueChoices}
                onopen={feedViewStore.isSavedChannel ? openSwitcher : undefined}
                >{@render queueTools()}</PageTitle
              >
            </div>
          {/if}
        {:else}
          <div class="library-intro-row">
            <LibraryIntro mode="queue" />
            <QueueControls />
          </div>
        {/if}
        <!-- A saved channel is a slice of the Queue; where the Queue lives is
             said once, on the Queue itself. -->
        {#if !feedViewStore.isSavedChannel && !newDesign.on}
          <div class="library-backing-row"><QueueBacking /></div>
        {/if}
        <SavedFromBanner />
      {/if}

      <!-- Sits here rather than inside the header because the header is hidden
           in the phone layout (the mobile bottom bar takes over) — this way the same
           row serves desktop and mobile, directly beneath the header on both. -->
      {#if isSavedView && savedSearchStore.open && !readerOpen}
        <SavedSearchBar />
      {/if}

      {#if feedViewStore.isSearchChannel && !readerOpen && feedViewStore.currentItems.length > 0}
        <SearchChannelStatus empty={false} />
      {/if}

      {#if feedErrorDetails && !readerOpen}
        <FeedErrorNotice errorDetails={feedErrorDetails} />
      {/if}

      <PullToRefresh
        onRefresh={handleRefreshWithToast}
        disabled={!syncStore.isOnline || appManager.isRefreshing}
      >
        {#if showSites && sitesScope}
          <SitesView
            bind:this={sitesView}
            rkey={sitesScope.rkey}
            folder={sitesScope.folder}
            onReaderChange={(open) => (readerOpen = open)}
          />
        {:else if wantSkeleton}
          {#if showSkeleton.current}
            <LoadingState />
          {/if}
        {:else if !isSavedView && feedViewStore.currentItems.length === 0 && !hasLinkblogDrafts && !readerLinkPending}
          {#if mode === 'linkblog'}
            <!-- Linkblog always shows all shares, so there's no "no unread" case. -->
            <EmptyState
              title="Nothing posted yet"
              description="Share an article from your feed and it lands here, and on your public page."
            />
          {:else if feedViewStore.showFollowLinks && followLinksStore.scopeRequired}
            <EmptyState
              title="See what your follows are sharing"
              description="Skyreader can read your Bluesky Following timeline and gather the links in it, so you can read them here, calmly, without the timeline. It keeps them for a week and never posts anything."
              onAction={() => grantFollowsAccess()}
              actionText="Allow access"
            />
          {:else if feedViewStore.showFollowLinks && followLinksStore.gathering}
            <EmptyState
              title="Gathering links"
              description="Reading your Following timeline for the links in it. This takes a few seconds the first time."
            />
          {:else if feedViewStore.showFollowLinks && followLinksStore.error === 'scope_denied' && !followLinksStore.complete}
            <!-- The reader's server refused even the broad permission: retrying won't help. -->
            <EmptyState
              title="Couldn't read your timeline"
              description="Your account's server won't let Skyreader read your Following timeline yet."
            />
          {:else if feedViewStore.showFollowLinks && followLinksStore.error && !followLinksStore.complete}
            <EmptyState
              title="Couldn't reach your timeline"
              description="Bluesky didn't answer. Try again in a bit."
            />
          {:else if feedViewStore.showFollowLinks && followLinksStore.links.length === 0}
            <EmptyState
              title="Nothing shared this week"
              description="Links the people you follow share on Bluesky land here."
            />
          {:else if feedViewStore.showFollowLinks && feedViewStore.showOnlyUnread}
            <EmptyState
              title="All caught up"
              description="You've read everything your follows shared this week."
            />
          {:else if feedViewStore.isSearchChannel}
            {@const channelId = feedViewStore.activeFilteredView?.id}
            <SearchChannelStatus
              empty
              onEdit={channelId == null
                ? undefined
                : () =>
                    mobileStore.isMobile
                      ? handleEditChannel(channelId)
                      : sidebarStore.openChannelModal(channelId)}
            />
          {:else if feedViewStore.viewFilter}
            {@const channel = feedViewStore.activeFilteredView}
            {#if channel?.id != null}
              {@const channelId = channel.id}
              <EmptyState
                title={feedViewStore.showOnlyUnread ? 'All caught up' : 'Nothing here yet'}
                description={feedViewStore.showOnlyUnread
                  ? `Nothing unread in ${channel.name}.`
                  : `Nothing in ${channel.name} yet. Its sources may not have posted.`}
                onAction={() =>
                  mobileStore.isMobile
                    ? handleEditChannel(channelId)
                    : sidebarStore.openChannelModal(channelId)}
                actionText="Edit channel"
              />
            {:else}
              <EmptyState
                title="Nothing here yet"
                description="This channel has nothing in it yet."
                actionHref="/"
                actionText="Show everything"
              />
            {/if}
          {:else if feedViewStore.followingFilter}
            {#if feedViewStore.showOnlyUnread}
              <EmptyState
                title="No unread posts"
                description="You're all caught up on people you follow"
              />
            {:else}
              <EmptyState
                title="No posts"
                description="People you follow haven't posted to their linkblogs yet"
              />
            {/if}
          {:else if feedViewStore.sharerFilter}
            {#if feedViewStore.showOnlyUnread}
              <EmptyState
                title="No unread posts"
                description="You're all caught up on this person"
              />
            {:else}
              <EmptyState
                title="No posts from this person"
                description="This person hasn't posted to their linkblog yet"
              />
            {/if}
          {:else if feedViewStore.feedFilter}
            {#if feedErrorDetails}
              <!-- The error notice above already explains why it's empty. -->
            {:else if feedViewStore.showOnlyUnread}
              <EmptyState
                title="No unread articles"
                description="You're all caught up on this feed"
              />
            {:else}
              <EmptyState title="No articles" description="This feed has no articles" />
            {/if}
          {:else if subscriptionsStore.subscriptions.length === 0}
            <LibraryEmptyState
              onAddFeed={() => sidebarStore.openAddFeedModal()}
              onAddHandle={() => sidebarStore.openAddHandleModal()}
            />
          {:else if feedViewStore.showOnlyUnread}
            <EmptyState title="No unread articles" description="You're all caught up!" />
          {:else}
            <EmptyState
              title="No articles"
              description="Your feeds haven't published anything yet. Check back later."
            />
          {/if}
        {:else if mode === 'linkblog'}
          <LinkblogListView onReaderChange={(open) => (readerOpen = open)} />
        {:else if isSavedView}
          <SavedListView bind:this={savedListView} onReaderChange={(open) => (readerOpen = open)} />
        {:else}
          <FeedListView
            bind:this={feedListView}
            onToggleSave={(article) =>
              itemLabelsStore.toggleSave(article.guid, 'article', article.url, article.title, {
                type: 'article',
                guid: article.guid,
                subscriptionId: article.subscriptionId,
                url: article.url,
                title: article.title,
                author: article.author,
                summary: article.summary,
                imageUrl: article.imageUrl,
                publishedAt: article.publishedAt,
              })}
            onUnshare={(url) => linkblogStore.unshare(url)}
            onReaderChange={(open) => (readerOpen = open)}
          />
        {/if}
      </PullToRefresh>
    </div>

    {#if mobileStore.isMobile && !readerOpen}
      <MobileBottomBar
        controlsVisible={scrollDirection.controlsVisible}
        currentTitle={pageTitle}
        onScrollToTop={scrollToTop}
        onOpenFeedSwitcher={openSwitcher}
        onOpenNotifications={() => {
          notifSheetOpen = true;
          // Load the enriched list; the badge already polled the source list. Items
          // stay highlighted while the sheet is open, then mark seen on close.
          void notificationsStore.load();
        }}
        onOpenFilterSheet={openOptions}
        {hasActiveFilters}
        onOpenSearch={isSavedView ? () => savedSearchStore.openSearch() : undefined}
        searchActive={savedSearchStore.active}
      />

      <BottomSheet
        open={feedSwitcherOpen}
        onclose={() => (feedSwitcherOpen = false)}
        title={newDesign.on ? 'Feeds' : 'Switch Feed'}
        keepMounted
      >
        <MobileFeedSwitcher
          open={feedSwitcherOpen}
          onclose={() => (feedSwitcherOpen = false)}
          currentTitle={pageTitle}
          onlyFeeds={newDesign.on}
          onEditChannel={handleEditChannel}
          onCreateChannel={handleCreateChannel}
        />
      </BottomSheet>

      <BottomSheet
        open={notifSheetOpen}
        onclose={() => {
          notifSheetOpen = false;
          void notificationsStore.markAllSeen();
        }}
        title="Notifications"
      >
        <NotificationList onItemClick={() => (notifSheetOpen = false)} />
      </BottomSheet>

      <BottomSheet
        open={filterSheetOpen}
        onclose={() => (filterSheetOpen = false)}
        title={filterSheetInitialTab === 'channel'
          ? editingChannelId != null
            ? 'Edit channel'
            : 'New channel'
          : 'View options'}
      >
        <MobileFilterSheet
          {layout}
          canShowSites={sitesScope !== null}
          onLayout={mode === 'linkblog' ? undefined : setLayout}
          {isSavedView}
          onMarkAllAsRead={!feedViewStore.savedFilter && !showSites
            ? markAllAsReadInCurrentView
            : undefined}
          onclose={() => (filterSheetOpen = false)}
          initialTab={filterSheetInitialTab}
          {editingChannelId}
          {channelCreateMode}
          initialChannelType={channelCreateInitialType}
          oncreated={(id) => {
            filterSheetOpen = false;
            goto(channelPath(id));
          }}
          ondeleted={() => {
            filterSheetOpen = false;
            goto(FEEDS_PATH);
          }}
        />
      </BottomSheet>
    {/if}
  </div>
{/if}

<style>
  /* Full main-area width so the sticky header bar can span edge-to-edge; the
     reading content is re-centered by .feed-page-body below. */
  .feed-page {
    width: 100%;
  }

  .feed-page-body {
    max-width: 800px;
    margin: 0 auto;
  }

  /* Sites on the ground stand beside each other. */
  :global(html.new-design) .feed-page-body.by-site {
    max-width: 1440px;
  }

  /* The Queue shares the Shelf's wider column (ShelfPage's .shelf-body), so the
     Queue | Shelf switch stays put when you flip between them. */
  .feed-page-body.library {
    max-width: 1040px;
  }

  :global(html.new-design) .feed-page-body.library {
    max-width: 1240px;
  }

  /* The Library switch and the Queue's controls share one row, inset like the
     cards (1rem): the switch on the left, QueueControls' one menu on the right. */
  .library-intro-row {
    container: library-row / inline-size;
    display: flex;
    /* If it still can't fit (the smallest phones), the controls drop to their
       own line rather than run off the edge. */
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 1rem 0.75rem;
  }

  .search-saved {
    display: flex;
    padding: 0.5rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .search-saved:hover,
  .search-saved[aria-pressed='true'] {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .queue-tools :global(.queue-controls) {
    margin-bottom: 0;
  }

  /* Inset like the switch above it, so the link lines up under it. */
  .library-backing-row {
    padding: 0 1rem;
  }

  .library-intro-row > :global(.library-intro) {
    padding: 0;
  }

  .library-intro-row > :global(.queue-controls) {
    flex: 1;
    flex-wrap: nowrap;
    margin-bottom: 0;
  }

  /* Phones: the menu names just the view, since the sort word is what pushed it
     off the edge. The sort is one tap away in it. 24rem of row is a 26rem
     viewport less the row's padding, the same width LibraryIntro tightens its
     tabs at, so the two change together. */
  @container library-row (max-width: 24rem) {
    .library-intro-row :global(.queue-controls .dot),
    .library-intro-row :global(.queue-controls .order) {
      display: none;
    }
    .library-intro-row :global(.queue-controls .trigger) {
      padding-inline: 0.5rem;
    }
  }

  /* Breathing room below the sticky divider so the first card — especially when
     highlighted — doesn't sit flush against the line. (Desktop only; the mobile
     layout has no header divider.) */
  @media (--shell-framed) {
    .feed-page-body {
      padding-top: 0.5rem;
    }
  }

  @media (--shell-mobile) {
    .feed-page {
      padding-top: 0.5rem;
      padding-bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 1rem);
    }

    :global(html.new-design) .feed-page {
      padding-top: 0;
    }
  }
</style>
