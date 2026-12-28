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
  <div class="row">
    <div class="name">
      <h1 {title}>{title}</h1>
      {@render menu?.()}
    </div>
    {#if children}
      <div class="tools">{@render children()}</div>
    {/if}
  </div>
  {#if note}
    <div class="note">{@render note()}</div>
  {/if}
</header>

<style>
  .page-title {
    --color-bg-secondary: color-mix(in srgb, var(--ground-card) 60%, var(--ground));
    --color-text-secondary: var(--ground-dim);
    padding: 0.75rem 1rem;
  }

  /* What's in it is measured by the room it has, which the rail's width sets as
     much as the window's. Its menus open over the page. */
  .row {
    container: page-title / inline-size;
    position: relative;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 1rem;
  }

  .name {
    flex: 1;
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

  .note > :global(*) {
    margin-bottom: 0;
  }
</style>
