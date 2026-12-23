<script lang="ts">
  import { onMount } from 'svelte';
  import { cardKinds, kindMenu, kindsLoading, lookUpKinds, styleOf, swapCard, type CardKind, type SwapKind } from '../lib/canvas/cardKinds.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { board } from '../lib/canvas/store.svelte';
  import { view } from '../lib/canvas/view.svelte';
  import { focusCanvas, ui } from '../lib/ui.svelte';
  import Icon from './Icon.svelte';

  /** What else a card's page can be shown as, under the card's kind label (KindSwap), which opens it. */
  let { node, at }: { node: CanvasNode; at: { x: number; top: number; bottom: number } } = $props();

  const kinds = $derived(cardKinds(node));
  const current = $derived(kinds.find((k) => k.content === node.content));

  let el: HTMLDivElement | undefined = $state();
  let height = $state(0);
  const WIDTH = 200;
  /** By kind, not row: rows can join the list while it's open. */
  let active = $state<SwapKind>();
  const uid = $props.id();

  // Under the label, or above it when there's no room; it stays its own size and follows the card.
  // Clear of the side panels.
  const left = $derived(
    Math.max(view.insetLeft + 8, Math.min((node.x + at.x) * view.zoom + view.x, view.width - view.insetRight - WIDTH - 8)),
  );
  const top = $derived.by(() => {
    const below = (node.y + at.bottom) * view.zoom + view.y + 4;
    const above = (node.y + at.top) * view.zoom + view.y - 4 - height;
    return below + height <= view.height - 8 || above < 8 ? Math.max(8, below) : above;
  });

  onMount(() => {
    lookUpKinds(node);
    active = current?.kind;
    el?.focus({ preventScroll: true });
  });

  function close(refocus = true) {
    kindMenu.current = null;
    if (refocus) focusCanvas();
  }

  function pick(k: CardKind | undefined) {
    // Before closing, which takes the card away from this menu.
    if (k && k !== current) swapCard(node.id, k);
    close();
  }

  function onKey(e: KeyboardEvent) {
    // App shortcuts, but not Ctrl+Backspace, which would delete the card.
    if ((e.metaKey || e.ctrlKey) && e.key !== 'Backspace' && e.key !== 'Delete') return;
    // Keep Escape and Backspace from reaching the canvas (deselect / delete the card).
    e.stopPropagation();
    const n = kinds.length;
    const i = kinds.findIndex((k) => k.kind === active);
    if (e.key === 'ArrowDown') active = kinds[(i + 1) % n].kind;
    else if (e.key === 'ArrowUp') active = kinds[(i - 1 + n) % n].kind;
    else if (e.key === 'Home') active = kinds[0].kind;
    else if (e.key === 'End') active = kinds[n - 1].kind;
    else if (e.key === 'Enter') pick(kinds[i]);
    else if (e.key === 'Escape' || e.key === 'Tab') close();
    else return;
    e.preventDefault();
  }
</script>

<!-- A press elsewhere closes it, except on its own label, which toggles it. -->
<svelte:window
  onpointerdowncapture={(e) => {
    const t = e.target as Element;
    if (el?.contains(t) || (e.button === 0 && t.closest?.('.kind-swap.open'))) return;
    ui.dismissedPress = e.timeStamp;
    close(false);
  }}
/>

{#if kinds.length > 1}
  <div
    bind:this={el}
    bind:clientHeight={height}
    class="kinds"
    style:left="{left}px"
    style:top="{top}px"
    style:width="{WIDTH}px"
    role="listbox"
    tabindex="-1"
    aria-label="Show as"
    aria-activedescendant="{uid}-{active}"
    onkeydown={onKey}
    onpointerdown={(e) => e.stopPropagation()}
    ondblclick={(e) => e.stopPropagation()}
  >
    <div class="head" aria-hidden="true">Show as</div>
    {#each kinds as k (k.kind)}
      {@const s = styleOf(k.kind)}
      <div
        id="{uid}-{k.kind}"
        class="opt"
        class:active={active === k.kind}
        class:on={k === current}
        role="option"
        tabindex="-1"
        aria-selected={k === current}
        onpointermove={() => (active = k.kind)}
        onclick={() => pick(k)}
        onkeydown={() => {}}
      >
        <span class="kind" style:color={s.color}><Icon name={s.icon} size={16} /></span>
        <span class="name">
          {k.name}
          {#if k.kind === 'save' && board.visibility === 'shared'}<small>Others here can’t see it</small>{/if}
        </span>
        <span class="tick">{#if k === current}<Icon name="check" size={14} />{/if}</span>
      </div>
    {/each}
    {#if kindsLoading(node)}<div class="looking" role="status">Looking for more…</div>{/if}
  </div>
{/if}

<style>
  .kinds {
    position: absolute;
    z-index: 13;
    box-sizing: border-box;
    padding: 5px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 11px;
    box-shadow: var(--shadow-lg);
    outline: none;
  }
  .head,
  .looking {
    padding: 4px 9px;
    font-size: 11px;
    color: var(--muted);
  }
  .head {
    font-weight: 600;
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 32px;
    padding: 0 9px;
    border-radius: 7px;
    font-size: 13px;
    color: var(--ink-soft);
    cursor: pointer;
    user-select: none;
  }
  .kind {
    flex: none;
    display: inline-flex;
  }
  .name {
    flex: 1;
    padding: 5px 0;
  }
  small {
    display: block;
    font-size: 11px;
    font-weight: 400;
    color: var(--muted);
  }
  .opt.active {
    background: var(--hover);
    color: var(--ink);
  }
  .opt.on {
    color: var(--ink);
    font-weight: 600;
  }
  .tick {
    display: inline-flex;
    width: 14px;
    color: var(--accent);
  }
</style>
