<script lang="ts">
  // Full-text search as an overlay over whatever page is up — mounted by
  // AppShell while `searchStore.isOpen`. A centered panel on wide screens, the
  // whole screen on a phone, where the new design has the field at the foot, in the
  // bar's own place. A hit opens in this overlay's own reader stack, so
  // closing the reader lands back on the results, scrolled where they were.
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import LookAround from './LookAround.svelte';
  import ReaderPages from '$lib/components/feed/ReaderPages.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { roomsStore } from '$lib/stores/rooms.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import { useKeyboardInset } from '$lib/hooks/useKeyboardInset.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import { domainFromUrl } from '$lib/utils/highlightSource';
  import { leaveFor } from './leave';
  import { sharedByOthers } from '$lib/components/shelf/pile';
  import { collectionPath, sharedPath } from '$lib/utils/viewNav';
  import { PLACES, placeFor } from '$lib/utils/newDesign';
  import {
    canUseSearch,
    formatResultCount,
    lastTouched,
    resolveSearchHit,
    searchHitTitle,
    type SearchHitSources,
  } from '$lib/utils/search';
  import type { SearchHit, SearchKind } from '$lib/services/api';

  const KINDS: { value: SearchKind | null; label: string }[] = [
    { value: null, label: 'Everything' },
    // "Saved" here is what a hit is, like Highlighted and Read, not a place:
    // it matches every save, on the Shelf and archived ones too, not just the Queue.
    { value: 'saved', label: 'Saved' },
    { value: 'highlighted', label: 'Highlighted' },
    { value: 'read', label: 'Read' },
  ];

  let available = $derived(canUseSearch(auth.user));
  let onDevice = $derived(searchStore.onDevice);
  // What was read and not saved is only in the server's index.
  let kinds = $derived(onDevice ? KINDS.filter((k) => k.value !== 'read') : KINDS);
  let typed = $derived(Boolean(searchStore.query.trim()));

  // A phone in the new design: search takes the bar's place, and the page it's over
  // is one round button beside the field.
  let atFoot = $derived(newDesign.on && mobileStore.isMobile);
  let under = $derived(PLACES.find((p) => p.place === placeFor(page.url)));
  const keyboard = useKeyboardInset(() => atFoot);

  // On this device the answer changes as its saves, their text and the highlights come
  // in, and either way when the connection goes or comes back, open or not.
  $effect(() => {
    void [onDevice, savesStore.loading, itemLabelsStore.isLoading, savedSearchStore.textsVersion];
    const timer = setTimeout(() => searchStore.refresh(), 100);
    return () => clearTimeout(timer);
  });

  // The collections with these words in their name, which neither search looks through.
  let collections = $derived.by(() => {
    const words = searchStore.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!newDesign.on || words.length === 0 || searchStore.kind) return [];
    return [
      ...shelfStore.collections.map((c) => ({ name: c.name, href: collectionPath(c.id) })),
      ...sharedByOthers(roomsStore.rooms, shelfStore.collections).map((r) => ({
        name: r.name ?? '',
        href: sharedPath(r.subject),
      })),
    ].filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)));
  });

  let inputEl = $state<HTMLInputElement | null>(null);
  let listEl = $state<HTMLOListElement | null>(null);

  const reader = useReaderStack({ searchOverlay: true });
  let readerItem = $derived(reader.readerItem);

  onMount(() => {
    const returnFocus = document.activeElement as HTMLElement | null;
    searchStore.setSurfaceActive(true);
    void shelfStore.load();
    void roomsStore.load();
    // The page underneath keeps its shortcuts registered; they stand down while
    // this is up so j/k don't walk a list nobody can see.
    const release = keyboardStore.suspend();
    inputEl?.focus();
    return () => {
      release();
      searchStore.setSurfaceActive(false);
      returnFocus?.focus?.({ preventScroll: true });
    };
  });

  // `/` (or a search button) while already open bumps focusRequest; take focus
  // on each bump.
  let focused = -1;
  $effect(() => {
    const request = searchStore.focusRequest;
    // A result open over the field is on its way out (`open`): wait for it.
    if (readerItem || request === focused) return;
    focused = request;
    inputEl?.focus();
    inputEl?.select();
  });

  function hitSources(): SearchHitSources {
    return {
      saves: savesStore.articles,
      getArticle: (guid) => articlesStore.getByGuid(guid),
      documents: socialStore.documents,
      subscriptionIdFor: (feedUrl) =>
        subscriptionsStore.subscriptions.find((s) => s.feedUrl === feedUrl)?.id,
      saveForUrl: (url) => savesStore.find(url),
    };
  }

  function openHit(hit: SearchHit) {
    searchStore.remember();
    const item = resolveSearchHit(hit, hitSources());
    if (item) reader.openReader(item);
    else if (hit.url) window.open(hit.url, '_blank', 'noopener,noreferrer');
  }

  function handleInputKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchStore.submit();
      searchStore.remember();
    } else if (e.key === 'ArrowDown' && searchStore.results.length > 0) {
      e.preventDefault();
      listEl?.querySelector<HTMLElement>('.hit-open')?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (searchStore.query) searchStore.clear();
      else searchStore.close();
    }
  }

  // Esc from anywhere else in the panel closes it. The reader, while it's up,
  // owns Esc (its own capture-phase handler), so this stands aside.
  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || readerItem || e.defaultPrevented) return;
    e.preventDefault();
    searchStore.close();
  }

  // Arrow keys walk the results; ArrowUp from the first goes back to the input.
  function handleListKeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = [...(listEl?.querySelectorAll<HTMLElement>('.hit-open') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    if (index === -1) return;
    e.preventDefault();
    const next = index + (e.key === 'ArrowDown' ? 1 : -1);
    if (next < 0) inputEl?.focus();
    else buttons[Math.min(next, buttons.length - 1)]?.focus();
  }

  // A hit that matched only on its title gets the title back as its snippet;
  // showing it twice says nothing.
  function showSnippet(hit: SearchHit): boolean {
    const text = hit.snippet
      .map((s) => s.text)
      .join('')
      .trim();
    return text.length > 0 && text !== hit.title.trim();
  }

  function hitMeta(hit: SearchHit): string {
    const parts: string[] = [];
    const source = hit.feedTitle || domainFromUrl(hit.url);
    if (source) parts.push(source);
    const touched = lastTouched(hit);
    if (touched) parts.push(`${touched.verb} ${formatRelativeTime(touched.at)}`);
    return parts.join(' · ');
  }

  let showResults = $derived(typed && !searchStore.error);
  let noHits = $derived(
    showResults &&
      !searchStore.loading &&
      searchStore.answeredQuery === searchStore.query.trim() &&
      searchStore.results.length === 0
  );
</script>

<svelte:window onkeydown={handleWindowKeydown} />

{#snippet field()}
  <div class="search-field">
    <Icon name="search" size={18} />
    <input
      bind:this={inputEl}
      type="search"
      class="search-input"
      value={searchStore.query}
      oninput={(e) => searchStore.setQuery(e.currentTarget.value)}
      onkeydown={handleInputKeydown}
      placeholder={onDevice ? 'Search saves and highlights' : 'Search everything you’ve read'}
      aria-label={onDevice
        ? 'Search the saves and highlights on this device'
        : 'Search everything you’ve read, saved and highlighted'}
      autocomplete="off"
      spellcheck="false"
      enterkeyhint="search"
      data-testid="search-input"
    />
    {#if searchStore.query}
      <button
        class="clear-btn"
        onclick={() => {
          searchStore.clear();
          inputEl?.focus();
        }}
        aria-label="Clear search"
        title="Clear search"
      >
        <Icon name="x" size={14} />
      </button>
    {/if}
  </div>
{/snippet}

<!-- What isn't being searched, where that isn't plain from the field. -->
{#snippet reach()}
  {#if onDevice && available}
    <p class="status">You’re offline, so this searches the saves and highlights on this device.</p>
  {:else if auth.user?.searchEnabled && !available}
    <p class="status">
      <a class="text-link" href="/supporter">Supporter</a> also searches what you’ve read and didn’t save.
    </p>
  {/if}
{/snippet}

<!-- Kept rendered (not unmounted) under an open reader so the results keep
     their scroll position for the trip back. -->
<div
  class="search-overlay"
  class:behind={readerItem}
  class:at-foot={atFoot}
  style:bottom={keyboard.px ? `${keyboard.px}px` : undefined}
  data-testid="search-overlay"
>
  <button class="scrim" tabindex="-1" aria-label="Close search" onclick={() => searchStore.close()}
  ></button>

  <div
    class="panel"
    class:lies-on-ground={atFoot}
    role="dialog"
    aria-modal="true"
    aria-label="Search"
  >
    {#if atFoot}
      <h1>Search</h1>
    {:else}
      <div class="panel-head">
        {@render field()}
        <button class="close-btn" onclick={() => searchStore.close()}>
          <span class="close-label">Cancel</span>
          <kbd class="close-key" aria-label="Close search">Esc</kbd>
        </button>
      </div>
    {/if}

    {#if typed || searchStore.kind || !newDesign.on}
      <div class="kinds" role="radiogroup" aria-label="Search in">
        {#each kinds as k (k.label)}
          <button
            class="kind"
            class:active={searchStore.kind === k.value}
            role="radio"
            aria-checked={searchStore.kind === k.value}
            onclick={() => searchStore.setKind(k.value)}
          >
            {k.label}
          </button>
        {/each}
      </div>
    {/if}

    <div class="panel-body">
      {#if searchStore.error && typed}
        <p class="status">{searchStore.error}</p>
      {:else if !typed}
        {#if newDesign.on}
          <LookAround
            onsearch={(query) => {
              searchStore.setQuery(query);
              searchStore.submit();
            }}
          />
        {/if}
        {@render reach()}
        {#if !onDevice}
          <div class="hint">
            <p>Everything you’ve read, saved or highlighted, and your notes.</p>
            <ul>
              <li><code>"exact phrase"</code> for a phrase</li>
              <li><code>climat*</code> for words starting with “climat”</li>
              <li><code>-word</code> to leave a word out</li>
            </ul>
          </div>
        {/if}
      {/if}

      {#if collections.length > 0}
        <ul class="collections" aria-label="Collections">
          {#each collections as { name, href } (href)}
            <li>
              <a {href} onclick={(e) => leaveFor(e, href)}><Icon name="shelf" size={16} />{name}</a>
            </li>
          {/each}
        </ul>
      {/if}

      {#if showResults}
        <p class="status" aria-live="polite">
          {#if searchStore.loading && searchStore.answeredQuery !== searchStore.query.trim()}
            Searching…
          {:else if searchStore.answeredQuery}
            {formatResultCount(searchStore.total, searchStore.totalCapped)}
          {/if}
          {#if searchStore.building}
            <span class="building">· Still indexing your history. Results will fill in.</span>
          {/if}
        </p>

        {#if noHits && collections.length === 0}
          <p class="empty">
            Nothing matches “{searchStore.answeredQuery}”{searchStore.kind
              ? ` in ${KINDS.find((k) => k.value === searchStore.kind)?.label.toLowerCase()}`
              : ''}.
          </p>
          {@render reach()}
        {:else}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <ol class="hits" bind:this={listEl} onkeydown={handleListKeydown}>
            {#each searchStore.results as hit (hit.itemKey)}
              <li class="hit">
                <button class="hit-open" onclick={() => openHit(hit)}>
                  <span class="hit-title">{searchHitTitle(hit, hitSources())}</span>
                  {#if showSnippet(hit)}
                    <span class="hit-snippet"
                      >{#each hit.snippet as seg, i (i)}{#if seg.match}<mark>{seg.text}</mark
                          >{:else}{seg.text}{/if}{/each}</span
                    >
                  {/if}
                  <span class="hit-meta">
                    <span class="meta-text">{hitMeta(hit)}</span>
                    {#if hit.highlighted}
                      <span class="tag"><Icon name="highlighter" size={12} />Highlighted</span>
                    {:else if hit.saved}
                      <span class="tag"><Icon name="inbox" size={12} />Saved</span>
                    {/if}
                  </span>
                </button>
              </li>
            {/each}
          </ol>

          {#if searchStore.hasMore}
            <button
              class="more-btn"
              onclick={() => searchStore.loadMore()}
              disabled={searchStore.loadingMore}
            >
              {searchStore.loadingMore ? 'Loading…' : 'More results'}
            </button>
          {/if}
        {/if}
      {/if}
    </div>

    {#if atFoot}
      <div class="foot">
        <button
          class="back"
          aria-label={under ? `Back to ${under.label}` : 'Back'}
          onclick={() => searchStore.close()}
        >
          <Icon name={under?.icon ?? 'arrow-left'} size={22} />
        </button>
        {@render field()}
      </div>
    {/if}
  </div>
</div>

{#if readerItem}
  <ReaderPages {reader}>
    {#snippet children(item)}
      <SavedReader readerItem={item} onClose={() => reader.closeItem(item)} />
    {/snippet}
  </ReaderPages>
{/if}

<style>
  /* Above the page, its rail and its bottom bar; below the reader (100) a hit
     opens into, and the sheets (1100) that reader can raise. */
  .search-overlay {
    position: fixed;
    inset: 0;
    z-index: 90;
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding: 10vh 1rem 1rem;
  }

  .search-overlay.behind {
    visibility: hidden;
  }

  .scrim {
    position: absolute;
    inset: 0;
    border: none;
    padding: 0;
    background: rgba(0, 0, 0, 0.5);
    cursor: default;
  }

  /* It floats over the page, so it takes the Dialog shadow — the one place
     search isn't flat. */
  .panel {
    position: relative;
    display: flex;
    flex-direction: column;
    width: min(720px, 100%);
    max-height: 80vh;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
    overflow: hidden;
    animation: panelIn 0.15s ease;
  }

  .panel-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 0.75rem 0;
  }

  .panel-head .search-field {
    flex: 1;
    min-width: 0;
  }

  .close-btn {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    min-height: 2.25rem;
    padding: 0 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .close-btn:hover {
    color: var(--color-text);
  }

  .close-label {
    display: none;
  }

  .close-key {
    padding: 0.125rem 0.375rem;
    border: 1px solid var(--color-border);
    border-radius: 4px;
    font-family: inherit;
    font-size: var(--text-xs);
  }

  .panel-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 0.75rem 0.75rem;
  }

  @keyframes panelIn {
    from {
      opacity: 0;
      transform: translateY(-4px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  /* Phones and narrow tablets: the whole screen, no scrim, with a Cancel the
     thumb can find. Same breakpoint as the bottom bar that opens it. */
  @media (--shell-mobile) {
    .search-overlay {
      padding: 0;
    }

    .scrim {
      display: none;
    }

    .panel {
      width: 100%;
      height: 100%;
      max-height: none;
      border: none;
      border-radius: 0;
      box-shadow: none;
      animation: none;
    }

    .panel-head {
      padding-top: calc(0.5rem + env(safe-area-inset-top, 0px));
    }

    .close-label {
      display: inline;
      color: var(--color-primary);
      font-size: var(--text-md);
    }

    .close-key {
      display: none;
    }

    .panel-body {
      padding-bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .panel {
      animation: none;
    }
  }

  /* The one control that matters: a quiet, full-width field. */
  .search-field {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    background: var(--color-bg);
    color: var(--color-text-secondary);
    transition: border-color 0.15s ease;
  }

  .search-field:focus-within {
    border-color: var(--color-primary);
  }

  .search-input {
    flex: 1;
    min-width: 0;
    padding: 0.75rem 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
  }

  .search-input::placeholder {
    text-overflow: ellipsis;
  }

  .search-input::-webkit-search-cancel-button {
    display: none;
  }

  /* iOS Safari zooms the viewport when a focused input is smaller than 16px. */
  @media (hover: none) and (pointer: coarse) {
    .search-input {
      font-size: 1rem;
    }
  }

  .clear-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .clear-btn:hover {
    color: var(--color-text);
    background: var(--color-bg-secondary, #f0f0f0);
  }

  .kinds {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    padding: 0.75rem 0.75rem 0.25rem;
  }

  .kind {
    padding: 0.3125rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
    transition:
      color 0.15s ease,
      border-color 0.15s ease,
      background-color 0.15s ease;
  }

  .kind:hover {
    color: var(--color-text);
  }

  .kind.active {
    color: var(--color-primary);
    border-color: var(--color-primary);
    background: var(--color-sidebar-active, rgba(0, 102, 204, 0.08));
  }

  .status,
  .empty {
    margin: 0.75rem 0.25rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .building {
    margin-left: 0.125rem;
  }

  .hint {
    margin: 1.5rem 0.25rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    line-height: var(--leading-relaxed, 1.6);
  }

  .hint p {
    margin: 0 0 0.5rem;
  }

  .hint ul {
    margin: 0;
    padding-left: 1.125rem;
  }

  .hint code {
    font-size: 0.95em;
    color: var(--color-text);
  }

  .text-link {
    padding: 0;
    border: none;
    background: none;
    color: var(--color-primary);
    font: inherit;
    text-decoration: none;
    cursor: pointer;
  }

  .text-link:hover {
    text-decoration: underline;
  }

  .collections {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    margin: 0.75rem 0;
    padding: 0;
    list-style: none;
  }

  .collections a {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4375rem 0.875rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-md);
    text-decoration: none;
  }

  .hits {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  /* The text is the product: the title, then the passage that matched, then a
     quiet line of where it came from. */
  .hit-open {
    display: flex;
    flex-direction: column;
    gap: 0.3125rem;
    width: 100%;
    padding: 0.875rem 1rem;
    border: none;
    border-radius: 12px;
    background: none;
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .hit-open:hover,
  .hit-open:focus-visible {
    background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.025));
  }

  .hit-open:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .hit-title {
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug, 1.3);
  }

  .hit-open:hover .hit-title {
    color: var(--color-primary);
  }

  .hit-snippet {
    font-size: var(--text-sm);
    line-height: var(--leading-relaxed, 1.6);
    color: var(--color-text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  /* Same yellow as a highlight in the reader, lighter: a match, not a mark the
     reader made. */
  .hit-snippet mark {
    background-color: color-mix(in srgb, #f5c518 22%, transparent);
    color: var(--color-text);
    border-radius: 1px;
  }

  .hit-meta {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .meta-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tag {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    flex-shrink: 0;
  }

  .more-btn {
    display: block;
    margin: 1rem auto 0;
    padding: 0.5rem 1rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .more-btn:hover:not(:disabled) {
    color: var(--color-primary);
    border-color: var(--color-primary);
  }

  /* A phone in the new design: the page's name at the top as on any other, and the
     field at the foot where the bar was (MobileBottomBar, whose sizes these are). */
  .at-foot .panel {
    background: var(--ground);
  }

  .at-foot h1 {
    margin: 0;
    padding: calc(0.75rem + env(safe-area-inset-top, 0px)) 1rem 0;
    font-size: var(--phone-title);
    font-weight: var(--weight-bold);
    line-height: 2.875rem;
    letter-spacing: var(--tracking-tight);
  }

  .at-foot .kinds {
    padding: 0.5rem 1rem 0.25rem;
  }

  .at-foot .kind:not(.active) {
    background: var(--color-bg);
  }

  .at-foot .panel-body {
    padding: 0 1rem 1rem;
  }

  .at-foot .hits {
    gap: 0.625rem;
  }

  .at-foot .hit-open {
    background: var(--color-bg);
  }

  .foot {
    display: flex;
    flex: none;
    justify-content: center;
    gap: 0.625rem;
    padding: 0.5rem 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
  }

  .foot .back,
  .foot .search-field {
    height: 3.625rem;
    border: none;
    background: var(--ground-card);
    box-shadow:
      0 8px 28px rgba(15, 31, 46, 0.18),
      0 0 0 1px color-mix(in srgb, var(--ground-dim) 25%, transparent);
  }

  .foot .back {
    display: grid;
    flex: none;
    place-items: center;
    width: 3.625rem;
    padding: 0;
    border-radius: 50%;
    color: var(--color-primary);
    cursor: pointer;
  }

  .foot .back:focus-visible,
  .foot .search-field:focus-within {
    outline: 2px solid var(--color-primary);
  }

  .foot .search-field {
    flex: 0 1 22rem;
    min-width: 0;
    padding: 0 0.75rem 0 1.125rem;
    border-radius: 999px;
    animation: grow 0.22s cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  .foot .clear-btn {
    flex: none;
    width: 2.75rem;
    height: 2.75rem;
    margin-right: -0.5rem;
    border-radius: 50%;
  }

  /* Out of the round button at the right. */
  @keyframes grow {
    from {
      clip-path: inset(0 0 0 calc(100% - 3.625rem) round 999px);
    }
    to {
      clip-path: inset(0 0 0 0 round 999px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .foot .search-field {
      animation: none;
    }
  }

  @media (prefers-color-scheme: dark) {
    .panel {
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
    }

    .hit-open:hover,
    .hit-open:focus-visible {
      background-color: var(--color-bg-hover, rgba(255, 255, 255, 0.03));
    }

    .clear-btn:hover {
      background: rgba(255, 255, 255, 0.08);
    }

    .kind.active {
      background: var(--color-sidebar-active, rgba(77, 166, 255, 0.15));
    }
  }
</style>
