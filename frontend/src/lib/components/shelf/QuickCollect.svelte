<script lang="ts">
  // The open article's collections, quickly: a field to find or make one, and the
  // ones used last first. Hangs from where the reader says what it's in, or opens
  // with `l`. The rest of a save's choices are in SaveToLibraryPanel.
  //
  // A click ticks and stays; Enter ticks and closes. A piece that isn't saved is
  // saved by the first tick, not by looking.
  import { onMount, tick, untrack } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { SavedItem, ShelfCollection } from '$lib/types';
  import { outsideDismiss } from '$lib/utils/outsideDismiss';
  import { lastUsed, pinnedFirst } from '$lib/utils/shelf';
  import SaveSeen from './SaveSeen.svelte';
  import { fileWhenLanded, takeWaiting } from './SaveToLibraryPanel.svelte';

  interface Props {
    /** The save, once there is one. */
    save: SavedItem | undefined;
    /** Saves the piece. Absent when it's saved already. */
    onSave?: () => void;
    /** The save's url or guid, to file it by as soon as it lands. */
    landingKey: string;
    anchorEl: HTMLElement;
    onClose: () => void;
  }

  let { save, onSave, landingKey, anchorEl, onClose }: Props = $props();

  // With fewer collections than this, all of them are in sight anyway.
  const LAST_USED_AT = 7;
  const LAST_USED = 3;
  const GAP = 6;

  const uid = $props.id();
  let panelEl = $state<HTMLDivElement | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let query = $state('');
  let active = $state(0);
  let busy = $state(false);

  // Ticked before the save landed.
  let picks = $state<string[]>(
    untrack(() => {
      if (save) return [];
      const held = takeWaiting(landingKey);
      if (held) fileWhenLanded(landingKey, held);
      return held?.collections ?? [];
    })
  );
  let memberOf = $derived(save ? shelfStore.collectionIdsFor(save) : picks);

  // As it was on opening, so a tick doesn't move the rows.
  let recentIds = $state<string[]>([]);
  $effect(() => {
    if (!shelfStore.ready || recentIds.length > 0) return;
    if (shelfStore.collections.length < LAST_USED_AT) return;
    recentIds = untrack(() => lastUsed(shelfStore.collections, LAST_USED).map((c) => c.id));
  });

  let q = $derived(query.trim().toLowerCase());
  let recent = $derived(
    q
      ? []
      : recentIds.flatMap((id) => {
          const c = shelfStore.collections.find((c) => c.id === id);
          return c ? [c] : [];
        })
  );
  let others = $derived.by(() => {
    if (!q) return pinnedFirst(shelfStore.collections.filter((c) => !recentIds.includes(c.id)));
    const starts = (c: ShelfCollection) => (c.name.toLowerCase().startsWith(q) ? 0 : 1);
    return shelfStore.collections
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => starts(a) - starts(b));
  });
  let rows = $derived([...recent, ...others]);
  let canMake = $derived(
    q !== '' &&
      !shelfStore.loading &&
      !shelfStore.collections.some((c) => c.name.trim().toLowerCase() === q)
  );
  let count = $derived(rows.length + (canMake ? 1 : 0));
  let at = $derived(Math.min(active, count - 1));

  const isFull = (c: ShelfCollection) => !memberOf.includes(c.id) && shelfStore.roomIn(c.id) === 0;

  let asked = false;

  /** In or out of a collection: `on` if there was a save when asked, or by `key` once it lands. */
  async function toggle(id: string, on: SavedItem | undefined, key: string) {
    if (on) {
      if (shelfStore.collectionIdsFor(on).includes(id)) await shelfStore.removeItem(id, on.rkey);
      else await shelfStore.addItems(id, [on]);
      return;
    }
    const held = takeWaiting(key);
    picks = picks.includes(id) ? picks.filter((p) => p !== id) : [...picks, id];
    if (held?.done || picks.length > 0) {
      fileWhenLanded(key, { done: held?.done ?? false, collections: $state.snapshot(picks) });
    }
  }

  async function choose(index: number): Promise<void> {
    if (busy || !shelfStore.canWrite) return;
    const row = rows[index];
    if (row ? isFull(row) : !canMake) return;
    busy = true;
    // Read, and saved, before anything is waited for: the reader may have closed this
    // or moved on by the time a new collection is made.
    const on = save;
    const key = landingKey;
    if (!on && !asked) onSave?.();
    asked = true;
    try {
      if (row) return await toggle(row.id, on, key);
      const id = await shelfStore.create(query);
      if (!id) return;
      query = '';
      active = 0;
      if (recentIds.length > 0) recentIds = [id, ...recentIds].slice(0, LAST_USED);
      await toggle(id, on, key);
    } finally {
      busy = false;
    }
  }

  function close(refocus = false) {
    // Taken first: closing clears it in the host.
    const from = anchorEl;
    onClose();
    if (refocus) from.focus({ preventScroll: true });
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count > 0) {
      e.preventDefault();
      active = (at + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
      void tick().then(() =>
        document.getElementById(`${uid}-${at}`)?.scrollIntoView({ block: 'nearest' })
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (busy || !shelfStore.canWrite || count === 0) return;
      if (at < rows.length && isFull(rows[at])) return;
      void choose(at);
      close(true);
    }
  }

  const dismiss = outsideDismiss(
    () => [panelEl, anchorEl],
    () => close()
  );

  function place() {
    if (!panelEl) return;
    const from = anchorEl.getBoundingClientRect();
    const left = Math.min(from.left, window.innerWidth - panelEl.offsetWidth - 8);
    const top = Math.min(from.bottom + GAP, window.innerHeight - panelEl.offsetHeight - 8);
    panelEl.style.left = `${Math.max(8, left)}px`;
    panelEl.style.top = `${Math.max(8, top)}px`;
  }

  // The reader's row may be sliding back in under it.
  const ROW_MOVES_MS = 300;
  function follow(since: number) {
    if (!panelEl) return;
    place();
    if (performance.now() - since < ROW_MOVES_MS) requestAnimationFrame(() => follow(since));
  }

  onMount(() => {
    void shelfStore.load();
    follow(performance.now());
    inputEl?.focus({ preventScroll: true });
    const stop = dismiss.listen();
    window.addEventListener('resize', place);
    return () => {
      stop();
      window.removeEventListener('resize', place);
    };
  });
</script>

{#snippet option(c: ShelfCollection, i: number)}
  {@const held = memberOf.includes(c.id)}
  {@const full = isFull(c)}
  <!-- The field keeps the focus: the arrows move through these from there. -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="option"
    class:active={i === at}
    class:off={full || !shelfStore.canWrite}
    id="{uid}-{i}"
    role="option"
    tabindex="-1"
    aria-selected={held}
    aria-disabled={full || !shelfStore.canWrite}
    onclick={() => {
      active = i;
      void choose(i);
    }}
  >
    <span class="box" class:held
      >{#if held}<Icon name="check" size={12} />{/if}</span
    >
    <span class="name">{c.name}</span>
    {#if c.link}<span class="hint">Public</span>{/if}
    {#if full}<span class="hint">Full</span>{/if}
    <span class="hint">{c.items.length.toLocaleString()}</span>
  </div>
{/snippet}

<div
  class="quick-collect"
  role="dialog"
  aria-label="Collections"
  tabindex="-1"
  bind:this={panelEl}
  onfocusout={dismiss.onFocusOut}
>
  <div class="find">
    <Icon name="search" size={16} />
    <input
      type="text"
      role="combobox"
      placeholder="Find or make a collection"
      aria-label="Find or make a collection"
      aria-expanded="true"
      aria-controls="{uid}-list"
      aria-autocomplete="list"
      aria-activedescendant={count > 0 ? `${uid}-${at}` : undefined}
      autocomplete="off"
      maxlength="100"
      bind:value={query}
      bind:this={inputEl}
      oninput={() => (active = 0)}
      onkeydown={onKeydown}
    />
  </div>

  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    class="list"
    id="{uid}-list"
    role="listbox"
    aria-label="Collections"
    aria-multiselectable="true"
    onpointerdown={(e) => e.preventDefault()}
    onmousedown={(e) => e.preventDefault()}
  >
    {#if recent.length > 0}<div class="group" role="presentation">Used last</div>{/if}
    {#each recent as c, i (c.id)}{@render option(c, i)}{/each}
    {#if recent.length > 0 && others.length > 0}
      <div class="group" role="presentation">All</div>
    {/if}
    {#each others as c, i (c.id)}{@render option(c, recent.length + i)}{/each}
    {#if canMake}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class="option"
        class:active={at === rows.length}
        class:off={!shelfStore.canWrite}
        id="{uid}-{rows.length}"
        role="option"
        tabindex="-1"
        aria-selected="false"
        aria-disabled={!shelfStore.canWrite}
        onclick={() => void choose(rows.length)}
      >
        <Icon name="folder-plus" size={16} />
        <span class="name">Make <b>{query.trim()}</b></span>
      </div>
    {/if}
  </div>

  {#if count === 0 && !shelfStore.loading}
    <p class="note">No collections yet. Name one to start.</p>
  {/if}
  {#if !shelfStore.canWrite}
    <p class="note">Collections need an account and a connection.</p>
  {:else if save}
    <SaveSeen {save} />
  {/if}
</div>

<style>
  .quick-collect {
    position: fixed;
    z-index: 200;
    display: flex;
    flex-direction: column;
    width: 300px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    padding: 0.375rem;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    background: var(--color-bg);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
    color: var(--color-text);
    font-size: var(--text-md);
  }

  .find {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.125rem 0.5rem 0.375rem;
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-secondary);
  }

  .find input {
    flex: 1;
    min-width: 0;
    height: 2rem;
    padding: 0;
    border: 0;
    outline: 0;
    background: none;
    color: var(--color-text);
    font: inherit;
  }

  .list {
    flex: 0 1 auto;
    min-height: 0;
    max-height: min(50vh, 340px);
    overflow-y: auto;
    padding-top: 0.25rem;
  }

  .group {
    padding: 0.5rem 0.5rem 0.25rem;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
  }

  .option {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.4375rem 0.5rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .option.active,
  .option:hover {
    background: var(--color-bg-secondary);
  }

  .option.off {
    cursor: default;
    opacity: 0.6;
  }

  .box {
    display: grid;
    flex-shrink: 0;
    place-items: center;
    width: 16px;
    height: 16px;
    border: 1.5px solid var(--color-text-secondary);
    border-radius: 4px;
  }

  .box.held {
    border-color: var(--color-primary);
    background: var(--color-primary);
    color: #fff;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hint {
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .note {
    margin: 0;
    padding: 0.5rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  /* iOS Safari zooms the viewport when a focused input is smaller than 16px. */
  @media (hover: none) and (pointer: coarse) {
    .find input {
      font-size: 1rem;
    }

    .option {
      min-height: 44px;
    }
  }
</style>
