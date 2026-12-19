<script lang="ts">
  import { tick } from 'svelte';
  import type { NodeColor } from '../lib/canvas/model';
  import { COLORS, SWATCH } from '../lib/canvas/colors';
  import Icon from './Icon.svelte';

  /** A selected card's colour, as a swatch that opens a dropdown of the colours. */
  let { value, onpick }: { value: NodeColor | undefined; onpick: (c: NodeColor | undefined) => void } = $props();

  /** Menu rows in display order; undefined is "No color". */
  const rows: (NodeColor | undefined)[] = [...COLORS, undefined];
  const NAME: Record<NodeColor, string> = { yellow: 'Yellow', blue: 'Blue', green: 'Green', pink: 'Pink', purple: 'Purple', gray: 'Gray' };
  const nameOf = (c: NodeColor | undefined) => (c ? NAME[c] : 'No color');

  let open = $state(false);
  let up = $state(false);
  let active = $state(0);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let list = $state<HTMLDivElement>();
  /** Sideways nudge that keeps the menu on screen. */
  let shift = $state(0);
  const uid = Math.random().toString(36).slice(2, 8);
  const optId = (i: number) => `color-${uid}-${i}`;

  async function show() {
    active = Math.max(0, rows.indexOf(value));
    // Open downward unless the list wouldn't fit there and fits better above.
    const r = trigger.getBoundingClientRect();
    const want = rows.length * 30 + 16;
    up = window.innerHeight - r.bottom - 80 < want && r.top - 72 > window.innerHeight - r.bottom - 80;
    shift = 0;
    open = true;
    await tick();
    if (list) {
      const m = list.getBoundingClientRect();
      if (m.left < 12) shift = 12 - m.left;
      else if (m.right > window.innerWidth - 12) shift = window.innerWidth - 12 - m.right;
    }
    list?.focus();
  }

  function close(refocus = true) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function pick(c: NodeColor | undefined) {
    if (c !== value) onpick(c);
    close();
  }

  function onListKey(e: KeyboardEvent) {
    // Keep Escape and Backspace from reaching the canvas (deselect / delete the card).
    e.stopPropagation();
    const n = rows.length;
    if (e.key === 'ArrowDown') active = (active + 1) % n;
    else if (e.key === 'ArrowUp') active = (active - 1 + n) % n;
    else if (e.key === 'Home') active = 0;
    else if (e.key === 'End') active = n - 1;
    // Enter only: picking moves focus to the trigger, and a Space keyup there would reopen it.
    else if (e.key === 'Enter') pick(rows[active]);
    // Tab: back on the trigger first, so the browser moves focus on from there.
    else if (e.key === 'Escape' || e.key === 'Tab') return close();
    else return;
    e.preventDefault();
  }

  $effect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.contains(e.target as Node)) close(false);
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  });
</script>

<div class="picker" bind:this={root}>
  <button
    bind:this={trigger}
    class="trigger"
    class:open
    title="Color: {nameOf(value)}"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label="Color: {nameOf(value)}"
    onclick={() => (open ? close() : show())}
    onkeydown={(e) => {
      // Canvas shortcuts (Enter edits, Backspace deletes, Escape deselects, G, T…) stay out while this has focus.
      if (e.key !== 'Tab') e.stopPropagation();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        show();
      }
    }}
  >
    <span class="swatch" class:none={!value} style:background={value ? SWATCH[value] : undefined}></span>
    <span class="chev"><Icon name="chevron" size={13} /></span>
  </button>

  {#if open}
    <div
      bind:this={list}
      class="menu"
      class:up
      style:translate="{shift}px 0"
      role="listbox"
      tabindex="-1"
      aria-label="Color"
      aria-activedescendant={optId(active)}
      onkeydown={onListKey}
    >
      {#each rows as c, i}
        <div
          id={optId(i)}
          class="opt"
          class:active={active === i}
          class:on={value === c}
          class:last={!c}
          role="option"
          tabindex="-1"
          aria-selected={value === c}
          onpointermove={() => (active = i)}
          onclick={() => pick(c)}
          onkeydown={() => {}}
        >
          <span class="swatch" class:none={!c} style:background={c ? SWATCH[c] : undefined}></span>
          <span class="name">{nameOf(c)}</span>
          <span class="tick">{#if value === c}<Icon name="check" size={14} />{/if}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    display: flex;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 30px;
    padding: 0 4px 0 6px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .trigger:hover,
  .trigger.open {
    background: var(--hover);
    color: var(--ink);
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
  }
  .trigger.open .chev {
    transform: rotate(180deg);
  }
  .swatch {
    flex: none;
    width: 18px;
    height: 18px;
    border: 1px solid rgb(0 0 0 / 0.12);
    border-radius: 50%;
    box-sizing: border-box;
  }
  .swatch.none {
    background: linear-gradient(135deg, var(--paper) 45%, var(--danger) 45% 55%, var(--paper) 55%);
  }

  .menu {
    position: absolute;
    z-index: 5;
    top: calc(100% + 8px);
    left: -6px;
    width: 160px;
    padding: 5px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 11px;
    box-shadow: var(--shadow-lg);
    outline: none;
    animation: pop 0.12s ease-out;
    transform-origin: top left;
  }
  .menu.up {
    top: auto;
    bottom: calc(100% + 8px);
    transform-origin: bottom left;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-3px);
    }
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 30px;
    padding: 0 9px;
    border-radius: 7px;
    font-size: 13px;
    color: var(--ink-soft);
    cursor: pointer;
    user-select: none;
  }
  .opt.last {
    margin-top: 4px;
    position: relative;
  }
  .opt.last::before {
    content: '';
    position: absolute;
    top: -3px;
    left: 4px;
    right: 4px;
    border-top: 1px solid var(--line);
  }
  .opt .name {
    flex: 1;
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
