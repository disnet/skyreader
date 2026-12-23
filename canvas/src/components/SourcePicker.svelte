<script module lang="ts">
  import type { IconName } from './Icon.svelte';

  export interface PickerOption<T extends string> {
    id: T;
    label: string;
    icon: IconName;
    /** The icon's colour in the menu; muted without one. */
    color?: string;
  }
</script>

<script lang="ts" generics="T extends string">
  import Icon from './Icon.svelte';

  let {
    value,
    checked,
    label,
    icon,
    name = 'Show',
    marked = false,
    groups,
    onpick,
  }: {
    /** The option chosen, when one is. */
    value?: T;
    /** The options that are on, when several can be: picking one switches it and leaves the menu open. */
    checked?: T[];
    /** What the trigger says; defaults to the current option's label. */
    label?: string;
    /** The trigger's icon; defaults to the current option's. */
    icon?: IconName;
    /** What the menu is for, for screen readers. */
    name?: string;
    /** Draw the trigger as changed from its default. */
    marked?: boolean;
    groups: { label: string; options: PickerOption<T>[] }[];
    onpick: (id: T) => void;
  } = $props();

  let open = $state(false);
  const uid = $props.id();
  let root = $state<HTMLElement>();
  let button = $state<HTMLButtonElement>();
  let menu = $state<HTMLElement>();
  /** Where the menu sits, in window coordinates. */
  let at = $state({ left: 0, top: 0, maxHeight: 0 });

  const current = $derived(groups.flatMap((g) => g.options).find((o) => o.id === value));

  const isOn = (id: T) => (checked ? checked.includes(id) : id === value);

  function items() {
    return [...(menu?.querySelectorAll<HTMLButtonElement>('.menu-item') ?? [])];
  }

  /** The menu's width, in px. */
  const WIDTH = 240;

  function show() {
    const r = button?.getBoundingClientRect();
    if (r) at = { left: Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8)), top: r.bottom + 6, maxHeight: Math.max(160, window.innerHeight - r.bottom - 18) };
    open = true;
    // Focus the current choice once the menu is drawn, so the arrow keys start from it.
    queueMicrotask(() => (items().find((b) => b.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus());
  }

  function close(refocus: boolean) {
    open = false;
    if (refocus) button?.focus();
  }

  function pick(id: T) {
    onpick(id);
    if (!checked) close(true);
  }

  function onMenuKey(e: KeyboardEvent) {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      all[(at + step + all.length) % all.length]?.focus();
    } else if (e.key === 'Home') all[0]?.focus();
    else if (e.key === 'End') all[all.length - 1]?.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') close(true);
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type to jump: the next option starting with that letter.
      const k = e.key.toLowerCase();
      const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((b) => b.textContent?.trim().toLowerCase().startsWith(k));
      next?.focus();
    } else if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.key !== 'Enter' && e.key !== ' ') e.preventDefault();
    // Keep every key the menu handles away from the app's shortcuts (L closes the library, N makes a note…).
    e.stopPropagation();
  }

  function onWindowDown(e: PointerEvent) {
    const t = e.target as Node;
    if (open && !root?.contains(t) && !menu?.contains(t)) close(false);
  }

  /**
   * Draw the menu at the end of <body>: the library panel clips what overflows
   * it, and its backdrop blur would pin a fixed menu to the panel, not the window.
   */
  function portal(node: HTMLElement) {
    document.body.appendChild(node);
    return { destroy: () => node.remove() };
  }
</script>

<svelte:window onpointerdowncapture={onWindowDown} onresize={() => open && close(false)} />

<div class="picker" bind:this={root}>
  <button
    bind:this={button}
    class="trigger"
    class:marked
    aria-haspopup="menu"
    aria-expanded={open}
    title="Choose what to show"
    aria-label="{name}: {label ?? current?.label ?? ''}"
    onclick={() => (open ? close(false) : show())}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' && !open) {
        e.preventDefault();
        show();
      }
    }}
  >
    {#if icon ?? current}<Icon name={(icon ?? current?.icon)!} size={15} />{/if}
    <span class="label">{label ?? current?.label ?? 'Show'}</span>
    <Icon name="chevron" size={14} />
  </button>
  {#if open}
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div
      class="menu"
      role="menu"
      aria-label={name}
      tabindex="-1"
      style:left="{at.left}px"
      style:width="{WIDTH}px"
      style:top="{at.top}px"
      style:max-height="{at.maxHeight}px"
      bind:this={menu}
      use:portal
      onkeydown={onMenuKey}
    >
      {#each groups as g, gi (g.label)}
        {#if gi > 0}<div class="menu-sep" role="separator"></div>{/if}
        <div role="group" aria-labelledby="{uid}-{gi}">
          <div class="menu-label" id="{uid}-{gi}">{g.label}</div>
          {#each g.options as o (o.id)}
            <button
              role={checked ? 'menuitemcheckbox' : 'menuitemradio'}
              aria-checked={isOn(o.id)}
              class="menu-item"
              class:current={!checked && isOn(o.id)}
              class:off={checked && !isOn(o.id)}
              style:--icon={o.color}
              onclick={() => pick(o.id)}
            >
              <Icon name={o.icon} size={15} />
              <span class="grow">{o.label}</span>
              {#if isOn(o.id)}<Icon name="check" size={14} />{/if}
            </button>
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    flex: none;
    max-width: 48%;
    display: flex;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    min-width: 0;
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    color: var(--ink);
    padding: 0 8px 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--hover);
    cursor: pointer;
  }
  .trigger:hover,
  .trigger[aria-expanded='true'] {
    border-color: var(--line-strong);
  }
  .trigger.marked {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .trigger:focus-visible {
    outline: none;
    border-color: var(--accent);
  }
  .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trigger :global(svg:last-child) {
    color: var(--muted);
  }
  .menu {
    position: fixed;
    overflow-y: auto;
  }
  .menu-item.current {
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-weight: 600;
  }
  .menu-item :global(svg) {
    color: var(--muted);
  }
  .menu-item > :global(svg:first-child) {
    color: var(--icon, var(--muted));
  }
  .menu-item.off {
    color: var(--ink-soft);
  }
  .menu-item.off > :global(svg:first-child) {
    color: var(--muted);
  }
  .menu-item.current > :global(svg) {
    color: inherit;
  }
  .grow {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
