<script lang="ts">
  // The Shelf's two sides, in the new design: its collections and the reader's
  // highlights. Each is a page of its own; beside a page being read they're one list.
  import type { ShelfSide } from '$lib/stores/beside.svelte';
  import { SHELF_PATH } from '$lib/utils/viewNav';

  const SIDES: { side: ShelfSide; label: string; href: string }[] = [
    { side: 'collections', label: 'Collections', href: SHELF_PATH },
    { side: 'highlights', label: 'Highlights', href: '/highlights' },
  ];

  interface Props {
    side: ShelfSide;
    /** Show it here instead of going to its page. */
    onchoose?: (side: ShelfSide) => void;
  }

  let { side, onchoose }: Props = $props();

  function choose(e: MouseEvent, to: ShelfSide) {
    if (!onchoose || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onchoose(to);
  }
</script>

<nav class="shelf-switch" aria-label="On your Shelf">
  {#each SIDES as option (option.side)}
    <a
      href={option.href}
      aria-current={option.side === side ? 'page' : undefined}
      onclick={(e) => choose(e, option.side)}>{option.label}</a
    >
  {/each}
</nav>

<style>
  /* As ViewSwitch. */
  .shelf-switch {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--ground-dim) 14%, transparent);
  }

  a {
    flex: 1;
    padding: 0.375rem 0.875rem;
    border-radius: 999px;
    color: var(--ground-dim);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    line-height: 1.25;
    text-align: center;
    text-decoration: none;
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  a:hover {
    color: var(--color-text);
  }

  a[aria-current] {
    background: var(--ground-card);
    color: var(--color-text);
    box-shadow: 0 1px 2px rgba(15, 31, 46, 0.14);
  }

  /* In the dark a card is near the track's own tone. */
  @media (prefers-color-scheme: dark) {
    a[aria-current] {
      background: color-mix(in srgb, var(--ground-dim) 32%, var(--ground));
    }
  }

  a:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  /* All the way across a phone, and tall enough for a thumb. */
  @media (--shell-mobile) {
    .shelf-switch {
      flex: 1 0 100%;
    }

    a {
      padding-block: 0.625rem;
    }
  }
</style>
