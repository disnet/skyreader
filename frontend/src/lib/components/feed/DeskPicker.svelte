<script lang="ts">
  // What the empty place on the Desk opens out into: what was saved lately, or a
  // search of everything saved. Choosing one puts it on the Desk and opens it.
  import { fade } from 'svelte/transition';
  import Icon from '$lib/components/Icon.svelte';
  import type { ReaderDeskHook } from '$lib/hooks/useReaderDesk.svelte';
  import type { ReaderStage } from '$lib/hooks/useReaderStage.svelte';
  import { deskEntryForSave, deskStore, isFinishedOrArchived } from '$lib/stores/desk.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { SavedItem } from '$lib/types';
  import { formatRelativeDate } from '$lib/utils/date';
  import { STAGE_TOP } from '$lib/utils/readerStage';

  let { stage, desk }: { stage: ReaderStage; desk: ReaderDeskHook } = $props();

  const SHOWN = 30;

  let query = $state('');
  let q = $derived(query.trim().toLowerCase());
  let recent = $derived(
    savesStore.articles.toSorted((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
  );
  let openKeys = $derived(new Set(desk.row[desk.index]?.progressKeys));

  function matches(save: SavedItem): boolean {
    const filed = shelfStore.collectionIdsFor(save);
    const names = shelfStore.collections.filter((c) => filed.includes(c.id)).map((c) => c.name);
    return [save.title, save.author, save.domain, ...names].some((s) =>
      s?.toLowerCase().includes(q)
    );
  }

  let found = $derived.by(() => {
    const list: SavedItem[] = [];
    for (const save of recent) {
      if (list.length === SHOWN) break;
      if (q && !matches(save)) continue;
      const entry = deskEntryForSave(save);
      if (deskStore.entryForSave(save) || entry.progressKeys.some((k) => openKeys.has(k))) continue;
      // Unasked, only what's still to be read.
      if (!q && isFinishedOrArchived(entry)) continue;
      list.push(save);
    }
    return list;
  });

  let el = $state<HTMLDivElement>();
  let input = $state<HTMLInputElement>();
  // Focus comes along, but not to the field: that would bring the keyboard up.
  $effect(() => {
    if (desk.picking) el?.focus({ preventScroll: true });
  });

  /** A swipe back to the right closes it; up and down is the list's. */
  function swipe(node: HTMLElement) {
    let g: { x: number; y: number; at: number; live: boolean } | null = null;
    let swiped = false;
    const down = (e: PointerEvent) => {
      swiped = false;
      if (e.isPrimary && desk.picking) {
        g = { x: e.clientX, y: e.clientY, at: e.timeStamp, live: false };
      }
    };
    const move = (e: PointerEvent) => {
      if (!g || !e.isPrimary) return;
      const dx = e.clientX - g.x;
      const dy = Math.abs(e.clientY - g.y);
      if (!g.live) {
        if (Math.abs(dx) < 8 && dy < 8) return;
        if (dx < dy) return void (g = null);
        g.live = swiped = true;
        node.setPointerCapture(e.pointerId);
        input?.blur();
      }
      desk.along?.drag(dx);
    };
    const up = (e: PointerEvent) => {
      const was = g;
      g = null;
      if (!was?.live) return;
      const dx = e.type === 'pointerup' ? e.clientX - was.x : 0;
      desk.along?.drop(dx, dx / Math.max(1, e.timeStamp - was.at));
    };
    const click = (e: MouseEvent) => {
      if (!swiped) return;
      swiped = false;
      e.stopPropagation();
      e.preventDefault();
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('click', click, true);
  }
</script>

<div
  class="picker"
  class:still={stage.dragging}
  role="dialog"
  aria-label="Find something to read"
  tabindex="-1"
  inert={!desk.picking}
  style:--stage-top={STAGE_TOP}
  style:--reveal={desk.reveal}
  style:--x={stage.x}
  bind:this={el}
  use:swipe
  ontouchstart={(e) => e.stopPropagation()}
  ontouchmove={(e) => e.stopPropagation()}
  transition:fade={{ duration: 200 }}
>
  <div class="find">
    <Icon name="search" size={18} />
    <input
      type="search"
      bind:this={input}
      bind:value={query}
      placeholder="Search your Library"
      aria-label="Search your Library"
      autocomplete="off"
      autocapitalize="off"
      enterkeyhint="search"
      onkeydown={(e) => {
        if (e.key === 'Enter') input?.blur();
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (query) query = '';
        else desk.closePicker();
      }}
    />
    <button type="button" aria-label="Close" onclick={desk.closePicker}>
      <Icon name="x" size={18} />
    </button>
  </div>
  <div class="list">
    {#if !q && found.length > 0}<h2>Recently saved</h2>{/if}
    {#each found as save (save.rkey)}
      <button type="button" class="pick" onclick={() => desk.choose(save)}>
        <span>{save.title || save.url}</span>
        <small
          >{[save.domain?.replace(/^www\./, ''), `saved ${formatRelativeDate(save.savedAt)}`]
            .filter(Boolean)
            .join(' · ')}</small
        >
      </button>
    {:else}
      <p>
        {q ? 'Nothing you’ve saved matches that.' : 'Nothing else to read in your Queue.'}
      </p>
    {/each}
  </div>
</div>

<style>
  .picker {
    position: fixed;
    top: var(--stage-top);
    right: 14px;
    bottom: calc(26px + env(safe-area-inset-bottom, 0px));
    left: 46px;
    z-index: 100;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    border-radius: 26px;
    background: var(--ground-card);
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.24);
    color: var(--color-text);
    opacity: var(--reveal);
    outline: none;
    touch-action: pan-y;
    transform: translateX(calc((1 + var(--x)) * 59%)) scale(calc(0.62 + 0.38 * var(--reveal)));
    transition:
      opacity 0.24s,
      transform 0.4s cubic-bezier(0.2, 0.8, 0.3, 1);
  }

  .still {
    transition: none;
  }

  .find {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
    margin: 12px 12px 4px;
    padding-left: 12px;
    border-radius: 14px;
    background: var(--color-bg-secondary);
    color: var(--ground-dim);
  }

  .find:focus-within {
    outline: 2px solid var(--color-primary);
  }

  input {
    flex: 1;
    min-width: 0;
    height: 44px;
    padding: 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    /* Below 16px, iOS zooms the page to the field. */
    font-size: 1rem;
  }

  input::-webkit-search-cancel-button {
    display: none;
  }

  button {
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .find button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
  }

  .list {
    flex: 1;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 18px 20px;
    scrollbar-width: none;
    touch-action: pan-y;
  }

  h2 {
    margin: 0;
    padding: 12px 0 8px;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  .pick {
    display: block;
    width: 100%;
    padding: 11px 0;
    border-top: 1px solid var(--ground-rule);
    text-align: left;
    overflow-wrap: anywhere;
  }

  .pick span {
    display: block;
    font-weight: var(--weight-semibold);
    line-height: 1.35;
  }

  small,
  p {
    color: var(--ground-dim);
    font-size: var(--text-sm);
  }

  p {
    padding-top: 12px;
  }

  button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 8px;
  }

  @media (prefers-reduced-motion: reduce) {
    .picker {
      transition: none;
    }
  }
</style>
