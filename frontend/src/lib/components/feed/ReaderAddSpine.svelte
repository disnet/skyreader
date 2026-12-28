<script lang="ts">
  // The Desk's empty place while reading (the new desktop design): an outline the
  // size of a spine, after the others. It opens out into what there is to read.
  import { tick } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import type { SavedItem } from '$lib/types';
  import { outsideDismiss } from '$lib/utils/outsideDismiss';
  import DeskFind from './DeskFind.svelte';

  interface Props {
    /** Where it stands, px from the window's left. */
    left: number;
    /** The open pieces' keys: they aren't offered. */
    openKeys: ReadonlySet<string>;
    onchoose: (save: SavedItem) => void;
  }

  let { left, openKeys, onchoose }: Props = $props();

  const WIDTH = 320;
  const EDGE = 16;

  let windowWidth = $state(window.innerWidth);
  let picking = $state(false);
  let input = $state<HTMLInputElement>();
  let button = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();

  const { listen, onFocusOut } = outsideDismiss(
    () => [panel, button],
    () => (picking = false)
  );
  $effect(() => {
    if (!picking) return;
    input?.focus({ preventScroll: true });
    return listen();
  });

  // The row doesn't slide as the window is resized, so neither does this.
  let resizing = $state(false);
  let resized: ReturnType<typeof setTimeout> | undefined;
  function onresize() {
    resizing = true;
    clearTimeout(resized);
    resized = setTimeout(() => (resizing = false), 150);
  }

  function close() {
    picking = false;
    void tick().then(() => button?.focus({ preventScroll: true }));
  }

  // While it's open the reader's own keys act on nothing, wherever the focus is (Enter
  // in the field lets it go). The field has its keys to itself already.
  function onkeydowncapture(e: KeyboardEvent) {
    if (!picking || e.target === input) return;
    e.stopPropagation();
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  }
</script>

<svelte:window bind:innerWidth={windowWidth} {onkeydowncapture} {onresize} />

<button
  type="button"
  class="add"
  class:resizing
  style:left={`${left}px`}
  aria-label="Pick something to read"
  title="Pick something to read"
  aria-haspopup="dialog"
  aria-expanded={picking}
  onclick={() => (picking = !picking)}
  bind:this={button}
>
  <Icon name="plus" size={18} />
</button>

{#if picking}
  <div
    class="panel"
    role="dialog"
    aria-label="Find something to read"
    tabindex="-1"
    style:left={`${Math.min(left, windowWidth - WIDTH - EDGE)}px`}
    onfocusout={onFocusOut}
    bind:this={panel}
  >
    <DeskFind
      {openKeys}
      bind:input
      onchoose={(save) => {
        picking = false;
        onchoose(save);
      }}
      onclose={close}
    />
  </div>
{/if}

<style>
  .add {
    position: fixed;
    top: var(--ground-top);
    bottom: 16px;
    width: 46px;
    padding: 0;
    border: 2px dashed var(--ground-rule);
    border-radius: 14px;
    background: none;
    color: var(--ground-dim);
    cursor: pointer;
    /* Along with the row (`rowMotion`). */
    transition: left 0.56s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .add.resizing {
    transition: none;
  }

  .add:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
  }

  @media (hover: hover) {
    .add:hover {
      border-color: var(--ground-dim);
    }
  }

  .panel {
    position: fixed;
    /* Over the spines. */
    z-index: 63;
    top: var(--ground-top);
    display: flex;
    flex-direction: column;
    width: 320px;
    height: min(34rem, calc(100vh - var(--ground-top) - 16px));
    overflow: hidden;
    border-radius: 14px;
    outline: none;
    background: var(--color-bg);
    box-shadow: 0 14px 32px rgba(15, 31, 46, 0.3);
    color: var(--color-text);
  }

  @media (prefers-reduced-motion: reduce) {
    .add {
      transition: none;
    }
  }
</style>
