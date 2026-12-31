<script lang="ts">
  // One piece on the Desk closed to its spine (the new desktop design): beside the
  // page being read, and on Home once the row is full.
  import Icon from '$lib/components/Icon.svelte';
  import { deskStore } from '$lib/stores/desk.svelte';
  import type { DeskEntry } from '$lib/utils/desk';

  interface Props {
    piece: DeskEntry;
    /** Pixels. */
    width: number;
    /** Where it stands in the row it's laid out in; otherwise it's in the flow. */
    left?: number;
    onopen: () => void;
    onremove: () => void;
    /** Pressed on: it may be a drag. Without it, it can't be moved. */
    ongrab?: (e: PointerEvent) => void;
    /** Move it a place along, from the keyboard. */
    onstep?: (by: 1 | -1) => void;
    /** It's being dragged. */
    held?: boolean;
  }

  let { piece, width, left, onopen, onremove, ongrab, onstep, held = false }: Props = $props();

  let loose = $derived(deskStore.isLoose(piece));

  const CLOTHS = ['#2c5670', '#a8642a', '#4f6b3f', '#7a4a63', '#5a5390', '#75642c'];
  /** The same source is always bound in the same cloth. */
  function cloth(source: string): string {
    let n = 0;
    for (const c of source) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    return CLOTHS[n % CLOTHS.length];
  }

  function onkeydown(e: KeyboardEvent) {
    if (!onstep || !e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    e.stopPropagation();
    onstep(e.key === 'ArrowLeft' ? -1 : 1);
  }
</script>

<div
  class="spine"
  class:loose
  class:held
  class:movable={!!ongrab}
  data-spine={piece.key}
  class:placed={left !== undefined}
  style:--spine={`${width}px`}
  style:left={left === undefined ? undefined : `${left}px`}
  style:background={loose ? undefined : cloth(piece.source || piece.title)}
>
  <button
    type="button"
    class="open"
    data-step={piece.key}
    title={loose
      ? `${piece.title} (not pinned: the next piece you open takes its place)`
      : piece.title}
    aria-keyshortcuts={onstep && 'Shift+ArrowLeft Shift+ArrowRight'}
    onclick={onopen}
    onpointerdown={ongrab}
    {onkeydown}
  >
    <span class="title">{piece.title}</span>
    {#if piece.source}<span class="source">{piece.source}</span>{/if}
  </button>
  <button
    type="button"
    class="off"
    aria-label={`Take “${piece.title}” off the Desk`}
    title="Take off the Desk"
    onclick={onremove}
  >
    <Icon name="x" size={14} />
  </button>
</div>

<style>
  .spine {
    position: relative;
    flex: none;
    width: var(--spine);
    height: 100%;
    border-radius: 14px;
    box-shadow: var(--shadow-ground);
    color: #fff;
    overflow: hidden;
    transition: translate 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .placed {
    position: absolute;
    top: 0;
  }

  /* Only paper, and not set straight: the next piece opened takes its place. */
  .spine.loose {
    background: var(--color-bg);
    color: var(--color-text);
    rotate: -0.7deg;
  }

  .spine.held {
    z-index: 1;
    box-shadow: 0 14px 32px rgba(15, 31, 46, 0.3);
    transition: none;
    translate: 0 -4px;
  }

  button {
    border: 0;
    border-radius: 14px;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .open {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    width: var(--spine);
    height: 100%;
    /* The top is the way to take it off. */
    padding: 44px 0 1.125rem;
    font-size: var(--text-md);
    line-height: var(--spine);
    text-align: left;
    overflow: hidden;
    writing-mode: vertical-rl;
  }

  /* A finger along it moves it. */
  .movable .open {
    touch-action: none;
    user-select: none;
  }

  .off {
    position: absolute;
    top: 6px;
    left: calc(var(--spine) / 2 - min(var(--spine), 32px) / 2);
    display: grid;
    place-items: center;
    width: min(var(--spine), 32px);
    padding: 0;
    height: 32px;
    border-radius: 10px;
    opacity: 0.75;
  }

  button:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: -4px;
  }

  @media (hover: hover) {
    .spine:hover {
      translate: 0 -4px;
    }

    .off:hover {
      background: rgba(255, 255, 255, 0.2);
      opacity: 1;
    }

    .loose .off:hover {
      background: var(--color-bg-secondary);
    }
  }

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title {
    font-weight: var(--weight-semibold);
  }

  .source {
    flex: none;
    max-height: 40%;
    font-size: var(--text-sm);
  }

  @media (prefers-reduced-motion: reduce) {
    .spine {
      transition: none;
    }

    .spine:hover {
      translate: none;
    }
  }
</style>
