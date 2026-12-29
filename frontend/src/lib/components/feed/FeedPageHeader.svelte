<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import NavigationDropdown from '$lib/components/NavigationDropdown.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import FilterToolbar from './FilterToolbar.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import ViewSwitch from '$lib/components/common/ViewSwitch.svelte';
  import FeedTabs from './FeedTabs.svelte';
  import PageMenu from './PageMenu.svelte';
  import RefreshButton from './RefreshButton.svelte';
  import StyleOptions from './StyleOptions.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { feedViewStore } from '$lib/stores/feedView.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { shellToolbar } from '$lib/actions/shell-toolbar';

  interface Props {
    title: string;
    feedId?: number;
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
    /** Feeds in the new design: opens with the channels, not its name (FeedTabs). */
    showTabs?: boolean;
    showSourceFilter?: boolean;
    hideControls?: boolean;
    onEditChannel?: (id: number) => void;
    /** A phone's sheets: the sources and channels, and what the list shows. */
    onOpenSwitcher?: () => void;
    onOpenOptions?: () => void;
  }

  let {
    title,
    feedId,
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
    hideControls = false,
    onEditChannel,
    onOpenSwitcher,
    onOpenOptions,
  }: Props = $props();

  // Tick counter to force re-evaluation of relative time
  let tick = $state(0);
  let intervalId: ReturnType<typeof setInterval> | null = null;

  // Debounce refresh button
  let lastRefreshClick = 0;
  const DEBOUNCE_MS = 2000;

  function handleRefresh() {
    const now = Date.now();
    if (now - lastRefreshClick < DEBOUNCE_MS) return;
    lastRefreshClick = now;
    onRefresh?.();
  }

  onMount(() => {
    // Update relative time every minute
    intervalId = setInterval(() => {
      tick++;
    }, 60000);
    document.addEventListener('click', handleClickOutside, true);
    document.addEventListener('keydown', handleKeydown);
  });

  onDestroy(() => {
    if (intervalId) clearInterval(intervalId);
    document.removeEventListener('click', handleClickOutside, true);
    document.removeEventListener('keydown', handleKeydown);
    // Its menus go with it, or they'd be open on the next page that has them.
    feedViewStore.setFilterToolbarOpen(false);
    feedViewStore.setSourcePopoverOpen(false);
  });

  // Use tick to force re-evaluation (void to suppress unused warning)
  let relativeTime = $derived(
    lastRefreshAt ? (void tick, formatRelativeTime(lastRefreshAt)) : null
  );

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

  let dropdownOpen = $derived(sidebarStore.navigationDropdownOpen);
  let isSavedView = $derived(Boolean(feedViewStore.savedFilter) || feedViewStore.isSavedChannel);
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

  // The new design's: what the list shows, in the words the Queue's menu uses.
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

{#if newDesign.on}
  <div bind:this={headerRef} use:shellToolbar>
    {#if showTabs && newDesign.active}
      <FeedTabs {title} onEditSource={(id) => onEdit?.(id)} onRemoveSource={(id) => onDelete?.(id)}>
        {#if onRefresh}<RefreshButton {lastRefreshAt} {isRefreshing} {onRefresh} />{/if}
        {@render tools()}
      </FeedTabs>
    {:else}
      <PageTitle {title} onopen={onOpenSwitcher}>
        {#snippet menu()}
          <!-- Without controls it only says when the reader's offline. -->
          <PageMenu
            {...hideControls ? {} : { lastRefreshAt, isRefreshing, onRefresh, items: menuItems }}
          />
        {/snippet}
        {#if !hideControls}
          {#if newDesign.active}{@render tools()}{:else}{@render phoneTools()}{/if}
        {/if}
      </PageTitle>
    {/if}
  </div>
{:else}
  <div class="feed-header-fixed" bind:this={headerRef} use:shellToolbar>
    <div class="feed-header-controls">
      <div class="control-left feed-title-group" class:dropdown-open={dropdownOpen}>
        <NavigationDropdown currentTitle={title} />
        {#if menuItems.length > 0}
          <PopoverMenu items={menuItems} />
        {/if}
        {#if relativeTime}
          <span class="divider"></span>
        {/if}
        {#if relativeTime}
          <div class="last-updated">
            <span class="last-updated-text">Updated {relativeTime}</span>
            {#if onRefresh}
              <button
                class="refresh-btn"
                onclick={handleRefresh}
                disabled={isRefreshing || !syncStore.isOnline}
                aria-label="Refresh feeds"
              >
                <span class:spinning={isRefreshing}>↻</span>
              </button>
            {/if}
            {#if !syncStore.isOnline}
              <span class="offline-badge">Offline</span>
            {/if}
          </div>
        {/if}
        {#if !relativeTime && !syncStore.isOnline}
          <div class="last-updated">
            <span class="offline-badge">Offline</span>
          </div>
        {/if}
      </div>

      {#if !hideControls}
        <div class="control-right">
          {#if isSavedView}
            <div class="view-toggle" role="group" aria-label="Saved view">
              <!-- Inbox / Archive and the sort share one menu in the page body
                 (library/QueueControls). -->
              <button
                class:active={savedSearchStore.open || savedSearchStore.active}
                onclick={() => savedSearchStore.toggle()}
                aria-label="Search saved items"
                aria-pressed={savedSearchStore.open}
                title="Search saved (/)"
              >
                <Icon name="search" size={16} />
                <span class="btn-label">Search</span>
              </button>
              <span class="toggle-divider"></span>
              <button
                onclick={() => sidebarStore.openSaveArticleModal()}
                aria-label="Save article by URL"
                title="Save article by URL"
              >
                <Icon name="plus" size={16} />
                <span class="btn-label">Add</span>
              </button>
              {#if feedViewStore.isSavedChannel && onEditChannel}
                <span class="toggle-divider"></span>
                <button
                  onclick={() => {
                    // `viewFilter` is the channel's uuid, not its Dexie id.
                    const id = feedViewStore.activeFilteredView?.id;
                    if (id != null) onEditChannel(id);
                  }}
                  aria-label="Edit channel"
                  title="Edit channel"
                >
                  <Icon name="edit" size={16} />
                  <span class="btn-label">Edit</span>
                </button>
              {/if}
            </div>
          {:else}
            <div class="view-toggle" role="group" aria-label="View controls">
              {#if onLayout}
                {#if canShowSites}
                  <button
                    class:active={layout === 'sites'}
                    onclick={() => onLayout('sites')}
                    aria-label="Sites view"
                    title="Sites view"
                  >
                    <Icon name="layers" size={16} />
                    <span class="btn-label">Sites</span>
                  </button>
                {/if}
                <button
                  class:active={layout === 'list'}
                  onclick={() => onLayout('list')}
                  aria-label="List view"
                  title="List view"
                >
                  <Icon name="list" size={16} />
                  <span class="btn-label">List</span>
                </button>
                <button
                  class:active={layout === 'expanded'}
                  onclick={() => onLayout('expanded')}
                  aria-label="Expanded view"
                  title="Expanded view"
                >
                  <Icon name="newspaper" size={16} />
                  <span class="btn-label">Expand</span>
                </button>
                {#if layout !== 'sites'}<span class="toggle-divider"></span>{/if}
              {/if}
              <!-- These are the list's: sites have their own say in what shows. -->
              {#if layout !== 'sites'}
                <div class="menu-anchor">
                  <button
                    class:active={styleToolbarOpen}
                    onclick={toggleStyle}
                    aria-label="Toggle style"
                    aria-haspopup="dialog"
                    aria-expanded={styleToolbarOpen}
                    title="Font and text size"
                    bind:this={styleBtnEl}
                  >
                    <Icon name="type" size={16} />
                    <span class="btn-label menu-label">Style</span>
                    <span class="caret" aria-hidden="true"
                      ><Icon name="chevron-down" size={12} /></span
                    >
                  </button>
                  {#if !isSavedView}{@render styleMenu()}{/if}
                </div>
                {#if !isLinkblogView}
                  <span class="toggle-divider"></span>
                  <div class="menu-anchor">
                    <button
                      class="filter-toggle-btn"
                      class:active={feedViewStore.filterToolbarOpen}
                      aria-haspopup="dialog"
                      aria-expanded={feedViewStore.filterToolbarOpen}
                      bind:this={filterBtnEl}
                      onclick={toggleFilters}
                      aria-label={filtersChanged ? 'Toggle filters (changed)' : 'Toggle filters'}
                      title={filtersChanged ? 'Filter (changed)' : 'Filter'}
                    >
                      <span class="filter-icon">
                        <Icon name="filter" size={16} />
                        {#if filtersChanged}
                          <span class="filter-dot" aria-hidden="true"></span>
                        {/if}
                      </span>
                      <span class="btn-label menu-label">Filter</span>
                      <span class="caret" aria-hidden="true"
                        ><Icon name="chevron-down" size={12} /></span
                      >
                    </button>
                    {#if !feedViewStore.isSavedChannel}{@render filterPanel()}{/if}
                  </div>
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* The page's control bar. `shellToolbar` moves it out of the content card
     and into the shell's toolbar strip, where it sits on the ground colour
     directly above the card — so the card's top edge stays put and no divider
     or scroll-aware state is needed to separate the two. The strip is the
     bar's background; the bar itself is transparent. */
  .feed-header-fixed {
    background: transparent;
  }

  /* The bar spans the card's full width rather than tracking the 800px reading
     column: the title anchors the card's left edge and the controls its right,
     so the strip frames the card instead of floating a second column above it. */
  .feed-header-controls {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.75rem;
    min-height: var(--shell-bar-height);
    padding: 0.25rem var(--shell-bar-inset);
  }

  .control-left {
    min-width: 0;
    flex: 0 1 auto;
  }

  /* The buttons carry their own 0.6rem of padding; pulling it back out lands
     their glyphs on the same inset as the title on the other edge, instead of
     leaving the right side visibly further from the card than the left. */
  .control-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-shrink: 0;
    margin-right: -0.6rem;
  }

  .feed-title-group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    max-width: 100%;
  }

  .feed-title-group.dropdown-open {
    z-index: 1002;
  }

  .divider {
    width: 1px;
    height: 1rem;
    background: var(--color-border);
    opacity: 0.5;
    flex-shrink: 0;
  }

  /* In the phone layout the mobile bottom bar takes over. */
  @media (--shell-mobile) {
    .feed-header-fixed {
      display: none;
    }
  }

  /* On narrower desktops, drop the control labels to icons so the bar never
     crowds against the title group. */
  @media (max-width: 1100px) {
    .btn-label {
      display: none;
    }

    .view-toggle button {
      padding: 0.4rem;
    }

    .control-right {
      margin-right: -0.4rem;
    }
  }

  .last-updated {
    font-size: var(--text-2xs);
    color: var(--color-text-muted, var(--color-text-secondary));
    display: flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
  }

  .last-updated-text {
    white-space: nowrap;
  }

  .offline-badge {
    font-size: var(--text-3xs);
    font-weight: var(--weight-semibold);
    text-transform: uppercase;
    letter-spacing: var(--tracking-wide);
    color: var(--color-warning-text, #92400e);
    background: var(--color-warning-bg, #fef3c7);
    padding: 0.125rem 0.375rem;
    border-radius: 4px;
    white-space: nowrap;
  }

  .refresh-btn {
    background: none;
    border: none;
    padding: 0.125rem;
    cursor: pointer;
    color: inherit;
    font-size: var(--text-base);
    line-height: var(--leading-none);
    opacity: 0.8;
    transition: opacity 0.15s;
  }

  .refresh-btn:hover:not(:disabled) {
    opacity: 1;
  }

  .refresh-btn:disabled {
    cursor: default;
  }

  .refresh-btn .spinning {
    display: inline-block;
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  .view-toggle {
    display: flex;
    align-items: center;
    gap: 0.125rem;
  }

  .view-toggle button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.35rem;
    background: none;
    border: none;
    padding: 0.4rem 0.6rem;
    border-radius: 6px;
    cursor: pointer;
    color: var(--color-text-secondary);
    transition:
      background-color 0.15s ease,
      color 0.15s ease;
  }

  /* On the ground colour a Sunken fill would be invisible, so the selected
     control takes the card's own surface — it reads as the chip being lifted
     to the same plane as the content it controls. */
  .view-toggle button.active {
    background: var(--color-bg);
    color: var(--color-text);
  }

  .view-toggle button:hover:not(.active) {
    color: var(--color-text);
  }

  /* Filters moved off their starting point: a small One Blue dot on the icon,
     the same mark the mobile bar's View options button wears. */
  .filter-icon {
    position: relative;
    display: inline-flex;
  }

  .filter-dot {
    position: absolute;
    top: -2px;
    right: -3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--color-primary, #0066cc);
  }

  .btn-label {
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .toggle-divider {
    width: 1px;
    height: 1rem;
    background: var(--color-border, #e0e0e0);
    margin: 0 0.25rem;
    opacity: 0.5;
  }

  /* The new design's: quiet words beside the switch, as the Queue has. */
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

  .shown .filter-dot {
    position: static;
  }

  /* Filter toggle button */
  .filter-toggle-btn {
    position: relative;
  }

  /* Style and Filter open menus hung under their buttons: the same card as
     the reader's Share and Style menus. They live inside the header, so its
     click-outside closes them. */
  .menu-anchor {
    position: relative;
    display: flex;
  }

  .caret {
    display: flex;
    margin-left: -0.15rem;
    opacity: 0.7;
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

  @media (prefers-color-scheme: dark) {
    .offline-badge {
      color: #fbbf24;
      background: rgba(251, 191, 36, 0.15);
    }
  }
</style>
