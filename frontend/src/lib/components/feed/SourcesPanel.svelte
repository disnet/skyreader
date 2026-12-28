<script lang="ts">
  // Every source, by folder, opened from the first tab of Feeds (FeedTabs): find
  // one, read one, or a whole folder.
  import { onMount, tick } from 'svelte';
  import { goto } from '$app/navigation';
  import Icon from '$lib/components/Icon.svelte';
  import ContextMenu from '$lib/components/sidebar/ContextMenu.svelte';
  import FeedItem from '$lib/components/sidebar/FeedItem.svelte';
  import { fetchSingleFeed } from '$lib/services/feedFetcher';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { feedStatusStore } from '$lib/stores/feedStatus.svelte';
  import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { unreadCounts } from '$lib/stores/unreadCounts.svelte';
  import type { Subscription } from '$lib/types';
  import { arrivedSince } from '$lib/utils/lastVisit';
  import { sourceName, sourcesByFolder } from '$lib/utils/sourceFolders';
  import { categoryPath, FEEDS_PATH, feedPath } from '$lib/utils/viewNav';

  interface Props {
    /** What the page shows: all of them, one, or a folder. */
    isAll: boolean;
    feedId?: number;
    folder?: string | null;
    onEditSource: (id: number) => void;
    onRemoveSource: (id: number) => void;
    onclose: () => void;
  }

  let { isAll, feedId, folder = null, onEditSource, onRemoveSource, onclose }: Props = $props();

  // Keys pressed here aren't for the list behind.
  onMount(() => keyboardStore.suspend());

  let query = $state('');
  let wanted = $derived(query.trim().toLowerCase());
  let shown = $derived(
    sourcesByFolder(
      subscriptionsStore.subscriptions.filter((s) => sourceName(s).toLowerCase().includes(wanted))
    )
  );
  let hasSources = $derived(subscriptionsStore.subscriptions.length > 0);
  let showCounts = $derived(preferences.showUnreadCounts);

  /** With counts off, the sources with something unread from since the last visit. */
  let fresh = $derived.by(() => {
    const ids = new Set<number>();
    const since = feedsVisitStore.marker;
    if (showCounts || since === null) return ids;
    const now = Date.now();
    for (const post of articlesStore.allArticles) {
      if (arrivedSince(post, since, now) && !itemLabelsStore.isRead(post.guid)) {
        ids.add(post.subscriptionId);
      }
    }
    for (const sub of subscriptionsStore.subscriptions) {
      if (!sub.id || sub.sourceType !== 'atproto.documents') continue;
      const isFresh = socialStore.documents.some(
        (doc) =>
          doc.authorDid === sub.subjectDid &&
          (!sub.feedUrl?.startsWith('at://') || doc.siteUri === sub.feedUrl) &&
          arrivedSince(doc, since, now) &&
          !itemLabelsStore.isSocialRead(doc.recordUri)
      );
      if (isFresh) ids.add(sub.id);
    }
    return ids;
  });

  function unreadIn(sources: Subscription[]): number {
    return sources.reduce((sum, s) => sum + (unreadCounts.feedCounts.get(s.id ?? -1) ?? 0), 0);
  }

  function open(path: string) {
    onclose();
    sitesStore.setArranging(false);
    void goto(path);
  }

  function arrange() {
    onclose();
    preferences.setFeedsBySite(true);
    sitesStore.setArranging(true);
    void goto(FEEDS_PATH);
  }

  let menu = $state<{ x: number; y: number; id: number } | null>(null);
  let menuFrom: HTMLElement | null = null;
  function openMenu(e: MouseEvent, id: number) {
    e.preventDefault();
    // From the keyboard there's no pointer to open it at.
    const from = e.currentTarget as HTMLElement | null;
    const at = from?.getBoundingClientRect();
    menuFrom = from;
    menu = { x: e.clientX || (at?.left ?? 0), y: e.clientY || (at?.bottom ?? 0), id };
    void tick().then(() => document.querySelector<HTMLElement>('.context-menu button')?.focus());
  }

  // The menu lies outside the panel, which its Escape would close.
  function closeMenu(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !menu) return;
    e.preventDefault();
    e.stopPropagation();
    menu = null;
    menuFrom?.focus();
  }

  let panelEl = $state<HTMLElement | null>(null);

  function handleKeydown(e: KeyboardEvent) {
    const rows = [...(panelEl?.querySelectorAll<HTMLElement>('.pick, .feed-item') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Enter' && (e.target as Element).matches('input')) {
      e.preventDefault();
      if (wanted) panelEl?.querySelector<HTMLElement>('.feed-item')?.click();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const to = at + (e.key === 'ArrowDown' ? 1 : -1);
      if (to < 0) panelEl?.querySelector('input')?.focus();
      else rows[Math.min(to, rows.length - 1)]?.focus();
    }
  }

  function focusOnOpen(node: HTMLElement) {
    node.focus({ preventScroll: true });
  }
</script>

<svelte:document onkeydowncapture={closeMenu} />

{#snippet source(sub: Subscription)}
  {@const status = feedStatusStore.getStatus(sub.feedUrl ?? '')}
  <FeedItem
    subscription={sub}
    unreadCount={showCounts && sub.id ? (unreadCounts.feedCounts.get(sub.id) ?? 0) : 0}
    isNew={sub.id !== undefined && fresh.has(sub.id)}
    isActive={sub.id === feedId}
    hasError={status?.status === 'error' || status?.status === 'circuit-open'}
    errorMessage={status?.errorMessage ?? ''}
    errorDetails={feedStatusStore.getErrorDetails(sub.feedUrl ?? '')}
    onSelect={() => sub.id && open(feedPath(sub.id))}
    onContextMenu={(e) => sub.id && openMenu(e, sub.id)}
    onTouchStart={() => {}}
    onTouchEnd={() => {}}
    onTouchMove={() => {}}
    onRetry={() => fetchSingleFeed(sub, true, articlesStore.savedGuids)}
    onMoreClick={(e) => sub.id && openMenu(e, sub.id)}
  />
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="panel"
  role="dialog"
  aria-label="Sources"
  tabindex="-1"
  bind:this={panelEl}
  onkeydown={handleKeydown}
  onclickcapture={() => (menu = null)}
>
  {#if hasSources}
    <label class="find">
      <Icon name="search" size={16} />
      <input
        use:focusOnOpen
        bind:value={query}
        placeholder="Find a source"
        aria-label="Find a source"
        autocomplete="off"
      />
    </label>
  {/if}
  <div class="sources">
    {#if !wanted}
      <div class="group">
        <button class="pick all" class:active={isAll} onclick={() => open(FEEDS_PATH)}
          ><Icon name="inbox" size={16} />All sources</button
        >
        {#if !hasSources}<p>No sources yet</p>{/if}
      </div>
    {/if}
    {#each shown.folders as group (group.name)}
      {@const count = showCounts ? unreadIn(group.sources) : 0}
      <div class="group">
        <button
          class="pick folder"
          class:active={group.name === folder}
          title="Everything in {group.name}"
          onclick={() => open(categoryPath(group.name))}
          ><span>{group.name}</span>{#if count > 0}<small>{count}</small>{/if}</button
        >
        {#each group.sources as sub (sub.rkey)}{@render source(sub)}{/each}
      </div>
    {/each}
    {#if shown.loose.length > 0}
      <!-- A list with nothing over it, which may run on into the next column. -->
      <div class="group loose">
        {#if shown.folders.length > 0}<p>No folder</p>{/if}
        {#each shown.loose as sub (sub.rkey)}{@render source(sub)}{/each}
      </div>
    {/if}
    {#if wanted && shown.folders.length + shown.loose.length === 0}
      <p>No source by that name.</p>
    {/if}
  </div>
  <div class="foot">
    {#if hasSources}<button onclick={arrange}>Arrange sites</button>{/if}
    <button
      onclick={() => {
        onclose();
        sidebarStore.openAddFeedModal();
      }}>Add a source</button
    >
    <a href="/sources">Manage sources</a>
  </div>
</div>

{#if menu}
  {@const id = menu.id}
  <ContextMenu
    x={menu.x}
    y={menu.y}
    onEdit={() => {
      onclose();
      onEditSource(id);
    }}
    onDelete={() => {
      onclose();
      onRemoveSource(id);
    }}
    onClose={() => (menu = null)}
    deleteLabel="Unsubscribe"
  />
{/if}

<style>
  .panel {
    position: absolute;
    top: calc(100% + 0.375rem);
    left: -0.75rem;
    z-index: 30;
    display: flex;
    flex-direction: column;
    width: min(780px, 100%);
    max-height: calc(100dvh - var(--places-bar-height) - 6rem);
    overflow: hidden;
    border: 1px solid var(--color-border);
    border-radius: 14px;
    background: var(--ground-card);
    /* Floating over the page: the one place a shadow belongs. */
    box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);
    outline: none;
  }

  .find {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0 1.125rem;
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-secondary);
  }

  input {
    flex: 1;
    padding: 0.8125rem 0;
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-base);
  }

  .sources {
    flex: 1;
    overflow-y: auto;
    padding: 0.875rem 0.625rem 0.5rem;
    columns: 3 200px;
    column-gap: 0.5rem;
  }

  .group {
    margin-bottom: 0.875rem;
  }

  .group:not(.loose) {
    break-inside: avoid;
  }

  p {
    margin: 0;
    padding: 0.375rem 0.625rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .pick {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    width: 100%;
    padding: 0.375rem 0.625rem;
    border: none;
    border-radius: 8px;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  .pick span {
    flex: 1;
  }

  small {
    font-size: var(--text-xs);
    font-weight: var(--weight-regular);
  }

  .pick.folder {
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
  }

  .pick:hover {
    background: var(--color-bg-hover, rgba(128, 128, 128, 0.12));
  }

  .pick.active {
    background: var(--color-sidebar-active);
    color: var(--color-primary);
  }

  /* FeedItem is the sidebar's row: closer together here, and without the badge
     saying what kind of source it is. */
  .sources :global(.feed-item) {
    gap: 0.625rem;
    padding: 0.375rem 0.625rem;
    border-radius: 8px;
  }

  .sources :global(.source-type-icon) {
    display: none;
  }

  .sources :global(.feed-item.active .more-btn) {
    opacity: 1;
  }

  .pick:focus-visible,
  .sources :global(.feed-item:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.375rem;
    padding: 0.6875rem 1.25rem;
    border-top: 1px solid var(--color-border);
  }

  .foot > * {
    padding: 0;
    border: none;
    background: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    text-decoration: none;
    cursor: pointer;
  }

  .foot > *:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>
