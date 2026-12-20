<script lang="ts">
  import Icon from './Icon.svelte';
  import { normalizeLink, unwrapLink } from '../lib/atproto/fromUrl';
  import { parseSpaceRecordUri } from '../lib/atproto/uri';
  import { view } from '../lib/canvas/view.svelte';
  import { addLink, focusCanvas, newCanvasAt, newGroupAt, newNoteAt, openSearch, ui } from '../lib/ui.svelte';

  let {
    at,
    onclose,
  }: {
    /** The empty spot that was clicked, in canvas coordinates. What's made goes there. */
    at: { x: number; y: number };
    onclose: () => void;
  } = $props();

  let el: HTMLDivElement | undefined = $state();
  let input: HTMLInputElement | undefined = $state();
  let text = $state('');
  let w = $state(0);
  let h = $state(0);

  /** The spot on screen, which follows the canvas if it zooms. */
  const sx = $derived(at.x * view.zoom + view.x);
  const sy = $derived(at.y * view.zoom + view.y);

  // Just below and right of the spot, so a quick second click (a double-click, which writes a note) lands
  // on the canvas, not the menu. Flipped near the far edges, and never off any side.
  const GAP = 14;
  function place(p: number, size: number, room: number) {
    const q = p + GAP + size > room - 8 ? p - GAP - size : p + GAP;
    return Math.max(8, Math.min(q, room - size - 8));
  }
  const left = $derived(place(sx, w, el?.parentElement?.clientWidth ?? Infinity));
  const top = $derived(place(sy, h, el?.parentElement?.clientHeight ?? Infinity));

  /** Typed on purpose, so anything that reads as an address counts (as in the old Link box), not just what a paste would. */
  const isLink = $derived.by(() => {
    const t = text.trim();
    return !!t && !/\s/.test(t) && (!!normalizeLink(t) || !!parseSpaceRecordUri(unwrapLink(t)));
  });

  $effect(() => {
    // A finger gets the choices first: focusing the box would throw up the keyboard over them.
    if (matchMedia('(pointer: coarse)').matches) el?.focus({ preventScroll: true });
    else input?.focus({ preventScroll: true });
  });

  /** Close, and if the keys were in the menu, give them back to the canvas. */
  function close() {
    if (el?.contains(document.activeElement)) focusCanvas();
    onclose();
  }

  /**
   * Run a choice at the spot, then close, handing the keys back to the canvas (a new
   * note or group then takes them for its name). The spot is read first: closing clears it.
   */
  function run(fn: (spot: { x: number; y: number }) => unknown) {
    return () => {
      const spot = { x: at.x, y: at.y };
      onclose();
      focusCanvas();
      fn(spot);
    };
  }

  /** Enter in the box: a link becomes its card, other text a note; nothing typed opens an empty note. */
  function submit(e: SubmitEvent) {
    e.preventDefault();
    add(isLink);
  }

  /** Add what's typed: as its link card, or as a note (Shift+Enter, for a word like "Node.js" that reads as an address). */
  function add(asLink: boolean) {
    const t = text.trim();
    if (asLink) run((p) => addLink(t, p, { center: true }).catch(() => {}))();
    else run((p) => newNoteAt(p, t))();
  }

  function onKey(e: KeyboardEvent) {
    // The canvas's own keys (Delete, G, N…) don't apply while choosing here.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'Enter' && e.shiftKey && e.target === input) {
      e.preventDefault();
      add(false);
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...el!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    // Up from the first choice goes back to the box.
    if (i === 0 && e.key === 'ArrowUp') return void input?.focus();
    const next = i < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : e.key === 'ArrowDown' ? Math.min(i + 1, items.length - 1) : i - 1;
    items[next]?.focus();
  }
</script>

<svelte:window
  onpointerdowncapture={(e) => {
    // A press elsewhere closes it; whatever it lands on takes focus as usual.
    if (!el?.contains(e.target as Node)) {
      ui.dismissedPress = e.timeStamp;
      onclose();
    }
  }}
  onblur={() => onclose()}
/>

<div class="spot" style:left="{sx}px" style:top="{sy}px" aria-hidden="true"></div>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="menu insert-menu"
  role="menu"
  tabindex="-1"
  aria-label="Add to the canvas"
  bind:this={el}
  bind:clientWidth={w}
  bind:clientHeight={h}
  style:left="{left}px"
  style:top="{top}px"
  onkeydown={onKey}
  onfocusout={(e) => {
    // Tabbing away closes it.
    if (e.relatedTarget && !el?.contains(e.relatedTarget as Node)) onclose();
  }}
  onpointerdown={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={(e) => e.stopPropagation()}
>
  <form onsubmit={submit}>
    <input
      bind:this={input}
      bind:value={text}
      placeholder="Write a note, or paste a link"
      aria-label="Note text, or a link or at:// address"
      autocapitalize="off"
      autocomplete="off"
      spellcheck="false"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      data-form-type="other"
    />
  </form>
  {#if text.trim()}
    {#if isLink}
      <button role="menuitem" class="menu-item" onclick={() => add(true)}>
        <Icon name="link" size={15} /><span class="grow">Add this link</span><kbd>↵</kbd>
      </button>
    {/if}
    <button role="menuitem" class="menu-item" onclick={() => add(false)}>
      <Icon name="note" size={15} /><span class="grow">Add as a note</span><kbd>{isLink ? '⇧↵' : '↵'}</kbd>
    </button>
  {:else}
    <button role="menuitem" class="menu-item" onclick={run(newNoteAt)}>
      <Icon name="note" size={15} /><span class="grow">Note</span><kbd>↵</kbd>
    </button>
    <button role="menuitem" class="menu-item" onclick={run(newGroupAt)}>
      <Icon name="group" size={15} /><span class="grow">Group</span>
    </button>
    <button role="menuitem" class="menu-item" onclick={run(newCanvasAt)}>
      <Icon name="canvas" size={15} /><span class="grow">Canvas</span>
    </button>
    <div class="menu-sep"></div>
    <button role="menuitem" class="menu-item" onclick={run(openSearch)}>
      <Icon name="library" size={15} /><span class="grow">From your library…</span><kbd>/</kbd>
    </button>
  {/if}
</div>

<style>
  .insert-menu {
    min-width: 240px;
    outline: none;
    z-index: 40;
  }
  form {
    margin: 0 0 4px;
  }
  input {
    width: 100%;
    box-sizing: border-box;
    font: inherit;
    font-size: 14px;
    padding: 7px 9px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--paper);
    color: var(--ink);
    outline: none;
  }
  input:focus {
    border-color: var(--accent);
  }
  .grow {
    flex: 1;
  }
  .menu-item kbd {
    margin-left: 12px;
  }
  /* No keyboard to press them on. */
  @media (pointer: coarse) {
    .menu-item kbd {
      display: none;
    }
  }
  /* Where what's picked will go. */
  .spot {
    position: absolute;
    width: 8px;
    height: 8px;
    margin: -4px 0 0 -4px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
    pointer-events: none;
    z-index: 39;
  }
</style>
