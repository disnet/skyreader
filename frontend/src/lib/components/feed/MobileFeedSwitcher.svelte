<script lang="ts">
  import { isSavesChannel } from '$lib/utils/savesChannel';
  import { channelQuery } from '$lib/utils/searchChannels';
  import { isArchiveFeedSource } from '$lib/utils/newsletters';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { getSourceDisplay } from '$lib/utils/sourceDisplay';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { highlightReviewStore } from '$lib/stores/highlightReview.svelte';
  import { unreadCounts } from '$lib/stores/unreadCounts.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { feedViewStore } from '$lib/stores/feedView.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { collapseList } from '$lib/utils/collapsedList';
  import {
    channelPath,
    collectionPath,
    feedPath,
    categoryPath,
    FEEDS_PATH,
    SAVED_PATH,
    SHELF_PATH,
  } from '$lib/utils/viewNav';
  import { perfBegin, PERF_VIEW_SWITCH } from '$lib/utils/perfMarks';
  import Icon from '$lib/components/Icon.svelte';
  import { canUseSearch } from '$lib/utils/search';
  import { searchStore } from '$lib/stores/search.svelte';
  import type { Subscription } from '$lib/types';

  interface Props {
    onclose: () => void;
    currentTitle: string;
    /** Whether the hosting sheet is showing. The sheet keeps this component
     *  mounted between opens (BottomSheet `keepMounted`), so the unmount that
     *  used to clear per-open state no longer happens — this is what tells us
     *  to clear it instead. */
    open?: boolean;
    onEditChannel?: (id: number) => void;
    onCreateChannel?: (type?: 'feed' | 'saved') => void;
  }

  let { onclose, currentTitle, open = true, onEditChannel, onCreateChannel }: Props = $props();

  let searchQuery = $state('');

  /** Backstop for the deferred navigation in selectItem, for when rAF never
   *  fires (hidden tab). Comfortably longer than a frame so rAF wins normally. */
  const NAV_FALLBACK_MS = 100;

  // Reopening the switcher should show the library, not last time's search.
  //
  // Cleared on the way *in*, not on the way out. The sheet now animates closed
  // over a quarter second with this component still mounted behind it
  // (BottomSheet `keepMounted`), so clearing on `open → false` plays the
  // teardown on screen: search for a feed, tap it, and you watch the list snap
  // back to the full library while the sheet is still sliding away. Doing it on
  // the open edge is also the version with no timing to get wrong — Svelte
  // flushes effects before paint, so the cleared list is what the reopen
  // renders. `prevOpen` is deliberately a plain variable: this effect writes
  // `searchQuery`, and tracking its own edge state reactively would make it
  // depend on itself.
  let prevOpen = false;
  $effect(() => {
    if (open && !prevOpen) searchQuery = '';
    prevOpen = open;
  });

  const SOURCES_EXPANDED_KEY = 'skyreader-mobile-switcher-sources-expanded';

  let sourcesExpanded = $state(
    (() => {
      if (typeof localStorage === 'undefined') return false;
      return localStorage.getItem(SOURCES_EXPANDED_KEY) === '1';
    })()
  );

  function toggleSources() {
    sourcesExpanded = !sourcesExpanded;
    try {
      localStorage.setItem(SOURCES_EXPANDED_KEY, sourcesExpanded ? '1' : '0');
    } catch {
      // ignore storage failures (private mode, quota)
    }
  }

  // Build the Sources tree only when the section is disclosed or the user is
  // searching: with a large library the grouping/sorting/mapping pass is the
  // expensive part of an open, so keep it off the critical path otherwise.
  // Deliberately NOT gated on `open` — a kept-mounted sheet should keep the tree
  // it already built, or a reader who has expanded Sources (a persisted
  // preference) pays a full rebuild on every open and gets nothing from
  // `keepMounted` at all. What makes that safe is the freeze below, which stops
  // the tree recomputing while nobody is looking at it.
  let showSources = $derived(sourcesExpanded || searchQuery.trim().length > 0);

  // Derive data from stores
  let subscriptions = $derived(subscriptionsStore.subscriptions);
  // Hidden when the reader turned unread counts off (Settings › Reading).
  let showCounts = $derived(preferences.showUnreadCounts);
  let feedUnreadCounts = $derived(showCounts ? unreadCounts.feedCounts : new Map<number, number>());
  let totalUnread = $derived(showCounts ? unreadCounts.totalArticles : 0);
  let savedCount = $derived(itemLabelsStore.savedCount);

  type IconName =
    | 'home'
    | 'inbox'
    | 'bookmark'
    | 'share'
    | 'bell'
    | 'settings'
    | 'filter'
    | 'plus'
    | 'newspaper'
    | 'search'
    | 'rss'
    | 'file-text'
    | 'folder'
    | 'users'
    | 'book-open'
    | 'highlighter'
    | 'quote'
    | 'heart'
    | 'layers'
    | 'shelf';

  type NavItem =
    | {
        type: 'view';
        id: string;
        label: string;
        count?: number;
        icon: IconName;
        indent?: boolean;
      }
    | {
        type: 'category';
        id: string;
        label: string;
        count: number;
        icon: IconName;
        indent?: boolean;
      }
    | {
        type: 'feed';
        id: number;
        label: string;
        count: number;
        iconUrl: string | null;
        sourceIcon: string;
        sourceLabel: string;
        sourceClass: string;
        indent?: boolean;
      }
    | {
        type: 'utility';
        id: string;
        label: string;
        count?: number;
        icon: IconName;
        indent?: boolean;
      }
    | {
        type: 'filteredView';
        id: string;
        label: string;
        count?: number;
        icon: IconName;
        indent?: boolean;
      }
    | {
        type: 'collection';
        id: string;
        label: string;
        count?: number;
        icon: IconName;
        indent?: boolean;
      };

  type SectionData = {
    section: string;
    groupId?: 'home' | 'everything' | 'library' | 'channels' | 'other' | 'sources';
    items: NavItem[];
    /** The Library's collections run long: a Show more / Show less row. */
    moreCollections?: { hidden: number; showAll: boolean };
  };

  function sourceSortRank(sub: Subscription): number {
    if (isArchiveFeedSource(sub.sourceType)) return 0;
    if (sub.sourceType === 'atproto.documents' && sub.feedUrl?.startsWith('at://')) return 2;
    if (sub.sourceType === 'atproto.documents') return 3;
    return 4;
  }

  function sortSources(sources: Subscription[]) {
    return [...sources].sort((a, b) => {
      const rankDiff = sourceSortRank(a) - sourceSortRank(b);
      if (rankDiff !== 0) return rankDiff;
      return (a.customTitle || a.title || '').localeCompare(
        b.customTitle || b.title || '',
        undefined,
        {
          sensitivity: 'base',
        }
      );
    });
  }

  function sourceToNavItem(s: Subscription, indent = false): NavItem {
    const sourceDisplay = getSourceDisplay(s.sourceType, s.feedUrl, s.siteUrl);
    return {
      type: 'feed',
      id: s.id!,
      label: s.customTitle || s.title,
      count: feedUnreadCounts.get(s.id!) || 0,
      iconUrl:
        s.customIconUrl ||
        (s.sourceType?.startsWith('atproto.')
          ? s.siteUrl
            ? getFaviconUrl(s.siteUrl)
            : '/icons/icon-192.svg'
          : getFaviconUrl(s.siteUrl || s.feedUrl || '')),
      sourceIcon: sourceDisplay.iconName,
      sourceLabel: sourceDisplay.label,
      sourceClass: sourceDisplay.pillClass,
      indent,
    };
  }

  let liveFilteredItems = $derived.by((): SectionData[] => {
    const query = searchQuery.toLowerCase().trim();

    const homeItem: NavItem = {
      type: 'view',
      id: 'home',
      label: 'Home',
      icon: 'home',
    };
    const everythingItem: NavItem = {
      type: 'view',
      id: 'all',
      label: 'Feeds',
      count: totalUnread,
      icon: 'inbox',
    };
    // The Library opens the Queue; its children are the Shelf's collections
    // and the Queue's channels, as in the sidebar.
    const libraryItem: NavItem = {
      type: 'view',
      id: 'library',
      label: 'Library',
      count: savedCount,
      icon: 'shelf',
    };
    // Only the account-only destinations (linkblog, Discover) stay out of a
    // guest's switcher (mirroring the sidebar): a guest tapping one would just
    // land on the sign-in screen. Highlights and review are local for a guest.
    const accountItems: NavItem[] = [
      ...(!auth.isGuest && !preferences.linkblogDisabled
        ? [
            {
              type: 'utility',
              id: 'linkblog',
              label: 'Linkblog',
              icon: 'share' as IconName,
            } as NavItem,
          ]
        : []),
      ...(canUseSearch(auth.user)
        ? [
            {
              type: 'utility',
              id: 'search',
              label: 'Search',
              icon: 'search' as IconName,
            } as NavItem,
          ]
        : []),
      {
        type: 'utility',
        id: 'highlights',
        label: 'Highlights',
        icon: 'highlighter' as IconName,
      },
      // Review is its own destination; the count is today's deck, and it goes
      // quiet once the deck is done. Hidden until there's a corpus to review.
      ...(highlightReviewStore.hasHighlights
        ? [
            {
              type: 'utility',
              id: 'highlights/review',
              label: 'Review',
              count: highlightReviewStore.dueCount,
              icon: 'quote' as IconName,
            } as NavItem,
          ]
        : []),
      // Rooms and Discover, in the sidebar's order. Account-only in both places:
      // a room is a join record in your own repo, so a guest tapping through
      // would only meet the sign-in screen.
      ...(auth.isGuest
        ? []
        : [
            {
              type: 'utility',
              id: 'rooms',
              label: 'Rooms',
              icon: 'book-open' as IconName,
            } as NavItem,
            {
              type: 'utility',
              id: 'discover',
              label: 'Discover',
              icon: 'users' as IconName,
            } as NavItem,
          ]),
    ];
    const otherItems: NavItem[] = [
      ...accountItems,
      {
        type: 'utility',
        id: 'sources',
        label: 'Manage Sources',
        icon: 'rss' as IconName,
      },
      ...(auth.isGuest
        ? []
        : [
            {
              type: 'utility',
              id: 'settings',
              label: 'Settings',
              icon: 'settings' as IconName,
            } as NavItem,
          ]),
      // Mirrors the sidebar, and shows for a guest too: /feedback reads for
      // everyone, and a reader trying the app out is who has the most to say.
      {
        type: 'utility',
        id: 'feedback',
        label: 'Feedback',
        icon: 'message-circle' as IconName,
      },
      // Quiet upsell, mirroring the sidebar: gone once the user is a Supporter.
      ...(auth.user && auth.user.tier !== 'supporter'
        ? [
            {
              type: 'utility',
              id: 'supporter',
              label: 'Support Skyreader',
              icon: 'heart' as IconName,
            } as NavItem,
          ]
        : []),
    ];

    // Every channel, whatever it reads from, as in the sidebar's Channels section.
    const channelItems: NavItem[] = filteredViewsStore.views.map((v) => ({
      type: 'filteredView' as const,
      id: v.uuid,
      label: v.name,
      count:
        v.id != null && (showCounts || isSavesChannel(v))
          ? (unreadCounts.channelCounts.get(v.id) ?? 0)
          : 0,
      icon: isSavesChannel(v)
        ? ('bookmark' as const)
        : channelQuery(v)
          ? ('search' as const)
          : ('newspaper' as const),
    }));

    // Collections are account-only (held server-side), like the sidebar's. A
    // long list shows its first few, as there; a search looks through them all.
    // (The open collection is read off the URL here: `currentFilter` is
    // declared below, and this runs as the sheet mounts.)
    const openCollection =
      $page.url.pathname === SHELF_PATH ? $page.url.searchParams.get('collection') : null;
    const collections = collapseList(
      shelfStore.collections,
      sidebarStore.showAllCollections || !!query,
      { pinned: (c) => Boolean(c.pinned), open: (c) => c.id === openCollection }
    );
    const collectionItems: NavItem[] = auth.isGuest
      ? []
      : collections.shown.map((c) => ({
          type: 'collection' as const,
          id: c.id,
          label: c.name,
          icon: 'layers' as const,
        }));

    const filterItem = (item: NavItem) => {
      if (!query) return true;
      return item.label.toLowerCase().includes(query);
    };

    // Only build the (potentially large) Sources tree when the section is open
    // or the user is searching — otherwise skip the grouping/sorting/mapping work.
    const feedItems: NavItem[] = [];
    if (showSources) {
      const byCategory = new Map<string, Subscription[]>();
      const uncategorized: Subscription[] = [];
      for (const sub of subscriptions) {
        if (sub.category) {
          const existing = byCategory.get(sub.category) || [];
          existing.push(sub);
          byCategory.set(sub.category, existing);
        } else {
          uncategorized.push(sub);
        }
      }

      for (const [name, subs] of [...byCategory.entries()].sort((a, b) =>
        a[0].localeCompare(b[0])
      )) {
        const sortedSubs = sortSources(subs);
        const childItems = sortedSubs.map((s) => sourceToNavItem(s, true));
        const categoryItem: NavItem = {
          type: 'category',
          id: name,
          label: name,
          count: sortedSubs.reduce(
            (sum, s) => sum + (s.id ? (feedUnreadCounts.get(s.id) ?? 0) : 0),
            0
          ),
          icon: 'folder',
        };

        if (!query || filterItem(categoryItem)) {
          feedItems.push(categoryItem, ...childItems);
        } else {
          const matchingChildren = childItems.filter(filterItem);
          if (matchingChildren.length > 0) {
            feedItems.push(categoryItem, ...matchingChildren);
          }
        }
      }
      const uncategorizedItems = sortSources(uncategorized).map((s) => sourceToNavItem(s));
      feedItems.push(...(query ? uncategorizedItems.filter(filterItem) : uncategorizedItems));
    }

    const sections: SectionData[] = [];

    // Home: the default landing surface (a route, not a feed filter)
    if (filterItem(homeItem)) {
      sections.push({ section: '', groupId: 'home', items: [homeItem] });
    }

    const everythingGroup = [everythingItem].filter(filterItem);
    if (everythingGroup.length > 0) {
      sections.push({
        section: '',
        groupId: 'everything',
        items: everythingGroup,
      });
    }

    // Library group: Library + Shelf collections
    const libraryGroup = [libraryItem, ...collectionItems].filter(filterItem);
    if (libraryGroup.length > 0) {
      sections.push({
        section: '',
        groupId: 'library',
        items: libraryGroup,
        moreCollections:
          collections.collapsible && !query && !auth.isGuest
            ? { hidden: collections.hidden, showAll: sidebarStore.showAllCollections }
            : undefined,
      });
    }

    // Channels: shown even when empty (outside a search), for its New channel row.
    const channelGroup = channelItems.filter(filterItem);
    if (channelGroup.length > 0 || !query) {
      sections.push({ section: 'Channels', groupId: 'channels', items: channelGroup });
    }

    // Other utility items
    const filteredOther = otherItems.filter(filterItem);
    if (filteredOther.length > 0) {
      sections.push({ section: '', groupId: 'other', items: filteredOther });
    }

    // Always surface the Sources header (as a disclosure toggle) when there are
    // subscriptions, even while collapsed and empty. When searching, only show it
    // if there are matches.
    if ((showSources && feedItems.length > 0) || (!query && subscriptions.length > 0)) {
      sections.push({
        section: 'Sources',
        groupId: 'sources',
        items: feedItems,
      });
    }

    return sections;
  });

  // A kept-mounted sheet must not keep its largest branch reactive while it is
  // hidden: unread and read-position updates would otherwise regroup, sort and
  // patch every source row for a sheet nobody is looking at. Snapshotting into
  // state is what makes keeping it warm safe — `liveFilteredItems` is a lazy
  // derived, so while the sheet is closed this effect never reads it and it
  // never recomputes, and the last snapshot stays in the DOM so the next open is
  // the class toggle `keepMounted` promised rather than a rebuild.
  // `$state.raw` because the snapshot is always replaced wholesale, never
  // mutated in place.
  // Seeded, not empty: the sheet mounts already open, and starting from `[]`
  // would render an empty library for a pass before the effect below fills it.
  // svelte-ignore state_referenced_locally
  let filteredItems = $state.raw<SectionData[]>(liveFilteredItems);
  $effect(() => {
    if (!open) return;
    filteredItems = liveFilteredItems;
  });

  // Get current filter from URL
  let currentFilter = $derived.by(() => {
    const url = $page.url;
    if (url.pathname === '/home') return { type: 'home' };
    if (url.pathname === SHELF_PATH) {
      const collection = url.searchParams.get('collection');
      return collection ? { type: 'collection', id: collection } : { type: 'library' };
    }
    const onFeeds = url.pathname === FEEDS_PATH;
    const onSaved = url.pathname === SAVED_PATH;
    const view = url.searchParams.get('view');
    if (view && (onFeeds || onSaved)) return { type: 'filteredView', id: view };
    if (onSaved) return { type: 'library' };
    if (!onFeeds) return { type: 'none' };
    const feed = url.searchParams.get('feed');
    const category = url.searchParams.get('category');
    if (feed) return { type: 'feed', id: parseInt(feed) };
    if (category) return { type: 'category', name: category };
    return { type: 'all' };
  });

  // The row the user just tapped, held until the URL catches up. Navigation is
  // deferred a frame (see selectItem), so without this the tap would sit
  // unacknowledged while the sheet slides away — the active pip would still be
  // on the row you're leaving. Cleared when the navigation settles, or when the
  // URL changes out from under us (a Back, say).
  let pendingItemKey = $state<string | null>(null);

  function itemKey(item: NavItem): string {
    return `${item.type}:${item.id}`;
  }

  function isItemActive(item: NavItem): boolean {
    if (pendingItemKey) return itemKey(item) === pendingItemKey;
    const filter = currentFilter;
    if (item.type === 'view') {
      if (item.id === 'home' && filter.type === 'home') return true;
      if (item.id === 'all' && filter.type === 'all') return true;
      if (item.id === 'library' && filter.type === 'library') return true;
    }
    if (item.type === 'collection' && filter.type === 'collection' && filter.id === item.id)
      return true;
    if (item.type === 'feed' && filter.type === 'feed' && filter.id === item.id) return true;
    if (item.type === 'category' && filter.type === 'category' && filter.name === item.id)
      return true;
    if (item.type === 'filteredView' && filter.type === 'filteredView' && filter.id === item.id)
      return true;
    return false;
  }

  function selectItem(item: NavItem) {
    // Search is an overlay over the page you're on, not somewhere to go.
    if (item.type === 'utility' && item.id === 'search') {
      onclose();
      searchStore.open();
      return;
    }
    let url = FEEDS_PATH;
    if (item.type === 'view') {
      if (item.id === 'home') url = '/home';
      else if (item.id === 'library') url = SAVED_PATH;
    } else if (item.type === 'feed') {
      url = feedPath(item.id);
    } else if (item.type === 'category') {
      url = categoryPath(item.id);
    } else if (item.type === 'filteredView') {
      url = channelPath(item.id);
    } else if (item.type === 'collection') {
      url = collectionPath(item.id);
    } else if (item.type === 'utility') {
      url = `/${item.id}`;
    }

    // Acknowledge the tap in this same frame, then dismiss, and only then
    // navigate. `goto` on a same-route switch synchronously kicks off the URL
    // effect → setFilters → a whole page of cards torn down and rebuilt; run
    // that before the close and it lands inside the frame that's supposed to be
    // animating the sheet away, which is the "tap … freeze … new list" the user
    // feels. One frame of delay is imperceptible; the stall isn't.
    const key = itemKey(item);
    pendingItemKey = key;
    perfBegin(PERF_VIEW_SWITCH);
    onclose();

    // rAF gets us past the close frame, but it does not run at all while the
    // document is hidden: lock the phone straight after a tap and the
    // navigation would sit queued until you came back, with the switcher
    // holding a pending row the whole time. The timer is the liveness floor —
    // whichever fires first navigates, and it is long enough that rAF normally
    // wins, so the deferral we actually want is unaffected.
    let navigated = false;
    const navigate = () => {
      if (navigated) return;
      navigated = true;
      // Clearing on settle, not only on a URL change: re-selecting the row you
      // are already on resolves without `$page` ever changing, which would
      // otherwise leave the pip latched on a now kept-mounted switcher.
      void goto(url).finally(() => {
        if (pendingItemKey === key) pendingItemKey = null;
      });
    };
    requestAnimationFrame(navigate);
    setTimeout(navigate, NAV_FALLBACK_MS);
  }

  // Drop the optimistic highlight once the real URL says the same thing — or
  // says something else entirely (a Back, or a navigation from elsewhere), which
  // would otherwise leave a stale pip lit on a kept-mounted switcher.
  $effect(() => {
    void $page.url.href;
    // Assigned, never read, so this effect doesn't depend on its own write.
    pendingItemKey = null;
  });
</script>

<div class="feed-switcher">
  <div class="search-container">
    <Icon name="search" size={16} />
    <input
      type="text"
      class="search-input"
      placeholder="Search feeds..."
      aria-label="Search feeds"
      bind:value={searchQuery}
    />
  </div>

  <div class="items-list">
    {#each filteredItems as { section, groupId, items, moreCollections }}
      <div class="nav-group" class:tinted={groupId === 'everything' || groupId === 'library'}>
        {#if section && groupId === 'sources' && !searchQuery}
          <button
            class="section-header section-toggle"
            onclick={toggleSources}
            aria-expanded={sourcesExpanded}
          >
            <span>{section}</span>
            <span class="section-chevron" class:expanded={sourcesExpanded}>
              <Icon name="chevron-right" size={14} />
            </span>
          </button>
        {:else if section}
          <div class="section-header">
            <span>{section}</span>
          </div>
        {/if}
        {#each items as item}
          {#if item.type === 'filteredView' && onEditChannel}
            <div class="nav-item-row" class:active={isItemActive(item)}>
              <button class="nav-item-main" onclick={() => selectItem(item)}>
                <span class="item-icon"><Icon name={item.icon} size={18} /></span>
                <span class="item-label">{item.label}</span>
              </button>
              <button
                class="channel-edit-btn"
                onclick={() => {
                  const view = filteredViewsStore.getByUuid(item.id);
                  if (view?.id != null) onEditChannel(view.id);
                }}
                aria-label="Edit channel"
              >
                <Icon name="edit" size={14} />
              </button>
              {#if item.count && item.count > 0}
                <span class="item-count row-count">{item.count}</span>
              {/if}
            </div>
          {:else}
            <button
              class="nav-item"
              class:active={isItemActive(item)}
              class:indent={item.indent}
              class:category-item={item.type === 'category'}
              onclick={() => selectItem(item)}
            >
              {#if item.type === 'view' || item.type === 'utility' || item.type === 'filteredView' || item.type === 'category' || item.type === 'collection'}
                <span class="item-icon"><Icon name={item.icon} size={18} /></span>
              {:else if item.type === 'feed'}
                {#if item.iconUrl}
                  <img
                    src={item.iconUrl}
                    alt=""
                    class="feed-icon"
                    loading="lazy"
                    decoding="async"
                  />
                {:else}
                  <span class="feed-icon-placeholder"></span>
                {/if}
              {/if}
              <span class="item-label">{item.label}</span>
              {#if item.count && item.count > 0}
                <span class="item-count">{item.count}</span>
              {/if}
              {#if item.type === 'feed'}
                <span
                  class="source-type-icon {item.sourceClass}"
                  title={item.sourceLabel}
                  aria-label={item.sourceLabel}
                >
                  <Icon name={item.sourceIcon as any} size={13} strokeWidth={2} />
                </span>
              {/if}
            </button>
          {/if}
        {/each}
        {#if moreCollections}
          <button
            class="nav-item show-more-btn"
            onclick={() => sidebarStore.toggleShowAllCollections()}
            aria-expanded={moreCollections.showAll}
          >
            <span class="item-icon"></span>
            <span class="item-label">
              {moreCollections.showAll ? 'Show less' : `Show ${moreCollections.hidden} more`}
            </span>
          </button>
        {/if}
        {#if groupId === 'channels' && !searchQuery && onCreateChannel}
          <button class="nav-item new-channel-btn" onclick={() => onCreateChannel('feed')}>
            <span class="item-icon"><Icon name="plus" size={16} /></span>
            <span class="item-label">New channel</span>
          </button>
        {/if}
      </div>
    {/each}
    {#if filteredItems.length === 0 || filteredItems.every((s) => s.items.length === 0)}
      <div class="no-results">No matches found</div>
    {/if}
  </div>
</div>

<style>
  .feed-switcher {
    display: flex;
    flex-direction: column;
    padding: 0 0.5rem 0.5rem;
  }

  .search-container {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    margin: 0 0.5rem 0.5rem;
    background: var(--color-bg-secondary, #f5f5f5);
    border-radius: 8px;
    color: var(--color-text-secondary);
  }

  .search-input {
    flex: 1;
    border: none;
    background: none;
    color: var(--color-text);
    font-size: var(--text-base);
    outline: none;
  }

  .search-input::placeholder {
    color: var(--color-text-secondary);
  }

  .items-list {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 1rem 0.375rem;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
  }

  .section-toggle {
    width: calc(100% - 1rem);
    margin: 0 0.5rem;
    background: none;
    border: none;
    border-radius: 8px;
    cursor: pointer;
    font: inherit;
    font-size: var(--text-2xs);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
  }

  .section-toggle:active {
    background: var(--color-bg-secondary, #f5f5f5);
  }

  .section-chevron {
    display: flex;
    align-items: center;
    color: var(--color-text-secondary);
    transition: transform 0.15s;
  }

  .section-chevron.expanded {
    transform: rotate(90deg);
  }

  @media (prefers-color-scheme: dark) {
    .section-toggle:active {
      background: rgba(255, 255, 255, 0.1);
    }
  }

  .nav-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.625rem 1rem;
    background: none;
    border: none;
    border-radius: 8px;
    margin: 0 0.5rem;
    color: var(--color-text);
    font-size: var(--text-lg);
    text-align: left;
    width: calc(100% - 1rem);
    transition: background 0.15s;
  }

  .nav-item:active {
    background: var(--color-bg-secondary, #f5f5f5);
  }

  .nav-item.active {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
    font-weight: var(--weight-medium);
  }

  .nav-item.indent {
    padding-left: 2.25rem;
  }

  .nav-item.category-item {
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    padding-top: 0.5rem;
    padding-bottom: 0.5rem;
  }

  .nav-item.category-item.active {
    color: var(--color-primary);
  }

  .nav-group {
    display: flex;
    flex-direction: column;
  }

  .nav-group.tinted {
    background: rgba(0, 0, 0, 0.025);
    border-radius: 12px;
    margin: 0 0.5rem 0.5rem;
    padding: 0.25rem 0;
  }

  .nav-group.tinted .nav-item,
  .nav-group.tinted .nav-item-row {
    margin-left: 0;
    margin-right: 0;
    width: calc(100% - 0rem);
  }

  @media (prefers-color-scheme: dark) {
    .nav-group.tinted {
      background: rgba(255, 255, 255, 0.025);
    }
  }

  .row-count {
    margin-right: 1rem;
  }

  .nav-item-row.active .row-count {
    color: var(--color-primary);
  }

  .nav-item-row {
    display: flex;
    align-items: center;
    margin: 0 0.5rem;
    border-radius: 8px;
    transition: background 0.15s;
  }

  .nav-item-row.active {
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
    font-weight: var(--weight-medium);
  }

  .nav-item-row.active .item-icon {
    color: var(--color-primary);
  }

  .nav-item-main {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex: 1;
    min-width: 0;
    padding: 0.625rem 0 0.625rem 1rem;
    background: none;
    border: none;
    color: inherit;
    font: inherit;
    font-size: var(--text-lg);
    text-align: left;
  }

  .nav-item-main:active {
    opacity: 0.7;
  }

  .item-icon {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  .nav-item.active .item-icon {
    color: var(--color-primary);
  }

  /* An empty icon slot, so the label lines up with the collections' names. */
  .show-more-btn .item-icon {
    width: 18px;
  }

  .feed-icon {
    width: 18px;
    height: 18px;
    border-radius: 3px;
    flex-shrink: 0;
    object-fit: cover;
  }

  .feed-icon-placeholder {
    width: 18px;
    height: 18px;
    border-radius: 3px;
    background: var(--color-bg-secondary);
    flex-shrink: 0;
  }

  .item-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .item-count {
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
    background: var(--color-bg-secondary, #f5f5f5);
    padding: 0.125rem 0.5rem;
    border-radius: 999px;
    flex-shrink: 0;
  }

  .source-type-icon {
    flex-shrink: 0;
    width: 1.125rem;
    height: 1.125rem;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    color: color-mix(in srgb, var(--source-accent) 72%, var(--color-text-secondary));
    background: color-mix(in srgb, var(--source-accent) 7%, transparent);
    border: 1px solid color-mix(in srgb, var(--source-accent) 12%, transparent);
  }

  .source-type-icon.pill-rss,
  .source-type-icon.pill-newsletter {
    --source-accent: #9a6a3a;
  }

  .source-type-icon.pill-shares {
    --source-accent: #4f7f61;
  }

  .source-type-icon.pill-documents {
    --source-accent: #74609a;
  }

  .source-type-icon.pill-publication {
    --source-accent: #9a694b;
  }

  .source-type-icon.pill-linkblog {
    --source-accent: var(--color-primary);
  }

  .source-type-icon.pill-collection {
    --source-accent: #557f89;
  }

  .new-channel-btn,
  .show-more-btn {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .channel-edit-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 2rem;
    height: 2rem;
    padding: 0;
    background: none;
    border: none;
    border-radius: 6px;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .channel-edit-btn:active {
    background: var(--color-bg-secondary, #f5f5f5);
  }

  .no-results {
    padding: 1.5rem;
    text-align: center;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
  }

  @media (prefers-color-scheme: dark) {
    .search-container {
      background: var(--color-bg-secondary, #2a2a2a);
    }

    .nav-item:active {
      background: rgba(255, 255, 255, 0.1);
    }

    .item-count {
      background: rgba(255, 255, 255, 0.1);
    }

    .section-add-btn:active,
    .channel-edit-btn:active {
      background: rgba(255, 255, 255, 0.1);
    }
  }
</style>
