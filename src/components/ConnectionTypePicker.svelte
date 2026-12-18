<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { CONNECTION_TYPES, TYPE_GROUPS, connectionType } from '../lib/canvas/connectionTypes';
  import Icon from './Icon.svelte';

  /**
   * The type line of a selected connection's box, which opens as a dropdown of its kind
   * (grouped as on Semble, with "No type" to clear it).
   */
  let {
    value,
    label,
    startOpen = false,
    onopen,
    onpick,
    onlabel,
  }: {
    value: string | undefined;
    /** The connection's own words, shown on the pill instead of the type's name. */
    label?: string;
    startOpen?: boolean;
    /** Called when it opens because of startOpen. */
    onopen?: () => void;
    onpick: (value: string | undefined) => void;
    /** Offered under the types: write your own words instead of the type's name. */
    onlabel?: () => void;
  } = $props();

  const current = $derived(connectionType(value));
  /** Menu rows in display order; undefined is "No type". */
  const rows: (string | undefined)[] = [undefined, ...TYPE_GROUPS.flatMap((g) => CONNECTION_TYPES.filter((t) => t.group === g.id).map((t) => t.value))];

  let open = $state(false);
  let ignoreClick = false;
  let up = $state(false);
  let room = $state(420);
  let active = $state(0);
  let root: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let list = $state<HTMLDivElement>();
  let menu = $state<HTMLDivElement>();
  let labelBtn = $state<HTMLButtonElement>();
  /** Sideways nudge that keeps the menu on screen. */
  let shift = $state(0);
  const uid = Math.random().toString(36).slice(2, 8);
  const optId = (i: number) => `ctype-${uid}-${i}`;

  async function show() {
    active = Math.max(0, rows.indexOf(value));
    // Open toward whichever side has room for the whole list, else the roomier side,
    // keeping clear of the top bar and the dock (as the panel itself does).
    const r = trigger.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 80;
    const above = r.top - 72;
    const want = 420;
    up = below < want && above > below;
    room = Math.max(160, Math.min(want, up ? above : below));
    shift = 0;
    open = true;
    await tick();
    if (menu) {
      const m = menu.getBoundingClientRect();
      if (m.left < 12) shift = 12 - m.left;
      else if (m.right > window.innerWidth - 12) shift = window.innerWidth - 12 - m.right;
    }
    // After this press's own focus change (when opened from a pointerdown elsewhere).
    await new Promise((r) => setTimeout(r));
    if (!open) return;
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
    else if (e.key === 'Tab' && !e.shiftKey && labelBtn) labelBtn.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') return close(e.key === 'Escape');
    else return;
    e.preventDefault();
    list?.querySelector(`#${optId(active)}`)?.scrollIntoView({ block: 'nearest' });
  }

  onMount(() => {
    if (startOpen) {
      onopen?.();
      // The press that opened it may end in a click on this trigger; don't let that shut it.
      ignoreClick = true;
      // Until just after the press is let go, however long it's held.
      window.addEventListener('pointerup', () => setTimeout(() => (ignoreClick = false)), { once: true, capture: true });
      show();
    }
  });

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
    aria-label="Connection: {label?.trim() || current?.name || 'no type'}"
    onclick={() => {
      if (ignoreClick) return void (ignoreClick = false);
      if (open) close();
      else show();
    }}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        show();
      }
    }}
  >
    {#if current || label}
      <span class="dot" class:empty={!current}></span>
      <span class="name">{label?.trim() || current?.name}</span>
    {:else}
      <span class="dot empty"></span>
      <span class="name placeholder">Choose a type</span>
    {/if}
    <span class="chev"><Icon name="chevron" size={13} /></span>
  </button>

  {#if open}
    <div
      bind:this={menu}
      class="menu"
      class:up
      style:max-height="{room}px"
      style:--shift="{shift}px"
    >
    <div
      bind:this={list}
      class="list"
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
    {#if onlabel}
      <button
        bind:this={labelBtn}
        class="own-label"
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') close();
          else if (e.key === 'Tab') close(false);
        }}
        onclick={() => {
          close(false);
          onlabel();
        }}>{label?.trim() ? `Edit your label “${label.trim()}”` : 'Use your own words…'}</button
      >
    {/if}
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    display: flex;
    justify-content: center;
  }
  /* The box's type line: its name in its colour, with a chevron. */
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    height: 26px;
    padding: 0 6px 0 8px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--ink);
    font-size: 13px;
    cursor: pointer;
  }
  .trigger:hover,
  .trigger.open {
    background: color-mix(in srgb, var(--c, var(--ink)) 9%, white);
  }
  .trigger .name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trigger.set .name {
    color: color-mix(in srgb, var(--c) 80%, black);
    font-weight: 600;
  }
  .name.placeholder {
    color: var(--muted);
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
    top: calc(100% + 8px);
    left: 50%;
    translate: calc(-50% + var(--shift, 0px)) 0;
    width: 252px;
    display: flex;
    flex-direction: column;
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
    bottom: calc(100% + 8px);
    transform-origin: bottom center;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: scale(0.97) translateY(-3px);
    }
  }
  .own-label {
    flex: none;
    margin-top: 5px;
    padding: 7px 9px 3px;
    border: 0;
    border-top: 1px solid var(--line);
    background: none;
    color: var(--muted);
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .own-label:hover {
    color: var(--ink);
  }
  .list {
    flex: 1 1 auto;
    overflow-y: auto;
    outline: none;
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
