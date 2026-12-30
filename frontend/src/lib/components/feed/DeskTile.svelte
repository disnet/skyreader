<script lang="ts">
  // One end of the Desk (the new desktop design), on Home and in the reader: its
  // empty place, or the pieces there's no room for. It opens a panel over the row,
  // and is as big as what it's put in.
  import { tick, type Snippet } from 'svelte';
  import { outsideDismiss } from '$lib/utils/outsideDismiss';

  interface Props {
    label: string;
    /** The panel's name. */
    dialog: string;
    /** How far right of the tile the panel starts, px. */
    shift?: number;
    /** An empty place. */
    dashed?: boolean;
    open?: boolean;
    children: Snippet;
    /** Given a way to put it away, and whether the tile takes the focus back. */
    panel: Snippet<[(refocus?: boolean) => void]>;
  }

  let {
    label,
    dialog,
    shift = 0,
    dashed = false,
    open = $bindable(false),
    children,
    panel,
  }: Props = $props();

  let button = $state<HTMLButtonElement>();
  let box = $state<HTMLElement>();

  const { listen, onFocusOut } = outsideDismiss(
    () => [box, button],
    () => (open = false)
  );
  $effect(() => {
    if (!open) return;
    box?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true });
    return listen();
  });

  function close(refocus = true) {
    open = false;
    if (refocus) void tick().then(() => button?.focus({ preventScroll: true }));
  }

  // While it's open the reader's own keys act on nothing, wherever the focus is (Enter
  // in the field lets it go). The field has its keys to itself already.
  function onkeydowncapture(e: KeyboardEvent) {
    if (!open || (e.target instanceof HTMLInputElement && box?.contains(e.target))) return;
    e.stopPropagation();
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  }
</script>

<svelte:window {onkeydowncapture} />

<button
  type="button"
  class="tile"
  class:dashed
  aria-label={label}
  title={label}
  aria-haspopup="dialog"
  aria-expanded={open}
  onclick={() => (open = !open)}
  bind:this={button}
>
  {@render children()}
</button>

{#if open}
  <div
    class="panel"
    class:dashed
    role="dialog"
    aria-label={dialog}
    tabindex="-1"
    style:left={`${shift}px`}
    onfocusout={onFocusOut}
    bind:this={box}
  >
    {@render panel(close)}
  </div>
{/if}

<style>
  .tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    height: 100%;
    padding: 0;
    border: 2px solid var(--ground-rule);
    border-radius: 14px;
    background: none;
    color: var(--ground-dim);
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .tile.dashed {
    border-style: dashed;
  }

  .tile:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
  }

  @media (hover: hover) {
    .tile:hover {
      border-color: var(--ground-dim);
    }
  }

  .panel {
    position: absolute;
    top: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    width: 320px;
    max-height: min(34rem, 100%);
    overflow: hidden;
    border-radius: 14px;
    outline: none;
    background: var(--color-bg);
    box-shadow: 0 14px 32px rgba(15, 31, 46, 0.3);
    color: var(--color-text);
  }

  /* As tall while a search finds less. */
  .panel.dashed {
    height: 100%;
  }
</style>
