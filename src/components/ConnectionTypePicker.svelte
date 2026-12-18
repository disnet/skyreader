<script lang="ts">
  import { tick } from 'svelte';
  import { CONNECTION_TYPES, TYPE_GROUPS, connectionType } from '../lib/canvas/connectionTypes';
  import Icon from './Icon.svelte';

  /** A dropdown for a connection's kind, grouped as on Semble, with "No type" to clear it. */
  let { value, onpick }: { value: string | undefined; onpick: (value: string | undefined) => void } = $props();

  const current = $derived(connectionType(value));
  /** Menu rows in display order; undefined is "No type". */
  const rows: (string | undefined)[] = [undefined, ...TYPE_GROUPS.flatMap((g) => CONNECTION_TYPES.filter((t) => t.group === g.id).map((t) => t.value))];

  let open = $state(false);
  let up = $state(false);
  let room = $state(420);
  let active = $state(0);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let list = $state<HTMLDivElement>();
  const uid = Math.random().toString(36).slice(2, 8);
  const optId = (i: number) => `ctype-${uid}-${i}`;

  async function show() {
    active = Math.max(0, rows.indexOf(value));
    // Open toward whichever side has room for the whole list, else the roomier side,
    // keeping clear of the top bar and the dock (as the panel itself does).
    const r = trigger.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 80;
    const above = r.top - 72;
    up = below < 420 && above > below;
    room = Math.max(120, Math.min(420, up ? above : below));
    open = true;
    await tick();
    list?.focus();
    list?.querySelector(`#${optId(active)}`)?.scrollIntoView({ block: 'nearest' });
  }

  function close(refocus = true) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function pick(v: string | undefined) {
    if (v !== value) onpick(v);
    close();
  }

  function onListKey(e: KeyboardEvent) {
    // Keep Escape and Backspace from reaching the canvas (deselect / delete the connection).
    e.stopPropagation();
    const n = rows.length;
    if (e.key === 'ArrowDown') active = (active + 1) % n;
    else if (e.key === 'ArrowUp') active = (active - 1 + n) % n;
    else if (e.key === 'Home') active = 0;
    else if (e.key === 'End') active = n - 1;
    // Enter only: picking moves focus to the trigger, and a Space keyup there would reopen it.
    else if (e.key === 'Enter') pick(rows[active]);
    else if (e.key === 'Escape' || e.key === 'Tab') return close(e.key === 'Escape');
    else return;
    e.preventDefault();
    list?.querySelector(`#${optId(active)}`)?.scrollIntoView({ block: 'nearest' });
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
    class:set={!!current}
    class:open
    style:--c={current?.color}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label="Connection type: {current?.name ?? 'none'}"
    onclick={() => (open ? close() : show())}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        show();
      }
    }}
  >
    {#if current}
      <span class="dot"></span>
      <span class="name">{current.name}</span>
      <span class="dir" title={current.directed ? 'Points one way' : 'Goes both ways'}>{current.directed ? '→' : '↔'}</span>
    {:else}
      <span class="dot empty"></span>
      <span class="name placeholder">Choose a type</span>
    {/if}
    <span class="chev"><Icon name="chevron" size={14} /></span>
  </button>

  {#if open}
    <div
      bind:this={list}
      class="menu"
      class:up
      style:max-height="{room}px"
      data-scrollable
      role="listbox"
      tabindex="-1"
      aria-label="Connection type"
      aria-activedescendant={optId(active)}
      onkeydown={onListKey}
    >
      <div
        id={optId(0)}
        class="opt none"
        class:active={active === 0}
        class:on={!current}
        role="option"
        tabindex="-1"
        aria-selected={!current}
        onpointermove={() => (active = 0)}
        onclick={() => pick(undefined)}
        onkeydown={() => {}}
      >
        <span class="dot empty"></span>
        <span class="name">No type</span>
        <span class="tick">{#if !current}<Icon name="check" size={14} />{/if}</span>
      </div>
      {#each TYPE_GROUPS as g}
        <div class="group" role="group" aria-label={g.name}>
          <div class="group-name">{g.name}</div>
          {#each CONNECTION_TYPES.filter((t) => t.group === g.id) as t}
            {@const i = rows.indexOf(t.value)}
            <div
              id={optId(i)}
              class="opt"
              class:active={active === i}
              class:on={value === t.value}
              style:--c={t.color}
              role="option"
              tabindex="-1"
              aria-selected={value === t.value}
              onpointermove={() => (active = i)}
              onclick={() => pick(t.value)}
              onkeydown={() => {}}
            >
              <span class="dot"></span>
              <span class="name">{t.name}</span>
              <span class="dir" title={t.directed ? 'Points one way' : 'Goes both ways, so it has no arrow'}>{t.directed ? '→' : '↔'}</span>
              <span class="tick">{#if value === t.value}<Icon name="check" size={14} />{/if}</span>
            </div>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 34px;
    padding: 0 8px 0 11px;
    border: 1px solid var(--line-strong);
    border-radius: 9px;
    background: var(--paper);
    color: var(--ink);
    font-size: 13px;
    cursor: pointer;
    text-align: left;
    transition: border-color 0.12s, box-shadow 0.12s, background 0.12s;
  }
  .trigger:hover {
    border-color: color-mix(in srgb, var(--c, var(--ink)) 40%, var(--line-strong));
  }
  .trigger.set {
    background: color-mix(in srgb, var(--c) 7%, white);
    border-color: color-mix(in srgb, var(--c) 35%, white);
  }
  .trigger.open {
    border-color: var(--c, var(--accent));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c, var(--accent)) 16%, transparent);
  }
  .trigger .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .trigger.set .name {
    color: color-mix(in srgb, var(--c) 78%, black);
    font-weight: 600;
  }
  .name.placeholder {
    color: var(--muted);
    font-weight: 400;
  }
  .chev {
    display: inline-flex;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .trigger.open .chev {
    transform: rotate(180deg);
  }
  .dot {
    flex: none;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--c);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 18%, transparent);
  }
  .dot.empty {
    background: none;
    box-shadow: none;
    border: 1.5px dashed var(--line-strong);
  }
  .dir {
    color: var(--muted);
    font-size: 12px;
    opacity: 0.8;
  }

  .menu {
    position: absolute;
    z-index: 5;
    top: calc(100% + 6px);
    left: 0;
    width: 100%;
    min-width: 220px;
    overflow-y: auto;
    padding: 5px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 11px;
    box-shadow: var(--shadow-lg);
    outline: none;
    animation: pop 0.12s ease-out;
    transform-origin: top center;
  }
  .menu.up {
    top: auto;
    bottom: calc(100% + 6px);
    transform-origin: bottom center;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-3px);
    }
  }
  .group {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--line);
  }
  .group-name {
    padding: 4px 9px 3px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 28px;
    padding: 0 9px;
    border-radius: 7px;
    font-size: 13px;
    color: var(--ink-soft);
    cursor: pointer;
    user-select: none;
  }
  .opt .name {
    flex: 1;
  }
  .opt.active {
    background: color-mix(in srgb, var(--c, var(--ink)) 9%, white);
    color: var(--ink);
  }
  .opt.on {
    color: color-mix(in srgb, var(--c, var(--ink)) 80%, black);
    font-weight: 600;
  }
  .opt .dir {
    width: 14px;
    text-align: center;
  }
  .tick {
    display: inline-flex;
    color: var(--c, var(--accent));
  }
  .opt .tick {
    width: 14px;
  }
</style>
