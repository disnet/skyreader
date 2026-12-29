<script lang="ts">
  import { onMount, onDestroy, type Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { appScrollElement } from '$lib/utils/appScroll';

  interface MenuItem {
    label: string;
    /** A quiet second line saying what it is or does. */
    hint?: string;
    icon?: string;
    variant?: 'default' | 'danger';
    active?: boolean;
    /** Listed, so the others keep their places, but does nothing now. */
    disabled?: boolean;
    keepOpen?: boolean;
    /** Groups consecutive items under a quiet heading (e.g. "Queue", "Shelf"); a
     *  rule separates the group from the ungrouped items after it. */
    section?: string;
    onclick: () => void;
  }

  interface Props {
    items: MenuItem[];
    open?: boolean;
    /** What a screen reader calls the button. */
    label?: string;
    /** What the button shows, in place of the three dots; the caller styles it. */
    trigger?: Snippet;
  }

  let { items, open = $bindable(false), label, trigger }: Props = $props();

  let menuRef: HTMLDivElement | null = $state(null);
  let buttonRef: HTMLButtonElement | null = $state(null);
  let menuPosition = $state<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    maxHeight?: number;
  }>({});

  function updateMenuPosition() {
    if (!buttonRef || !menuRef) return;

    const buttonRect = buttonRef.getBoundingClientRect();
    const menuRect = menuRef.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    const position: typeof menuPosition = {};

    // Vertical positioning: prefer below the button, but flip above if it would overflow
    const menuHeight = menuRef.scrollHeight;
    const spaceBelow = viewportHeight - buttonRect.bottom - 4;
    // The pane the page scrolls in cuts off what goes over its top.
    const paneTop = appScrollElement()?.getBoundingClientRect().top ?? 0;
    const spaceAbove = buttonRect.top - Math.max(0, paneTop) - 4;

    if (menuHeight > spaceBelow && spaceAbove > spaceBelow) {
      // Position above the button
      position.bottom = buttonRef.offsetHeight + 4;
      position.maxHeight = spaceAbove - 8;
    } else {
      // Position below the button (default)
      position.top = buttonRef.offsetHeight + 4;
      position.maxHeight = spaceBelow - 8;
    }

    // Horizontal positioning: left-align menu with button by default
    // The menu is absolutely positioned relative to .popover-menu
    const menuWidth = menuRect.width;

    // Left-align with the button, or right-align if that would run off the right
    // edge, then clamp into the viewport so the menu stays reachable even when
    // the button itself sits at or past an edge.
    let viewportLeft =
      buttonRect.left + menuWidth > viewportWidth - 8
        ? buttonRect.right - menuWidth
        : buttonRect.left;
    viewportLeft = Math.max(8, Math.min(viewportLeft, viewportWidth - 8 - menuWidth));
    position.left = viewportLeft - buttonRect.left;

    menuPosition = position;
  }

  // Reposition whenever the menu opens (handles both toggle clicks and external open),
  // or its items change while it's open: one that stays open may have moved.
  $effect(() => {
    if (open && menuRef) {
      void items;
      requestAnimationFrame(() => {
        updateMenuPosition();
      });
    }
  });

  function toggle(e: MouseEvent) {
    e.stopPropagation();
    open = !open;
  }

  function handleItemClick(item: MenuItem, e: MouseEvent) {
    e.stopPropagation();
    if (item.disabled) return;
    if (!item.keepOpen) {
      open = false;
    }
    item.onclick();
  }

  function handleClickOutside(e: MouseEvent) {
    if (
      open &&
      menuRef &&
      buttonRef &&
      !menuRef.contains(e.target as Node) &&
      !buttonRef.contains(e.target as Node)
    ) {
      open = false;
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      // Claimed, so what's behind (a selection, a reader) stays.
      e.preventDefault();
      open = false;
      buttonRef?.focus();
    }
  }

  onMount(() => {
    // Before the click is handled: another menu's button keeps its click to itself.
    document.addEventListener('click', handleClickOutside, true);
    document.addEventListener('keydown', handleKeydown);
  });

  onDestroy(() => {
    document.removeEventListener('click', handleClickOutside, true);
    document.removeEventListener('keydown', handleKeydown);
  });
</script>

<!-- Menu closes on click outside or item selection, not on mouse leave -->
<div class="popover-menu" role="group">
  <button
    bind:this={buttonRef}
    class:menu-trigger={!trigger}
    onclick={toggle}
    aria-label={label}
    aria-haspopup="true"
    aria-expanded={open}
  >
    {#if trigger}{@render trigger()}{:else}<span class="dots">⋯</span>{/if}
  </button>

  {#if open}
    <div
      bind:this={menuRef}
      class="menu-dropdown"
      role="menu"
      style="{menuPosition.top !== undefined
        ? `top: ${menuPosition.top}px;`
        : ''} {menuPosition.bottom !== undefined
        ? `bottom: ${menuPosition.bottom}px;`
        : ''} {menuPosition.left !== undefined
        ? `left: ${menuPosition.left}px;`
        : ''} {menuPosition.right !== undefined
        ? `right: ${menuPosition.right}px;`
        : ''} {menuPosition.maxHeight !== undefined
        ? `max-height: ${menuPosition.maxHeight}px;`
        : ''}"
    >
      {#each items as item, i}
        {@const prev = items[i - 1]}
        {#if item.section && item.section !== prev?.section}
          <div class="menu-section" role="presentation">{item.section}</div>
        {:else if !item.section && prev?.section}
          <div class="menu-rule" role="separator"></div>
        {/if}
        <button
          class="menu-item"
          class:danger={item.variant === 'danger'}
          class:active={item.active}
          aria-current={item.active || undefined}
          aria-disabled={item.disabled}
          onclick={(e) => handleItemClick(item, e)}
          role="menuitem"
        >
          {#if item.icon}
            <span class="item-icon"><Icon name={item.icon as any} size={16} /></span>
          {/if}
          {#if item.hint}
            <span class="item-text">{item.label}<span class="item-hint">{item.hint}</span></span>
          {:else}
            {item.label}
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .popover-menu {
    position: relative;
    display: inline-block;
  }

  .menu-trigger {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    background: transparent;
    border-radius: 6px;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background-color 0.2s,
      color 0.2s;
  }

  .menu-trigger:hover {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .dots {
    font-size: var(--text-2xl);
    line-height: var(--leading-none);
  }

  .menu-dropdown {
    position: absolute;
    /* Size to the labels, not the 32px trigger wrapper it's positioned in,
       which otherwise squeezes it to min-width and wraps every label. */
    width: max-content;
    min-width: 140px;
    max-width: calc(100vw - 16px);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    z-index: 9999;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .menu-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    width: 100%;
    padding: 0.625rem 0.875rem;
    border: none;
    background: transparent;
    color: var(--color-text);
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .menu-item:hover {
    background: var(--color-bg-secondary);
  }

  .menu-item[aria-disabled='true'] {
    opacity: 0.45;
    cursor: default;
  }

  .menu-item.active {
    color: var(--color-primary, #0066cc);
  }

  .menu-item.danger {
    color: var(--color-error);
  }

  .menu-item.danger:hover {
    background: rgba(244, 67, 54, 0.1);
  }

  .menu-section {
    padding: 0.5rem 0.875rem 0.125rem;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .menu-section:not(:first-child) {
    margin-top: 0.25rem;
    border-top: 1px solid var(--color-border);
  }

  .menu-rule {
    margin: 0.25rem 0;
    border-top: 1px solid var(--color-border);
  }

  .item-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .item-hint {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .item-icon {
    display: flex;
    align-items: center;
  }
</style>
