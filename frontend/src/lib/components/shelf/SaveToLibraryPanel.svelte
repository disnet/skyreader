<script lang="ts" module>
  import { untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore as shelf } from '$lib/stores/shelf.svelte';
  import type { SavedItem as Save } from '$lib/types';

  /** What was ticked while the save was still landing. */
  export interface LandingPicks {
    /** Unticked: out of the Queue as soon as it's there. */
    done: boolean;
    collections: string[];
  }

  // How long picks wait for a save that never lands (refused, queued offline).
  const LANDING_LIMIT_MS = 60_000;

  /** File a save as the picks say: into its collections, and out of the Queue. */
  export async function applyPicks(save: Save, picks: LandingPicks): Promise<void> {
    for (const id of picks.collections) await shelf.addItems(id, [save]);
    if (picks.done) await shelf.setDone(save, true);
  }

  // Picks handed over by a panel that closed before its save landed, by key:
  // a panel reopened on the same key takes them back (and shows them), so
  // nothing waits for a save out of sight.
  const waiting = new SvelteMap<string, { picks: LandingPicks; stop: () => void }>();

  /** The picks waiting on this key, if any: a save of it is on its way. */
  export function waitingPicks(key: string): LandingPicks | undefined {
    return waiting.get(key)?.picks;
  }

  /** Take back the picks still waiting on this key, if any. */
  export function takeWaiting(key: string): LandingPicks | undefined {
    const held = waiting.get(key);
    held?.stop();
    return held?.picks;
  }

  // The panel closed before the save landed: carry its picks over to the row
  // when it arrives, so a tick made while saving is never lost.
  export function fileWhenLanded(key: string, more: LandingPicks) {
    const prior = takeWaiting(key);
    const picks: LandingPicks = prior
      ? {
          done: prior.done || more.done,
          collections: [...new Set([...prior.collections, ...more.collections])],
        }
      : more;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopRoot = $effect.root(() => {
      $effect(() => {
        const save = savesStore.find(key);
        if (!save || done) return;
        untrack(() => {
          stop();
          void applyPicks(save, picks);
        });
      });
    });
    function stop() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (waiting.get(key)?.stop === stop) waiting.delete(key);
      // Not from inside its own effect run.
      queueMicrotask(() => stopRoot());
    }
    if (done) return;
    timer = setTimeout(() => stop(), LANDING_LIMIT_MS);
    waiting.set(key, { picks, stop });
  }
</script>

<script lang="ts">
  // The reader's one save control, opened from its Save button: the article is
  // saved, which puts it on the Shelf, and this is where else it is: in the Queue,
  // still to read, and in which collections. None changes another.
  //
  // Non-modal: the page stays live behind it, and a click or scroll outside, or
  // Escape, puts it away. Each box applies at once, like the Library's picker.
  // It hangs from the button. (On a phone the reader files from its ground.)
  import { onMount, tick } from 'svelte';
  import { outsideDismiss } from '$lib/utils/outsideDismiss';
  import Icon from '$lib/components/Icon.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { roomsStore, type JoinedRoom } from '$lib/stores/rooms.svelte';
  import { addToShared } from '$lib/services/readAlong';
  import { urlKey } from '$lib/utils/urlKey';
  import type { SavedItem, ShelfCollection } from '$lib/types';
  import { sharedByOthers } from './pile';
  import SaveSeen from './SaveSeen.svelte';
  import { pinnedFirst } from '$lib/utils/shelf';

  interface Props {
    /** The save, or undefined for the moment between Save and its row landing. */
    save: SavedItem | undefined;
    anchorEl: HTMLElement | null | undefined;
    /** Take it out of the Library. Absent where the host has no unsave. */
    onUnsave?: () => void;
    onClose: () => void;
    /** Inside another popover (the link menu), which places it and puts it
     *  away: no positioning, frame or outside-click handling of its own. */
    inline?: boolean;
    /** Back to the popover's previous view; shown as an arrow in the head. */
    onBack?: () => void;
    /** What the back arrow says to a screen reader. */
    backLabel?: string;
    /** The landing save's url or guid, so boxes ticked before it lands are
     *  applied when it does, even if the panel has closed by then. */
    landingKey?: string;
  }

  let {
    save,
    anchorEl,
    onUnsave,
    onClose,
    inline = false,
    onBack,
    backLabel = 'Back',
    landingKey,
  }: Props = $props();

  // Past this many collections, a filter box earns its row.
  const FILTER_AT = 8;
  // Less room than this under the button and more above: open upward.
  const FLIP_BELOW = 320;
  // However cramped, tall enough for the status line and a row.
  const MIN_HEIGHT = 96;

  let panelEl = $state<HTMLDivElement | null>(null);
  let filter = $state('');
  let newName = $state('');
  // Changes in flight; the boxes wait for them.
  let working = $state(0);
  let busy = $derived(working > 0);
  const uid = $props.id();
  // Opened upward from its button (decided on first placement).
  let flipped: boolean | undefined;

  // Ticked before the save landed: shown as ticked, applied when it lands.
  // Only where the host can name the landing save (landingKey).
  let picks = $state<LandingPicks>(
    untrack(() => (landingKey && !save ? takeWaiting(landingKey) : undefined)) ?? {
      done: false,
      collections: [],
    }
  );
  let canPick = $derived(Boolean(save) || Boolean(landingKey));
  let picked = $derived(picks.done || picks.collections.length > 0);

  let inQueue = $derived(save ? !shelfStore.isDone(save) : !picks.done);

  // Watch for updates (stores/savedWatches.svelte.ts): an account's saves with
  // a page to watch. An upload has no URL anyone could post or cite.
  let canWatch = $derived(Boolean(auth.user && save?.url));
  let watching = $derived(save ? savedWatchesStore.isWatched(save.rkey) : false);
  $effect(() => {
    if (canWatch) void savedWatchesStore.load();
  });
  function toggleWatch(input: HTMLInputElement) {
    if (!save) return;
    void savedWatchesStore.setWatching([save.rkey], input.checked);
  }
  let memberOf = $derived(save ? shelfStore.collectionIdsFor(save) : picks.collections);
  // Pinned first, as on the Shelf's row.
  let collections = $derived.by(() => {
    const q = filter.trim().toLowerCase();
    const matching = q
      ? shelfStore.collections.filter((c) => c.name.toLowerCase().includes(q))
      : shelfStore.collections;
    return pinnedFirst(matching);
  });
  // Others' that this reader may add to. It's public, and there's no taking it out here.
  let pageKey = $derived(save?.url && save.source !== 'upload' ? urlKey(save.url) : null);
  let open = $derived.by(() => {
    if (!pageKey) return [];
    const q = filter.trim().toLowerCase();
    return sharedByOthers(roomsStore.rooms, shelfStore.collections).filter(
      (r) => r.info.canAdd && (r.name ?? '').toLowerCase().includes(q)
    );
  });
  const inShared = (r: JoinedRoom) => r.items.some((i) => i.urlNormalized === pageKey);

  async function share(r: JoinedRoom, input: HTMLInputElement) {
    if (busy || !save) return;
    working++;
    try {
      const item = await addToShared(r.subject, save);
      if (item) roomsStore.noteAdded(r.subject, item);
    } finally {
      working--;
      input.checked = roomsStore.rooms.some((now) => now.subject === r.subject && inShared(now));
    }
  }
  let canFile = $derived(canPick && shelfStore.canWrite && !busy);

  // The save landed: file it as ticked.
  $effect(() => {
    if (!save || !picked) return;
    const landed = save;
    const chosen = $state.snapshot(picks);
    picks = { done: false, collections: [] };
    untrack(() => working++);
    void applyPicks(landed, chosen).finally(() => working--);
  });

  // Closed before it landed: the picks go on waiting for it. The props are
  // copied as they change, since a host may clear them as the panel closes.
  let lastKey: string | undefined;
  let lastLanded = false;
  let destroyed = false;
  $effect(() => {
    lastKey = landingKey;
    lastLanded = Boolean(save);
  });
  $effect(() => () => {
    destroyed = true;
    const chosen = $state.snapshot(picks);
    const waiting = chosen.done || chosen.collections.length > 0;
    const key = lastKey;
    // Out of the teardown: an effect can't be started inside one.
    if (waiting && !lastLanded && key) queueMicrotask(() => fileWhenLanded(key, chosen));
  });

  function holds(collection: ShelfCollection): boolean {
    return memberOf.includes(collection.id);
  }

  async function toggleQueue(input: HTMLInputElement) {
    if (busy) return;
    if (!save) {
      picks = { ...picks, done: !picks.done };
      return;
    }
    working++;
    try {
      await shelfStore.setDone(save, inQueue);
    } finally {
      working--;
      input.checked = inQueue;
    }
  }

  async function toggle(collection: ShelfCollection, input: HTMLInputElement) {
    if (busy) return;
    if (!save) {
      const ids = picks.collections;
      picks = {
        ...picks,
        collections: ids.includes(collection.id)
          ? ids.filter((id) => id !== collection.id)
          : [...ids, collection.id],
      };
      return;
    }
    working++;
    try {
      if (holds(collection)) await shelfStore.removeItem(collection.id, save.rkey);
      else await shelfStore.addItems(collection.id, [save]);
    } finally {
      working--;
      // A refused change leaves the store as it was, so nothing re-renders the
      // box the browser already flipped: put it back to what's true.
      input.checked = holds(collection);
    }
  }

  async function createAndAdd(e: SubmitEvent) {
    e.preventDefault();
    // Not while collections load: the fresh list would replace the new one.
    if (!canPick || busy || shelfStore.loading || !newName.trim()) return;
    working++;
    try {
      const id = await shelfStore.create(newName);
      if (!id) return;
      // Closed while the collection was made: it goes with the other picks
      // (filed at once if the save has landed). A closed host's props are gone.
      if (destroyed && lastKey) {
        fileWhenLanded(lastKey, { done: false, collections: [id] });
        return;
      }
      newName = '';
      filter = '';
      // Read now: the save may have landed while the collection was made.
      if (save) await shelfStore.addItems(id, [save]);
      else picks = { ...picks, collections: [...picks.collections, id] };
    } finally {
      working--;
    }
  }

  function close(refocus = false) {
    onClose();
    if (refocus) anchorEl?.focus();
  }

  const dismiss = outsideDismiss(
    () => [panelEl, anchorEl],
    () => close()
  );

  function position() {
    place();
    revealFocused();
  }

  // A panel too short for even its fixed rows (a landscape phone with the
  // keyboard up) still scrolls as a whole, and iOS Safari won't bring a focused
  // field into view inside it: do that here, so the field being typed in stays
  // in sight.
  function revealFocused() {
    const field = document.activeElement;
    if (!panelEl || !(field instanceof HTMLInputElement) || field.type === 'checkbox') return;
    if (!panelEl.contains(field)) return;
    const box = panelEl.getBoundingClientRect();
    const at = field.getBoundingClientRect();
    if (at.bottom > box.bottom) panelEl.scrollTop += at.bottom - box.bottom;
    else if (at.top < box.top) panelEl.scrollTop -= box.top - at.top;
  }

  function place() {
    if (!anchorEl || !panelEl) return;
    const rect = anchorEl.getBoundingClientRect();
    // Its button scrolled out of view (a feed card's): nothing left to hang from.
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      close();
      return;
    }
    const gap = 8;
    // Never taller than the room it has, nor than what's visible. With a
    // phone's keyboard up, the visual viewport is the strip above the keys. A
    // short panel shrinks its collection list (see the stylesheet), keeping the
    // Shelf box and the text fields in sight.
    //
    // Room is measured down from the panel's seat, and the visible strip's
    // height caps it, rather than measuring from the strip's top: iOS Safari
    // carries fixed elements (the reader's bottom bar) up with the keyboard
    // while visualViewport.offsetTop reports a pan, so `seat - offsetTop` came
    // out a few pixels and the panel shrank to a row. Its bottom is still
    // trusted: a seat below it (a bar or button left behind the keyboard, as on
    // Android) moves up onto the keyboard.
    const viewport = window.visualViewport;
    const visibleHeight = viewport ? viewport.height : window.innerHeight;
    const visibleBottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
    const fit = (room: number) =>
      `${Math.max(MIN_HEIGHT, Math.min(room, visibleHeight - 2 * gap))}px`;
    const width = panelEl.offsetWidth;
    // Hung toward the middle of the screen, kept on it: right edge under the
    // button's for a button on the right (the reader's bar), left edge under
    // it for one on the left (a feed card's action bar).
    const onRight = rect.left + rect.width / 2 > window.innerWidth / 2;
    const left = Math.min(
      Math.max(gap, onRight ? rect.right - width : rect.left),
      window.innerWidth - width - gap
    );
    panelEl.style.left = `${Math.max(gap, left)}px`;
    const below = Math.min(window.innerHeight, visibleBottom) - rect.bottom - 2 * gap;
    const above = rect.top - 2 * gap;
    // A button low on the screen (a feed card's action bar) opens it upward,
    // growing up from the button as collections load, when below is cramped.
    // Decided once, so following a scroll doesn't flip it from side to side.
    flipped ??= below < FLIP_BELOW && above > below;
    if (flipped) {
      // On the keyboard, if it has risen over the button.
      const seat = Math.min(rect.top - gap, visibleBottom);
      panelEl.style.top = '';
      panelEl.style.bottom = `${window.innerHeight - seat}px`;
      panelEl.style.maxHeight = fit(seat - gap);
      return;
    }
    panelEl.style.bottom = '';
    panelEl.style.top = `${rect.bottom + gap}px`;
    panelEl.style.maxHeight = fit(below);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  }

  onMount(() => {
    void shelfStore.load();
    void roomsStore.load();
    // Into the panel, so the keyboard starts where the choices are.
    void tick().then(() => panelEl?.focus({ preventScroll: true }));
    if (inline) return;
    position();
    const stopDismiss = dismiss.listen();
    document.addEventListener('keydown', onKeydown, true);
    window.addEventListener('resize', position);
    // The keyboard rising resizes the visual viewport, not the window, on iOS,
    window.visualViewport?.addEventListener('resize', position);
    // iOS also pans it to bring a focused field into view.
    window.visualViewport?.addEventListener('scroll', position);
    // A non-gesture scroll (keys, the page reflowing) moves an in-page anchor
    // like a feed card's button: follow it.
    document.addEventListener('scroll', position, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', position, true);
      stopDismiss();
      document.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  });
</script>

<div
  class="save-panel"
  class:inline
  role="dialog"
  aria-label="Save options"
  tabindex="-1"
  bind:this={panelEl}
  onfocusout={inline ? undefined : dismiss.onFocusOut}
>
  <div class="head">
    {#if onBack}
      <button class="back" aria-label={backLabel} title="Back" onclick={onBack}>
        <Icon name="chevron-left" size={16} />
      </button>
    {/if}
    <span class="status">
      {#if save}
        <Icon name="check" size={16} />
        Saved
      {:else}
        Saving…
      {/if}
    </span>
    {#if onUnsave && save}
      <button class="unsave" onclick={onUnsave}>Remove</button>
    {/if}
  </div>

  <label class="row watch-row">
    <input
      type="checkbox"
      checked={inQueue}
      disabled={!canPick || busy}
      onchange={(e) => toggleQueue(e.currentTarget)}
      aria-labelledby="{uid}-queue"
      aria-describedby="{uid}-queue-hint"
    />
    <Icon name="inbox" size={16} />
    <span class="watch-text">
      <span class="name" id="{uid}-queue">In your Queue</span>
      <span class="watch-hint" id="{uid}-queue-hint">It's on your Shelf either way</span>
    </span>
  </label>

  {#if canWatch && save}
    <label class="row watch-row">
      <input
        type="checkbox"
        checked={watching}
        disabled={!savedWatchesStore.loaded}
        onchange={(e) => toggleWatch(e.currentTarget)}
        aria-labelledby="watch-name-{save.rkey}"
        aria-describedby="watch-hint-{save.rkey}"
      />
      <Icon name="bell" size={16} />
      <span class="watch-text">
        <span class="name" id="watch-name-{save.rkey}">Watch for updates</span>
        <span class="watch-hint" id="watch-hint-{save.rkey}"
          >New mentions and citations, on your Home{newDesign.on ? '' : ' and Shelf'}</span
        >
      </span>
      {#if savedWatchesStore.limit > 0 && savedWatchesStore.limit <= 10}
        <span class="hint">{savedWatchesStore.count} of {savedWatchesStore.limit}</span>
      {/if}
    </label>
  {/if}

  {#if auth.user}
    <div class="section">
      <div class="section-label">Collections</div>
      {#if shelfStore.collections.length > FILTER_AT}
        <input
          class="text-input filter"
          type="search"
          placeholder="Find a collection"
          aria-label="Find a collection"
          bind:value={filter}
        />
      {/if}
      {#if collections.length > 0 || open.length > 0}
        <ul class="list">
          {#each collections as collection (collection.id)}
            {@const held = holds(collection)}
            {@const full = !held && shelfStore.roomIn(collection.id) === 0}
            <li>
              <label class="row" class:full>
                <input
                  type="checkbox"
                  checked={held}
                  disabled={!canFile || full}
                  onchange={(e) => toggle(collection, e.currentTarget)}
                />
                <span class="name">{collection.name}</span>
                {#if collection.pinned}
                  <span class="pin" title="Pinned on the Shelf"
                    ><Icon name="pin" size={12} /><span class="sr-only">, pinned</span></span
                  >
                {/if}
                {#if collection.link}<span class="hint">Public</span>{/if}
                {#if full}<span class="hint">Full</span>{/if}
                <span class="count">{collection.items.length.toLocaleString()}</span>
              </label>
            </li>
          {/each}
          {#each open as r (r.subject)}
            {@const held = inShared(r)}
            <li>
              <label class="row">
                <input
                  type="checkbox"
                  checked={held}
                  disabled={!canFile || held}
                  onchange={(e) => share(r, e.currentTarget)}
                />
                <span class="name">{r.name ?? 'Untitled'}</span>
                <span class="hint">Public</span>
                <span class="count">{r.items.length.toLocaleString()}</span>
              </label>
            </li>
          {/each}
        </ul>
      {:else if filter.trim()}
        <p class="note">No collection matches.</p>
      {:else if !shelfStore.loading}
        <p class="note">Group what you keep, like a course's readings.</p>
      {/if}

      <form class="new" onsubmit={createAndAdd}>
        <Icon name="folder-plus" size={16} />
        <input
          class="text-input"
          type="text"
          placeholder="New collection"
          aria-label="New collection"
          maxlength="100"
          bind:value={newName}
          disabled={!canFile || shelfStore.loading}
        />
        <button
          type="submit"
          class="new-btn"
          disabled={!canFile || shelfStore.loading || !newName.trim()}>Add</button
        >
      </form>

      {#if save}
        <SaveSeen {save} />
      {/if}
      {#if !shelfStore.canWrite}
        <p class="note">Collections need an account and a connection.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .save-panel {
    position: fixed;
    z-index: 200;
    width: 300px;
    max-width: calc(100vw - 16px);
    padding: 0.375rem;
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    /* Floating over the page: the one place a shadow belongs. */
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
    font-size: var(--text-md);
    /* A column whose collection list is the one part that gives way: when the
       panel is short of room (a phone's keyboard up, a short window), the list
       scrolls inside a smaller box and the fields around it stay in sight. As
       one scrolling box, a squeezed panel clipped its bottom, and iOS Safari
       doesn't scroll a focused field into view inside a fixed panel, so the
       New collection box went out of sight as the keyboard rose. */
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* Only the list gives way; everything else keeps its height. */
  .save-panel > :not(.section) {
    flex-shrink: 0;
  }

  .save-panel:focus {
    outline: none;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.375rem 0.5rem 0.5rem;
    border-bottom: 1px solid var(--color-border);
    margin-bottom: 0.25rem;
  }

  /* In another popover: its frame and placement are the host's. */
  .save-panel.inline {
    position: static;
    width: auto;
    max-width: none;
    border: none;
    border-radius: 0;
    box-shadow: none;
    background: transparent;
  }

  .back {
    display: flex;
    align-items: center;
    justify-content: center;
    margin: -0.25rem 0 -0.25rem -0.25rem;
    padding: 0.25rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .back:hover,
  .back:focus-visible {
    color: var(--color-text);
    background: var(--color-bg-secondary);
    outline: none;
  }

  .status {
    flex: 1;
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .status :global(svg) {
    color: var(--color-primary);
  }

  .unsave {
    border: none;
    background: none;
    padding: 0.25rem 0.375rem;
    border-radius: 6px;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .unsave:hover {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.5rem;
    border-radius: 6px;
    cursor: pointer;
  }

  .row:hover {
    background: var(--color-bg-secondary);
  }

  .row.full {
    cursor: default;
  }

  .row input {
    accent-color: var(--color-primary);
    margin: 0;
    flex-shrink: 0;
  }

  .watch-row {
    align-items: flex-start;
  }

  .watch-row input,
  .watch-row :global(svg) {
    margin-top: 0.125rem;
  }

  .watch-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 0.0625rem;
  }

  .watch-hint {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    line-height: var(--leading-snug);
  }

  .watch-row :global(svg) {
    color: var(--color-text-secondary);
    flex-shrink: 0;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Lit, as a pinned collection's pin is on the Shelf. */
  .pin {
    display: flex;
    color: var(--color-primary);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  .hint,
  .count {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
    white-space: nowrap;
  }

  .section {
    display: flex;
    flex-direction: column;
    flex-shrink: 1;
    min-height: 0;
    border-top: 1px solid var(--color-border);
    margin-top: 0.25rem;
    padding-top: 0.25rem;
  }

  .section-label {
    padding: 0.5rem 0.5rem 0.25rem;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  .list {
    flex: 0 1 auto;
    /* At least a row, so a very short panel still shows what it's for. */
    min-height: 2.25rem;
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: min(40vh, 280px);
    overflow-y: auto;
  }

  .note {
    margin: 0;
    padding: 0.375rem 0.5rem 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .text-input {
    flex: 1;
    min-width: 0;
    padding: 0.375rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    font-size: var(--text-md);
    background: var(--color-bg);
    color: var(--color-text);
  }

  .text-input:focus {
    outline: none;
    border-color: var(--color-primary);
  }

  .filter {
    /* Its natural height: `flex: 1` from .text-input would run vertically in
       the section's column. */
    flex: none;
    display: block;
    width: calc(100% - 1rem);
    margin: 0 0.5rem 0.25rem;
  }

  .section > :not(.list) {
    flex-shrink: 0;
  }

  .new {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.5rem 0.25rem;
    color: var(--color-text-secondary);
  }

  .new-btn {
    padding: 0.375rem 0.75rem;
    border: none;
    border-radius: 6px;
    background: var(--color-primary);
    color: #fff;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .new-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  /* Touch: rows tall enough to hit, and inputs big enough that iOS Safari
     doesn't zoom the page on focus. */
  @media (hover: none) and (pointer: coarse) {
    .row {
      min-height: 44px;
    }

    .text-input {
      font-size: 1rem;
    }
  }
</style>
