<script lang="ts">
  // What a page of the new design opens with: its name on the ground, as
  // Home has its greeting, and at the right the few things that change how it's
  // shown. It scrolls away with the page.
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';

  interface Props {
    title: string;
    /** Straight after the name: a menu of what's rarely wanted. */
    menu?: Snippet;
    /** A quiet line under the name. */
    note?: Snippet;
    /** The name opens what else this page can show (a phone's Feeds). */
    onopen?: () => void;
    children?: Snippet;
  }

  let { title, menu, note, onopen, children }: Props = $props();
</script>

<header class="page-title">
  <div class="row">
    <div class="name">
      {#if onopen}
        <h1>
          <button type="button" aria-haspopup="dialog" onclick={onopen}>
            <span>{title}</span>
            <Icon name="chevron-down" size={20} />
          </button>
        </h1>
      {:else}
        <h1 {title}>{title}</h1>
      {/if}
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

  h1 button {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    max-width: 100%;
    min-height: 2.75rem;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
  }

  h1 button span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  h1 button :global(.icon) {
    flex: none;
    color: var(--ground-dim);
  }

  h1 button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 8px;
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .note > :global(*) {
    margin-bottom: 0;
  }

  /* A phone: the name is large and has the first row with the buttons at its end
     (PlacesEnd); the rest is under it. */
  @media (--shell-mobile) {
    .row {
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
    }

    .name {
      flex: 1 0 100%;
      min-height: 2.875rem;
      padding-right: var(--places-end-width);
    }

    h1 {
      font-size: var(--phone-title);
      font-weight: var(--weight-bold);
    }

    /* Two lines rather than cut short; a feed's is cut, beside its chevron. */
    h1[title] {
      white-space: normal;
    }

    .tools {
      flex: 1;
      flex-wrap: wrap;
      justify-content: space-between;
    }
  }
</style>
