<script lang="ts">
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { onMount, onDestroy } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import FilterToolbar from './FilterToolbar.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import ViewSwitch from '$lib/components/common/ViewSwitch.svelte';
  import FeedTabs from './FeedTabs.svelte';
  import PageMenu from './PageMenu.svelte';
  import RefreshButton from './RefreshButton.svelte';
  import StyleOptions from './StyleOptions.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { feedViewStore } from '$lib/stores/feedView.svelte';
  import { shellToolbar } from '$lib/actions/shell-toolbar';

  interface Props {
    title: string;
    layout?: 'sites' | 'list' | 'expanded';
    /** Whether this view can be shown by site (components/sites). */
    canShowSites?: boolean;
    lastRefreshAt?: number | null;
    isRefreshing?: boolean;
    onLayout?: (layout: 'sites' | 'list' | 'expanded') => void;
    onRefresh?: () => void;
    onMarkAllAsRead?: () => void;
    onEdit?: (id?: number) => void;
    onDelete?: (id?: number) => void;
    /** Feeds: opens with the channels, not its name (FeedTabs). */
    showTabs?: boolean;
    showSourceFilter?: boolean;
    onEditChannel?: (id: number) => void;
    /** A phone's sheets: the sources and channels, and what the list shows. */
    onOpenSwitcher?: () => void;
    onOpenOptions?: () => void;
  }

  let {
    title,
    layout = 'list',
    canShowSites = false,
    lastRefreshAt,
    isRefreshing = false,
    onLayout,
    onRefresh,
    onMarkAllAsRead,
    onEdit,
    onDelete,
    showTabs = false,
    showSourceFilter = true,
    onEditChannel,
    onOpenSwitcher,
    onOpenOptions,
  }: Props = $props();

  onMount(() => {
    document.addEventListener('click', handleClickOutside, true);
    document.addEventListener('keydown', handleKeydown);
  });

  onDestroy(() => {
    document.removeEventListener('click', handleClickOutside, true);
    document.removeEventListener('keydown', handleKeydown);
    // Its menus go with it, or they'd be open on the next page that has them.
    feedViewStore.setFilterToolbarOpen(false);
    feedViewStore.setSourcePopoverOpen(false);
  });

  let styleToolbarOpen = $state(false);
  let headerRef: HTMLDivElement | undefined = $state();
  let styleBtnEl = $state<HTMLButtonElement | null>(null);
  let filterBtnEl = $state<HTMLButtonElement | null>(null);
  let filterMenu = $state<FilterToolbar | null>(null);
  let styleMenuEl = $state<HTMLDivElement | null>(null);

  // Escape folds an open Sources or Tags section first, then closes the menu
  // and hands focus back to its button. Only for a menu that's on screen, and
  // only when focus is in the header or nowhere in particular: an overlay
  // opened over the page (search, the channel editor) keeps its own Escape.
  // (The rename field's Escape stops at the field.)
  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || searchStore.isOpen) return;
    const target = e.target as Node | null;
    if (target !== document.body && !(target && headerRef?.contains(target))) return;
    if (styleToolbarOpen && styleMenuEl) {
      styleToolbarOpen = false;
      styleBtnEl?.focus();
    } else if (feedViewStore.filterToolbarOpen && filterMenu) {
      if (filterMenu.foldOpenSection()) {
        e.preventDefault();
        return;
      }
      feedViewStore.setFilterToolbarOpen(false);
      filterBtnEl?.focus();
    } else {
      return;
    }
    e.preventDefault();
  }

  // Tabbing out of a menu (anywhere but back to its own button) puts it away,
  // so it never hangs open behind the focus.
  function closeOnTabAway(e: FocusEvent, button: HTMLElement | null) {
    const next = e.relatedTarget as Node | null;
    const menu = e.currentTarget as HTMLElement;
    if (!next || menu.contains(next) || button?.contains(next)) return;
    styleToolbarOpen = false;
    feedViewStore.setFilterToolbarOpen(false);
    feedViewStore.setSourcePopoverOpen(false);
  }

  function handleClickOutside(e: MouseEvent) {
    const target = e.target as Element;
    // The tabs beside them open menus of their own.
    const isInside = showTabs ? target.closest('.menu-anchor') : headerRef?.contains(target);
    if (
      (styleToolbarOpen || feedViewStore.filterToolbarOpen) &&
      headerRef &&
      !isInside &&
      document.contains(e.target as Node)
    ) {
      styleToolbarOpen = false;
      feedViewStore.setFilterToolbarOpen(false);
      feedViewStore.setSourcePopoverOpen(false);
    }
  }

  // Your own linkblog is one stream of your own posts — there is nothing to
  // filter by source or type, and the toolbar's Save turns whatever is set into
  // a feed channel, navigating you off the surface entirely.
  let isLinkblogView = $derived(feedViewStore.myLinkblogFilter);

  // Marks the Filter toggle while its toolbar is folded away.
  let filtersChanged = $derived(feedViewStore.hasActiveFilters);

  function toggleStyle() {
    styleToolbarOpen = !styleToolbarOpen;
    if (styleToolbarOpen) feedViewStore.setFilterToolbarOpen(false);
  }

  function toggleFilters() {
    const opening = !feedViewStore.filterToolbarOpen;
    feedViewStore.setFilterToolbarOpen(opening);
    if (opening) {
      styleToolbarOpen = false;
    } else {
      feedViewStore.setSourcePopoverOpen(false);
    }
  }

  // What the list shows, in the words the Queue's menu uses.
  let shown = $derived(feedViewStore.showOnlyUnread ? 'Unread' : 'All');
  let order = $derived(
    feedViewStore.currentSortOrder === 'oldest'
      ? 'Oldest'
      : feedViewStore.canSortByPopularity && feedViewStore.currentSortOrder === 'popular'
        ? 'Most shared'
        : 'Newest'
  );
  let layouts = $derived([
    ...(canShowSites
      ? [{ value: 'sites', name: 'Sites view', icon: 'layers', text: 'Sites' } as const]
      : []),
    { value: 'list', name: 'List view', icon: 'list', text: 'List' } as const,
    { value: 'expanded', name: 'Expanded view', icon: 'newspaper', text: 'Expand' } as const,
  ]);

  let menuItems = $derived.by(() => {
    const items: Array<{
      label: string;
      icon: string;
      onclick: () => void;
      variant?: 'danger';
    }> = [];
    if (onMarkAllAsRead) {
      items.push({
        label: 'Mark all as read',
        icon: 'check',
        onclick: onMarkAllAsRead,
      });
    }
    if (onEdit) {
      items.push({
        label: 'Edit',
        icon: 'edit',
        onclick: () => onEdit(),
      });
    }
    if (onDelete) {
      items.push({
        label: 'Delete',
        icon: 'trash',
        variant: 'danger',
        onclick: () => onDelete(),
      });
    }
    return items;
  });
</script>

{#snippet styleMenu()}
  {#if styleToolbarOpen}
    <div
      class="header-menu"
      role="dialog"
      aria-label="Style"
      bind:this={styleMenuEl}
      onfocusout={(e) => closeOnTabAway(e, styleBtnEl)}
    >
      <StyleOptions />
    </div>
  {/if}
{/snippet}

{#snippet filterPanel()}
  {#if feedViewStore.filterToolbarOpen}
    <div
      class="header-menu filter-menu"
      role="dialog"
      aria-label="Filter"
      onfocusout={(e) => closeOnTabAway(e, filterBtnEl)}
    >
      <FilterToolbar
        bind:this={filterMenu}
        {showSourceFilter}
        {onEditChannel}
        onMarkAllAsRead={showTabs ? onMarkAllAsRead : undefined}
      />
    </div>
  {/if}
{/snippet}

{#snippet tools()}
  {#if layout !== 'sites'}
    {#if !isLinkblogView}
      <div class="menu-anchor">
        <button
          class="shown"
          aria-haspopup="dialog"
          aria-expanded={feedViewStore.filterToolbarOpen}
          aria-label={`Showing ${shown.toLowerCase()}, ${order.toLowerCase()}${filtersChanged ? ', filtered' : ''}`}
          bind:this={filterBtnEl}
          onclick={toggleFilters}
        >
          <span class="what">{shown}</span>
          <span class="order"><span aria-hidden="true">·</span>{order}</span>
          {#if filtersChanged}<span class="filter-dot" aria-hidden="true"></span>{/if}
          <Icon name="chevron-down" size={14} />
        </button>
        {@render filterPanel()}
      </div>
    {/if}
    <div class="menu-anchor">
      <button
        class="shown"
        aria-label="Font and text size"
        aria-haspopup="dialog"
        aria-expanded={styleToolbarOpen}
        title="Font and text size"
        bind:this={styleBtnEl}
        onclick={toggleStyle}
      >
        <Icon name="type" size={16} />
      </button>
      {@render styleMenu()}
    </div>
  {/if}
  {#if onLayout}
    <ViewSwitch label="View" options={layouts} value={layout} onchange={onLayout} />
  {/if}
{/snippet}

<!-- A phone's: what the list shows opens as a sheet, with the type in it. -->
{#snippet phoneTools()}
  {#if layout !== 'sites'}
    <button class="shown" aria-haspopup="dialog" aria-label="View options" onclick={onOpenOptions}>
      <span>{isLinkblogView ? order : `${shown} · ${order}`}</span>
      {#if filtersChanged}<span class="filter-dot" aria-hidden="true"></span>{/if}
      <Icon name="chevron-down" size={14} />
    </button>
  {:else}
    <span></span>
  {/if}
  {#if onLayout}
    <ViewSwitch label="View" options={layouts} value={layout} onchange={onLayout} />
  {/if}
{/snippet}

<div bind:this={headerRef} use:shellToolbar>
  {#if showTabs && !mobileStore.isMobile}
    <FeedTabs {title} onEditSource={(id) => onEdit?.(id)} onRemoveSource={(id) => onDelete?.(id)}>
      {#if onRefresh}<RefreshButton {lastRefreshAt} {isRefreshing} {onRefresh} />{/if}
      {@render tools()}
    </FeedTabs>
  {:else}
    <PageTitle {title} onopen={onOpenSwitcher}>
      {#snippet menu()}
        <PageMenu {lastRefreshAt} {isRefreshing} {onRefresh} items={menuItems} />
      {/snippet}
      {#if mobileStore.isMobile}{@render phoneTools()}{:else}{@render tools()}{/if}
    </PageTitle>
  {/if}
</div>

<style>
  /* Quiet words beside the switch, as the Queue has. */
  .shown {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.4rem 0.5rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-md);
    line-height: 1.3;
    white-space: nowrap;
    cursor: pointer;
  }

  /* Its words start where the page does. */
  @media (--shell-mobile) {
    .shown {
      margin-left: -0.5rem;
      min-height: 2.5rem;
    }
  }

  .shown:hover,
  .shown[aria-expanded='true'] {
    background: var(--color-bg-secondary);
  }

  .shown .what {
    color: var(--color-text);
    font-weight: var(--weight-medium);
  }

  .shown .order {
    display: flex;
    gap: inherit;
  }

  @container page-title (max-width: 36rem) {
    .shown .order {
      display: none;
    }
  }

  /* Filters moved off their starting point. */
  .filter-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--color-primary, #0066cc);
  }

  /* Style and Filter open menus hung under their buttons: the same card as
     the reader's Share and Style menus. They live inside the header, so its
     click-outside closes them. */
  .menu-anchor {
    position: relative;
    display: flex;
  }

  .header-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 50;
    width: 240px;
    max-width: calc(100vw - 16px);
    max-height: calc(100dvh - 120px);
    overflow-y: auto;
    padding: 0.25rem;
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    /* Floating over the page: the one place a shadow belongs. */
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  }

  .header-menu.filter-menu {
    width: 300px;
  }
</style>
