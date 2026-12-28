<script lang="ts">
  // What a page of the new desktop design opens with: its name on the ground, as
  // Home has its greeting, and at the right the few things that change how it's
  // shown. It scrolls away with the page.
  import type { Snippet } from 'svelte';

  interface Props {
    title: string;
    /** Straight after the name: a menu of what's rarely wanted. */
    menu?: Snippet;
    /** A quiet line under the name. */
    note?: Snippet;
    children?: Snippet;
  }

  let { title, menu, note, children }: Props = $props();
</script>

<header class="page-title">
  <div class="name">
    <h1 {title}>{title}</h1>
    {@render menu?.()}
  </div>
  {#if children}
    <div class="tools">{@render children()}</div>
  {/if}
  {#if note}
    <div class="note">{@render note()}</div>
  {/if}
</header>

<style>
  .page-title {
    --color-bg-secondary: color-mix(in srgb, var(--ground-card) 60%, var(--ground));
    --color-text-secondary: var(--ground-dim);
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 1rem;
    padding: 0.75rem 1rem;
  }

  .name {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    min-width: 0;
    min-height: 2.25rem;
  }

  h1 {
    margin: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
    letter-spacing: var(--tracking-tight);
    color: var(--color-text);
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .note {
    grid-column: 1 / -1;
  }

  .note > :global(*) {
    margin-bottom: 0;
  }
</style>
