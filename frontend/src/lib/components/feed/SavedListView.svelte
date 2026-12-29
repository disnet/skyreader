<script lang="ts">
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { appScrollBy, appViewportRect } from '$lib/utils/appScroll';
  import SavedCard from './SavedCard.svelte';
  import ReaderPages from './ReaderPages.svelte';
  import SavedReader from './SavedReader.svelte';
  import InfiniteScrollSentinel from '$lib/components/common/InfiniteScrollSentinel.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import SaveLinkPanel from '$lib/components/add/SaveLinkPanel.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import {
    feedViewStore,
    archiveSaves,
    getSavedDate,
    type FeedDisplayItem,
  } from '$lib/stores/feedView.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { savedConnectionsStore } from '$lib/stores/savedConnections.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import SelectionBar from '$lib/components/library/SelectionBar.svelte';
  import { librarySelection, saveForRow } from '$lib/stores/librarySelection.svelte';
  import { saveAge } from '$lib/utils/saveAge';
  import type { SavedItem } from '$lib/types';
  import { toggleDone } from '$lib/services/finish';
  import { DONE_PATH } from '$lib/utils/viewNav';

  interface Props {
    onReaderChange?: (open: boolean) => void;
  }

  let { onReaderChange }: Props = $props();

  // Shared reader stack (same as the feed): curated Collection pieces open in-app
  // on top of the edition, with Back returning to it.
  const reader = useReaderStack({ onReaderChange: (open) => onReaderChange?.(open) });
  let readerItem = $derived(reader.readerItem);
  const openReader = reader.openReader;
  const closeReader = reader.closeReader;

  // Element refs for scroll management
  let articleElements = $state<HTMLElement[]>([]);

  // The inbox is divided by when each was saved, while it's in that order. A
  // search ranks its matches, so it isn't. `now` moves on its own, as Home's does,
  // so a day that turns over while the Queue is open moves the headings.
  let now = $state(Date.now());
  $effect(() => {
    const tick = () => (now = Date.now());
    const timer = setInterval(tick, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  });
  let ages = $derived.by((): string[] => {
    const order = feedViewStore.currentSortOrder;
    if (feedViewStore.savedView !== 'inbox' || savedSearchStore.active) return [];
    if (order !== 'newest' && order !== 'oldest') return [];
    return feedViewStore.savedItems.map((row) => saveAge(getSavedDate(row), now));
  });

  function scrollToCenter(index?: number) {
    const targetIndex = index ?? feedViewStore.selectedIndex;
    const el = articleElements[targetIndex];
    if (!el) return;

    // A quarter of the way down the *scroll viewport*, which on desktop is the
    // framed content card — inset from the window by the toolbar strip.
    const rect = el.getBoundingClientRect();
    const viewport = appViewportRect();
    const offset = rect.top - (viewport.top + viewport.height / 4);

    appScrollBy({ top: offset, behavior: 'instant' });
  }

  // New Semble connections for the cards' badges; cheap, and throttled in the store.
  $effect(() => {
    void savedConnectionsStore.load();
    void savedWatchesStore.load();
  });

  // When a URL is added, open its reader as soon as the new item lands in the
  // list (savesStore signals which key to open after the save + navigation).
  $effect(() => {
    const key = savesStore.pendingOpenKey;
    if (!key) return;
    const item = feedViewStore.savedItems.find((i) => i.key === key);
    if (item) {
      savesStore.pendingOpenKey = null;
      if (readerItem?.key !== key) openReader(item);
    }
  });

  // --- Select mode (bulk add to / remove from a collection) ---
  let selecting = $derived(librarySelection.active);
  // Every save the Queue holds right now (all pages), for Select all. Built only
  // while selecting: it resolves each row to its save.
  let selectableSaves = $derived.by((): SavedItem[] => {
    if (!selecting) return [];
    const seen = new Set<string>();
    const out: SavedItem[] = [];
    for (const row of feedViewStore.allSavedItems) {
      const save = saveForRow(row);
      if (save && !seen.has(save.rkey)) {
        seen.add(save.rkey);
        out.push(save);
      }
    }
    return out;
  });

  // Done, for many: each save and the rows showing it get the label, as a row's own
  // Done does (a row's key isn't always one of its save's).
  function archiveSelected(saves: SavedItem[]): Promise<void> {
    const chosen = new Set(saves.map((s) => s.rkey));
    const rowKeys = feedViewStore.allSavedItems
      .filter((row) => {
        const save = saveForRow(row);
        return save ? chosen.has(save.rkey) : false;
      })
      .map((row) => row.key);
    return archiveSaves(saves, rowKeys);
  }

  function toggleRow(item: FeedDisplayItem) {
    const save = saveForRow(item);
    if (save) librarySelection.toggle(save.rkey);
  }

  function isRowChecked(item: FeedDisplayItem): boolean {
    if (!selecting) return false;
    const save = saveForRow(item);
    return save ? librarySelection.has(save.rkey) : false;
  }

  // Leaving the Queue ends the selection, so the Shelf doesn't open in it.
  $effect(() => () => librarySelection.end());

  // The Queue is what's still to read, and what's done is on the Shelf. A search
  // looks through both, a half at a time: this is how many are in the other.
  let done = $derived(feedViewStore.savedView === 'archive');
  let otherViewCount = $derived(feedViewStore.savedSearchOtherViewCount);
  let otherMatches = $derived(
    `${otherViewCount} ${otherViewCount === 1 ? 'match' : 'matches'} ${done ? 'still to read' : "you're done with"}`
  );
  function searchOther() {
    feedViewStore.setSavedView(done ? 'inbox' : 'archive');
  }
  $effect(() => {
    if (!savedSearchStore.active && !feedViewStore.isSavedChannel) feedViewStore.showStillToRead();
  });

  function handleArchive(item: FeedDisplayItem) {
    toggleDone(item);
    reader.closeItem(item);
  }

  function handleRemoveBookmark(item: FeedDisplayItem) {
    if (item.type === 'article') {
      itemLabelsStore.toggleSave(item.key, 'article', item.item.url, item.item.title, {
        type: 'article',
        guid: item.item.guid,
        url: item.item.url,
        title: item.item.title,
        author: item.item.author,
        summary: item.item.summary,
        imageUrl: item.item.imageUrl,
        publishedAt: item.item.publishedAt,
      });
    } else if (item.type === 'saved') {
      savesStore.remove(item.item.rkey);
    } else if (item.type === 'document') {
      itemLabelsStore.toggleSave(
        item.key,
        'document',
        item.item.canonicalUrl || item.item.path || '',
        item.item.title,
        {
          type: 'document',
          recordUri: item.item.recordUri,
          url: item.item.canonicalUrl || item.item.path || '',
          title: item.item.title,
          description: item.item.description,
          publishedAt: item.item.publishedAt,
        }
      );
    }
    reader.closeItem(item);
  }

  function handleSelect(index: number) {
    feedViewStore.select(index);
  }

  export function openSelectedReader() {
    reader.openSelectedReader();
  }

  export function getArticleElements(): HTMLElement[] {
    return articleElements;
  }

  export { scrollToCenter };
</script>

{#if readerItem}
  <ReaderPages {reader}>
    {#snippet children(item)}
      <SavedReader
        readerItem={item}
        onClose={() => reader.closeItem(item)}
        onArchive={() => handleArchive(item)}
        onRemove={() => handleRemoveBookmark(item)}
      />
    {/snippet}
  </ReaderPages>
{/if}

{#if selecting && !readerItem}
  <SelectionBar saves={selectableSaves} finish={done ? null : archiveSelected} />
{/if}

<div
  class="bookmark-list"
  class:tiles={newDesign.on}
  class:lies-on-ground={newDesign.on}
  class:hidden-behind-reader={readerItem !== null}
  class:selecting
>
  {#each feedViewStore.savedItems as displayItem, index (displayItem.key)}
    {@const age = ages[index] !== ages[index - 1] ? ages[index] : null}
    {#if age && !newDesign.on}<h2 class="age">{age}</h2>{/if}
    <div class="slot" bind:this={articleElements[index]}>
      {#if age && newDesign.on}<h2 class="age">{age}</h2>{/if}
      <SavedCard
        {displayItem}
        tile={newDesign.on}
        selected={feedViewStore.selectedKey === displayItem.key}
        onOpen={() => openReader(displayItem)}
        onHover={() => handleSelect(index)}
        onArchive={() => handleArchive(displayItem)}
        onRemove={() => handleRemoveBookmark(displayItem)}
        {selecting}
        checked={isRowChecked(displayItem)}
        onToggleSelect={() => toggleRow(displayItem)}
      />
    </div>
  {/each}

  {#if feedViewStore.savedItems.length === 0}
    {#if savedSearchStore.active}
      <EmptyState
        title={`No matches for “${savedSearchStore.appliedQuery}”`}
        description={otherViewCount > 0
          ? done
            ? "Nothing you're done with matches."
            : 'Nothing left to read matches.'
          : 'Try fewer or different words.'}
        actionText={otherViewCount > 0 ? otherMatches : undefined}
        onAction={otherViewCount > 0 ? searchOther : undefined}
      />
    {:else if !done}
      {@const finished = savesStore.articles.length > 0 && !feedViewStore.isSavedChannel}
      <EmptyState
        title={finished ? 'Nothing left to read' : 'Your Queue is empty'}
        description={finished
          ? "Everything you've finished is on your Shelf. Paste a link to read something new."
          : 'Paste a link to any article and it waits here to be read.'}
      />
      {#if auth.isAuthenticated}
        <div class="queue-paste">
          <SaveLinkPanel inline />
        </div>
      {/if}
    {:else}
      <EmptyState
        title="Nothing done yet"
        description="Choose Done when you've read something and it moves here. It's on your Shelf too."
      />
    {/if}
  {/if}

  <InfiniteScrollSentinel
    hasMore={feedViewStore.hasMore}
    isLoading={feedViewStore.isLoadingMore}
    onLoadMore={() => feedViewStore.loadMore()}
  />

  {#if feedViewStore.savedItems.length > 0 && !feedViewStore.hasMore && !selecting}
    {#if savedSearchStore.active}
      {#if otherViewCount > 0}
        <p class="foot"><button type="button" onclick={searchOther}>{otherMatches}</button></p>
      {/if}
    {:else if !feedViewStore.isSavedChannel && !feedViewStore.savedFromFilter}
      <p class="foot">What you're done with is <a href={DONE_PATH}>on your Shelf</a>.</p>
    {/if}
  {/if}
</div>

<style>
  /* The empty Queue's paste box, under its message. */
  .queue-paste {
    max-width: 32rem;
    margin: -1.5rem auto 2rem;
    padding: 0 1rem;
  }

  .bookmark-list {
    display: flex;
    flex-direction: column;
  }

  /* The new desktop design: cards on the ground, each age named over its first,
     in the space above the row. */
  .bookmark-list.tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
    gap: 2.25rem 1rem;
    padding: 1.75rem 1rem 1.5rem;
  }

  @media (--shell-mobile) {
    .bookmark-list.tiles {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.625rem;
      padding-top: 0.25rem;
    }

    .slot:has(> .age):not(:first-child) {
      margin-top: 0.875rem;
    }

    .bookmark-list.tiles .age {
      position: static;
    }
  }

  .tiles > :global(:not(.slot)) {
    grid-column: 1 / -1;
  }

  .tiles .slot {
    position: relative;
    min-width: 0;
  }

  .tiles .age {
    position: absolute;
    bottom: 100%;
    margin: 0 0 0.375rem;
    padding: 0;
    white-space: nowrap;
  }

  .age {
    margin: 1.25rem 0 0.25rem;
    padding: 0 1rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
  }

  .age:first-child {
    margin-top: 0.25rem;
  }

  /* Room under the last row so the selection bar never sits on it. */
  .foot {
    margin: 0;
    padding: 1.5rem 1rem;
    text-align: center;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .foot :is(a, button) {
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    color: var(--color-primary);
    cursor: pointer;
    text-decoration: none;
  }

  .foot :is(a, button):hover {
    text-decoration: underline;
  }

  .bookmark-list.selecting {
    padding-bottom: 5rem;
  }

  .hidden-behind-reader {
    visibility: hidden;
    position: fixed;
    pointer-events: none;
  }
</style>
