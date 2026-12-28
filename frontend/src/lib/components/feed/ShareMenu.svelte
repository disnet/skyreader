<script lang="ts" module>
  export interface ShareMenuItem {
    label: string;
    /** A quiet second line saying where it goes. */
    hint?: string;
    icon: IconName;
    /** Lit: already done here (e.g. shared to the linkblog). */
    active?: boolean;
    danger?: boolean;
    /** Starts a new group: a rule above it. */
    rule?: boolean;
    /** Stays up when chosen (Delete, which asks again). */
    keepOpen?: boolean;
    onclick?: () => void;
    /** Opens these in the menu's place instead (e.g. Ask another agent). */
    submenu?: ShareMenuItem[];
  }
</script>

<script lang="ts">
  // The reader's Share button opens this: the places a piece can go from here
  // (your linkblog, Bluesky, its public discussion page). So does ⋯ in the new
  // desktop design, for everything the short row leaves out. Non-modal, like the
  // Save panel: a click outside, a scroll gesture or Escape puts it away.
  // It hangs under the button. (On a phone the reader's own are on its ground.)
  import { onMount, tick, type Snippet } from 'svelte';
  import { outsideDismiss } from '$lib/utils/outsideDismiss';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';

  interface Props {
    items: ShareMenuItem[];
    anchorEl: HTMLElement | null | undefined;
    onClose: () => void;
    label?: string;
    /** Over the items, but not in a submenu. */
    header?: Snippet;
    /** Line its right edge up with the button's, not its left. */
    alignEnd?: boolean;
    /** Nothing behind it hears a letter pressed in it, as over the reader. */
    keepKeys?: boolean;
  }

  let {
    items,
    anchorEl,
    onClose,
    label = 'Share',
    header,
    alignEnd = false,
    keepKeys = false,
  }: Props = $props();

  let menuEl = $state<HTMLDivElement | null>(null);
  // Submenus opened from the items, by label, each shown in the menu's place.
  let path = $state<string[]>([]);
  let shown = $derived(
    path.reduce((list, at) => list.find((i) => i.label === at)?.submenu ?? [], items)
  );

  function close(refocus = false) {
    onClose();
    if (refocus) anchorEl?.focus();
  }

  const dismiss = outsideDismiss(
    () => [menuEl, anchorEl],
    () => close()
  );

  function position() {
    if (!anchorEl || !menuEl) return;
    const rect = anchorEl.getBoundingClientRect();
    // Its button scrolled out of view (a feed card's): nothing left to hang from.
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      close();
      return;
    }
    const gap = 8;
    const width = menuEl.offsetWidth;
    const height = menuEl.offsetHeight;
    // Left edge under the button's, kept on screen.
    const from = alignEnd ? rect.right - width : rect.left;
    const left = Math.min(Math.max(gap, from), window.innerWidth - width - gap);
    // A button low on the screen (a feed card's action bar) opens it upward
    // instead, when there's room there and not below.
    const fitsBelow = rect.bottom + gap + height <= window.innerHeight - gap;
    const fitsAbove = rect.top - gap - height >= gap;
    menuEl.style.top = `${!fitsBelow && fitsAbove ? rect.top - gap - height : rect.bottom + gap}px`;
    menuEl.style.maxHeight =
      !fitsBelow && fitsAbove ? '' : `calc(100vh - ${rect.bottom + 2 * gap}px)`;
    menuEl.style.left = `${Math.max(gap, left)}px`;
  }

  function itemButtons(): HTMLButtonElement[] {
    return Array.from(menuEl?.querySelectorAll<HTMLButtonElement>('.share-item') ?? []);
  }

  /** Out of a submenu, to the item it came from. */
  function stepBack() {
    const from = path.at(-1);
    path = path.slice(0, -1);
    void tick().then(() => {
      position();
      const at = shown.findIndex((i) => i.label === from);
      menuEl
        ?.querySelectorAll<HTMLButtonElement>('.share-item:not(.back)')
        [at]?.focus({ preventScroll: true });
    });
  }

  function onKeydown(e: KeyboardEvent) {
    if (keepKeys && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
    const inHeader = (e.target as HTMLElement).closest('.share-header');
    // In a submenu, Escape and ← step back out to the menu it came from.
    if (path.length && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      e.stopPropagation();
      stepBack();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
      return;
    }
    if (inHeader || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const buttons = itemButtons();
    if (buttons.length === 0) return;
    e.preventDefault();
    // The menu's keys: not the page's (an expanded feed card steps paragraphs).
    e.stopPropagation();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = e.key === 'ArrowDown' ? 1 : -1;
    const next = at === -1 ? 0 : (at + step + buttons.length) % buttons.length;
    buttons[next].focus();
  }

  function choose(item: ShareMenuItem) {
    if (item.submenu) {
      path = [...path, item.label];
      // Same anchor, new height: settle it again and keep the keys in the menu.
      void tick().then(() => {
        position();
        itemButtons()[path.length ? 1 : 0]?.focus({ preventScroll: true });
      });
      return;
    }
    if (!item.keepOpen) onClose();
    item.onclick?.();
  }

  onMount(() => {
    position();
    void tick().then(() => itemButtons()[0]?.focus({ preventScroll: true }));
    const stopDismiss = dismiss.listen();
    window.addEventListener('resize', position);
    // A non-gesture scroll (keys, the page reflowing) moves an in-page anchor
    // like a feed card's button: follow it.
    document.addEventListener('scroll', position, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', position, true);
      stopDismiss();
      window.removeEventListener('resize', position);
    };
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="share-menu" bind:this={menuEl} onkeydown={onKeydown} onfocusout={dismiss.onFocusOut}>
  {#if header && !path.length}
    <div class="share-header">{@render header()}</div>
  {/if}
  <div role="menu" aria-label={path.at(-1) ?? label}>
    {#if path.length}
      <button class="share-item back" role="menuitem" onclick={stepBack}>
        <span class="share-icon"><Icon name="chevron-left" size={18} /></span>
        <span class="share-label">{path.at(-1)}</span>
      </button>
    {/if}
    {#each shown as item, i (i)}
      {#if item.rule && i > 0}<div class="share-rule" role="separator"></div>{/if}
      <button
        class="share-item"
        class:active={item.active}
        class:danger={item.danger}
        role="menuitem"
        aria-haspopup={item.submenu ? 'menu' : undefined}
        onclick={() => choose(item)}
      >
        <span class="share-icon"><Icon name={item.icon} size={18} /></span>
        <span class="share-text">
          <span class="share-label">{item.label}</span>
          {#if item.hint}<span class="share-hint">{item.hint}</span>{/if}
        </span>
        {#if item.submenu}
          <span class="share-more" aria-hidden="true"><Icon name="chevron-right" size={16} /></span>
        {/if}
      </button>
    {/each}
  </div>
</div>

<style>
  .share-menu {
    position: fixed;
    z-index: 1000;
    width: max-content;
    min-width: 220px;
    max-width: min(320px, calc(100vw - 16px));
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.25rem;
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
    border-radius: 10px;
    /* Floating over the page: the one place a shadow belongs. */
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  }

  .share-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.5rem 0.625rem;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    text-align: left;
    cursor: pointer;
  }

  .share-item:hover,
  .share-item:focus-visible {
    background: var(--color-bg-secondary);
    outline: none;
  }

  .share-icon {
    display: flex;
    flex-shrink: 0;
    color: var(--color-text-secondary);
  }

  .share-item.active .share-icon {
    color: var(--color-primary);
  }

  .share-item.danger,
  .share-item.danger .share-icon {
    color: var(--color-error);
  }

  .share-header,
  .share-item.back {
    margin-bottom: 0.25rem;
    border-bottom: 1px solid var(--color-border);
  }

  .share-item.back {
    border-radius: 6px 6px 0 0;
    font-weight: var(--weight-semibold);
  }

  .share-rule {
    margin: 0.25rem 0.375rem;
    border-top: 1px solid var(--color-border);
  }

  .share-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .share-more {
    display: flex;
    margin-left: auto;
    padding-left: 0.5rem;
    color: var(--color-text-secondary);
  }

  .share-hint {
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  @media (hover: none) and (pointer: coarse) {
    .share-item {
      min-height: 48px;
    }
  }
</style>
