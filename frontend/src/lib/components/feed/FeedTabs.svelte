<script lang="ts">
  // The top of Feeds in the new desktop design: the sources as the first tab,
  // which opens them all (SourcesPanel), then each channel as a tab, and across
  // from them what changes how the page is shown.
  import { tick, type Snippet } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import Icon from '$lib/components/Icon.svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { unreadCounts } from '$lib/stores/unreadCounts.svelte';
  import type { FilteredView } from '$lib/types';
  import { getFaviconUrl } from '$lib/utils/favicon';
  import { useNewInFeeds } from '$lib/hooks/useNewInFeeds.svelte';
  import { isSavesChannel } from '$lib/utils/savesChannel';
  import { isFeedsHome } from '$lib/utils/lastVisit';
  import { channelPath, FEEDS_PATH } from '$lib/utils/viewNav';
  import SourcesPanel from './SourcesPanel.svelte';

  interface Props {
    /** What the page shows: a source, a folder, a channel, or all of Feeds. */
    title: string;
    onEditSource: (id: number) => void;
    onRemoveSource: (id: number) => void;
    /** Across from the tabs. */
    children: Snippet;
  }

  let { title, onEditSource, onRemoveSource, children }: Props = $props();

  let params = $derived($page.url.searchParams);
  let openChannel = $derived(params.get('view'));
  let feedId = $derived(params.get('feed') ? Number(params.get('feed')) : undefined);
  let isAll = $derived(isFeedsHome($page.url));
  let source = $derived(feedId === undefined ? undefined : subscriptionsStore.byId.get(feedId));
  let favicon = $derived(
    source && (source.customIconUrl || getFaviconUrl(source.siteUrl || source.feedUrl || ''))
  );
  let brokenFavicon = $state<string | null>(null);

  let channels = $derived(filteredViewsStore.views);
  let showCounts = $derived(preferences.showUnreadCounts);
  let total = $derived(showCounts ? unreadCounts.totalArticles + unreadCounts.totalSocial : 0);

  // With counts off, a dot while something else in Feeds is open (hooks/useNewInFeeds).
  const feeds = useNewInFeeds(
    () => $page.url,
    () => !showCounts
  );

  function countOf(view: FilteredView): number {
    if (view.id == null || !(showCounts || isSavesChannel(view))) return 0;
    return unreadCounts.channelCounts.get(view.id) ?? 0;
  }

  // The channels that don't fit go under More, but never the open one. Before any
  // does, the buttons across from them give up their words.
  let row = $state<HTMLElement | null>(null);
  let under = $state.raw<ReadonlySet<string>>(new Set());
  let tight = $state(false);
  const GAP = 2;

  function fit() {
    if (!row) return;
    // The open tab at its full width, before any giving way.
    row.classList.add('measuring');
    const width = (el: Element | null) => (el ? (el as HTMLElement).offsetWidth + GAP : 0);
    const tabs = [...row.querySelectorAll<HTMLElement>('[data-channel-uuid]')];
    const more = width(row.querySelector('.more'));
    const always = width(row.querySelector('.source')) + width(row.querySelector('.new')) + 10;
    const all = always + tabs.reduce((sum, tab) => sum + width(tab), 0);
    const tools = row.querySelector<HTMLElement>('.tools')!;
    const roomWith = (isTight: boolean) => {
      row!.classList.toggle('tight', isTight);
      return row!.clientWidth - tools.offsetWidth - 20;
    };
    const isTight = all > roomWith(false);
    let room = roomWith(isTight);
    const hidden = new Set<string>();
    if (isTight && all > room) {
      room -= always + more;
      const open = tabs.find((tab) => tab.dataset.channelUuid === openChannel);
      room -= width(open ?? null);
      let isFull = false;
      for (const tab of tabs) {
        if (tab === open) continue;
        room -= width(tab);
        isFull ||= room < 0;
        if (isFull) hidden.add(tab.dataset.channelUuid!);
      }
    }
    row.classList.remove('measuring');
    tight = isTight;
    if (hidden.size !== under.size || [...hidden].some((uuid) => !under.has(uuid))) under = hidden;
  }

  $effect(() => {
    if (!row) return;
    // Everything in it that can change its width, the names and counts in the tabs too.
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    for (const el of row.querySelectorAll('.tools, .source')) observer.observe(el);
    return () => observer.disconnect();
  });
  $effect(() => {
    void [openChannel, ...channels.flatMap((view) => [view.uuid, view.name, countOf(view)])];
    fit();
  });

  async function move(view: FilteredView, by: -1 | 1) {
    const next = channels.map((v) => v.uuid);
    const at = next.indexOf(view.uuid);
    // Past the ones under More too: moving among those would show nothing.
    let to = at + by;
    while (under.has(next[to])) to += by;
    to = Math.max(0, Math.min(next.length - 1, to));
    if (at === -1 || to === at) return;
    next.splice(to, 0, ...next.splice(at, 1));
    // Moving the tab in the page takes the focus from its menu.
    const from = document.activeElement as HTMLElement | null;
    void filteredViewsStore.reorder(next);
    await tick();
    from?.focus();
  }

  async function remove(id: number) {
    if (!confirm('Are you sure you want to delete this channel?')) return;
    await filteredViewsStore.remove(id);
    void goto(FEEDS_PATH);
  }

  function menuFor(view: FilteredView, index: number) {
    const id = view.id;
    if (id == null) return [];
    // Both always there, so no other takes the place of one that's pressed again.
    const step = (label: string, icon: string, by: -1 | 1) => ({
      ...{ label, icon, keepOpen: true, disabled: !channels[index + by] },
      onclick: () => void move(view, by),
    });
    return [
      { label: 'Edit channel', icon: 'edit', onclick: () => sidebarStore.openChannelModal(id) },
      step('Move left', 'arrow-left', -1),
      step('Move right', 'arrow-right', 1),
      {
        label: 'Delete channel',
        icon: 'trash',
        variant: 'danger' as const,
        onclick: () => void remove(id),
      },
    ];
  }

  let sourcesOpen = $state(false);
  let sourcesButton = $state<HTMLElement | null>(null);
  let sourcesEl = $state<HTMLElement | null>(null);

  function handleClick(e: MouseEvent) {
    const target = e.target as Node;
    if (!sourcesOpen || !document.contains(target)) return;
    if (!sourcesEl?.contains(target) && !sourcesButton?.contains(target)) sourcesOpen = false;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || !sourcesOpen) return;
    e.preventDefault();
    sourcesOpen = false;
    sourcesButton?.focus();
  }

  function closeOnTabAway(e: FocusEvent) {
    const next = e.relatedTarget as Node | null;
    if (next && !sourcesEl?.contains(next) && !sourcesButton?.contains(next)) sourcesOpen = false;
  }
</script>

<svelte:document onclickcapture={handleClick} onkeydown={handleKeydown} />

{#snippet chevron()}
  <span class="chevron"><Icon name="chevron-down" size={14} /></span>
{/snippet}

<div class="feed-tabs">
  <h1 class="sr-only">{title}</h1>
  <div class="row" class:tight bind:this={row}>
    <nav aria-label="Feeds">
      <div class="tab source" class:open={!openChannel}>
        <a
          href={openChannel || isAll ? FEEDS_PATH : $page.url.pathname + $page.url.search}
          aria-current={openChannel ? undefined : 'page'}
          title={openChannel || isAll ? undefined : title}
          onclick={() => sitesStore.setArranging(false)}
        >
          {#if openChannel || isAll}
            All sources
            {#if total > 0}
              <span class="count">{total}</span>
            {:else if feeds.isNew}
              <span class="new-dot" role="img" aria-label="New since your last visit"></span>
            {/if}
          {:else}
            {#if favicon && favicon !== brokenFavicon}
              <img src={favicon} alt="" onerror={() => (brokenFavicon = favicon || null)} />
            {/if}
            <span class="name">{title}</span>
          {/if}
        </a>
        {#if !openChannel && !isAll}
          <a class="back" href={FEEDS_PATH} aria-label="Back to all sources" title="All sources"
            ><Icon name="x" size={14} /></a
          >
        {/if}
        <button
          class="opens"
          aria-label="Choose a source"
          title="Choose a source"
          aria-haspopup="dialog"
          aria-expanded={sourcesOpen}
          bind:this={sourcesButton}
          onclick={() => (sourcesOpen = !sourcesOpen)}>{@render chevron()}</button
        >
      </div>

      {#each channels as view, i (view.uuid)}
        {@const isOpen = view.uuid === openChannel}
        {@const count = countOf(view)}
        <div
          class="tab"
          class:open={isOpen}
          class:under={under.has(view.uuid)}
          data-channel-uuid={view.uuid}
        >
          <a href={channelPath(view.uuid)} aria-current={isOpen ? 'page' : undefined}>
            <span class="name">{view.name}</span>
            {#if count > 0}<span class="count">{count}</span>{/if}
          </a>
          {#if isOpen}
            <PopoverMenu items={menuFor(view, i)} label="Change {view.name}" trigger={chevron} />
          {/if}
        </div>
      {/each}

      <div class="tab more" class:under={under.size === 0}>
        <PopoverMenu
          items={channels
            .filter((view) => under.has(view.uuid))
            .map((view) => ({
              label: countOf(view) > 0 ? `${view.name} (${countOf(view)})` : view.name,
              onclick: () => void goto(channelPath(view.uuid)),
            }))}
          label="More channels"
        >
          {#snippet trigger()}<span class="words">More</span>{@render chevron()}{/snippet}
        </PopoverMenu>
      </div>
      <div class="tab new">
        <button
          aria-label="New channel"
          title="New channel"
          onclick={() => sidebarStore.openChannelModal(null, 'feed')}
        >
          <span class="plus"><Icon name="plus" size={16} /></span>
          <!-- With no channel beside it, it says what it's for. -->
          {#if channels.length === 0}New channel{/if}
        </button>
      </div>
    </nav>
    <div class="tools">{@render children()}</div>

    {#if sourcesOpen}
      <div class="over" bind:this={sourcesEl} onfocusout={closeOnTabAway}>
        <SourcesPanel
          {isAll}
          {feedId}
          folder={params.get('category')}
          {onEditSource}
          {onRemoveSource}
          onclose={() => (sourcesOpen = false)}
        />
      </div>
    {/if}
  </div>
</div>

<style>
  .feed-tabs {
    --color-bg: var(--ground-card);
    --color-bg-secondary: color-mix(in srgb, var(--ground-card) 60%, var(--ground));
    --color-text-secondary: var(--ground-dim);
    padding: 0.75rem 1rem;
  }

  /* Its menus open over the page. */
  .row {
    position: relative;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 1.25rem;
    min-height: 2.25rem;
  }

  nav {
    flex: 1;
    display: flex;
    gap: 2px;
    min-width: 0;
    /* The first tab's words start where the page does. */
    margin-inline-start: -0.75rem;
  }

  .tab {
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    border-radius: 999px;
    color: var(--ground-dim);
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    white-space: nowrap;
  }

  .tab.under {
    position: absolute;
    visibility: hidden;
  }

  .tab.open {
    background: var(--ground-card);
    color: var(--color-text);
    box-shadow: 0 1px 2px rgba(15, 31, 46, 0.12);
  }

  /* With every other channel under More, its name gives way too. */
  .tab.open,
  .tab.open > a:not(.back) {
    flex-shrink: 1;
    min-width: 0;
  }

  :global(.measuring) .tab.open {
    flex-shrink: 0;
  }

  a,
  .tab :global(button:not([role])) {
    display: flex;
    align-items: center;
    gap: 0.4375rem;
    padding: 0.5rem 0.75rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: inherit;
    font: inherit;
    line-height: 1.3;
    text-decoration: none;
    cursor: pointer;
  }

  a:hover,
  .tab :global(button:not([role]):hover) {
    color: var(--color-text);
  }

  a:focus-visible,
  .tab :global(button:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: -1px;
  }

  .name {
    max-width: 15rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .new-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-primary);
  }

  .count {
    font-size: var(--text-sm);
    opacity: 0.8;
  }

  img {
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }

  .chevron,
  .plus {
    display: flex;
  }

  /* After a name, close to it. */
  .tab .opens,
  .tab.open :global(.popover-menu > button) {
    margin-inline-start: -0.5rem;
    padding: 0.5625rem 0.75rem 0.5625rem 0.25rem;
  }

  .tab .back {
    margin-inline-start: -0.5rem;
    padding: 0.5625rem 0.375rem;
    color: var(--ground-dim);
  }

  .new button {
    padding: 0.5625rem;
  }

  /* The sources stand a little apart from the channels. */
  .source {
    margin-inline-end: 0.625rem;
  }

  .source::after {
    content: '';
    position: absolute;
    inset: 0.625rem -0.375rem 0.625rem auto;
    width: 1px;
    background: color-mix(in srgb, var(--ground-dim) 35%, transparent);
  }

  .tools {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .tight .tools :global(:is(.ago, .order, .view-switch span)) {
    display: none;
  }

  /* The panel places itself by the row. */
  .over {
    display: contents;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
