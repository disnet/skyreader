<script lang="ts">
  // A collection as a pile of its covers, with its name and a line under it.
  import type { Snippet } from 'svelte';
  import type { HTMLAnchorAttributes } from 'svelte/elements';
  import { savedCoverUrl } from '$lib/services/api';
  import type { SavedItem } from '$lib/types';
  import { decodeEntities } from '$lib/utils/entities';
  import { pieceKey } from '$lib/utils/sharedCollection';
  import { coverName, pileCovers } from './pile';

  interface Props extends Omit<HTMLAnchorAttributes, 'name' | 'onclick'> {
    name: string;
    items: SavedItem[];
    /** With no covers to show, what's on the one sheet. */
    about?: string | null;
    /** Its covers are moving to or from their places in the page. */
    moving?: boolean;
    onOpen: () => void;
    /** After the name. */
    marks?: Snippet;
    /** Under it. */
    line: Snippet;
  }

  let { name, items, about = null, moving = false, onOpen, marks, line, ...rest }: Props = $props();

  let covers = $derived(pileCovers(items));

  function open(e: MouseEvent) {
    // A new tab or window is the link's own.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen();
  }
</script>

<a class="pile" data-step="" {...rest} onclick={open}>
  <span class="stack" aria-hidden="true">
    {#each covers.toReversed() as save, i (pieceKey(save))}
      {@const picture = savedCoverUrl(save)}
      <span
        class="cover"
        style:--under={covers.length - 1 - i}
        style:view-transition-name={moving ? coverName(pieceKey(save)) : undefined}
      >
        <span class="words">
          {decodeEntities(save.title || '') || save.domain}
          {#if save.description}<em>{decodeEntities(save.description)}</em>{/if}
        </span>
        {#if picture}
          <img
            src={picture}
            alt=""
            loading="lazy"
            draggable="false"
            onerror={(e) => e.currentTarget.remove()}
          />
        {/if}
      </span>
    {:else}
      {#if about}
        <span class="cover"><span class="words">{about}</span></span>
      {:else}
        <span class="cover empty"></span>
      {/if}
    {/each}
  </span>
  <span class="name">
    <span>{name}</span>
    {@render marks?.()}
  </span>
  <span class="count">{@render line()}</span>
</a>

<style>
  .pile {
    display: block;
    color: var(--color-text);
    text-decoration: none;
  }

  .pile:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 6px;
    border-radius: 8px;
  }

  .stack {
    display: block;
    position: relative;
    height: var(--pile-height);
    margin-bottom: 0.8125rem;
  }

  .cover {
    position: absolute;
    inset: 1.375rem 1.625rem 0 0;
    overflow: hidden;
    border-radius: 14px;
    background: var(--ground-card);
    box-shadow: var(--shadow-ground);
    transform: translate(calc(var(--under, 0) * 0.75rem), calc(var(--under, 0) * -0.625rem));
    transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .pile:hover .cover {
    transform: translate(calc(var(--under, 0) * 1.0625rem), calc(var(--under, 0) * -0.8125rem));
  }

  @media (--shell-mobile) {
    .cover {
      inset: 1.125rem 1.25rem 0 0;
    }
  }

  .cover.empty {
    border: 2px dashed color-mix(in srgb, var(--ground-dim) 55%, transparent);
    background: none;
    box-shadow: none;
  }

  .words {
    display: block;
    height: 100%;
    box-sizing: border-box;
    padding: 0.875rem 1rem;
    font-family: var(--font-serif);
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  em {
    display: block;
    margin-top: 0.375rem;
    font-size: var(--text-sm);
    font-style: normal;
    color: var(--ground-dim);
  }

  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--ground-card);
  }

  .name {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-base);
    font-weight: var(--weight-semibold);
  }

  .name > span:first-child,
  .count {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .name > :global(.mark) {
    display: inline-flex;
    flex: none;
    color: var(--ground-dim);
  }

  .count {
    display: block;
    margin-top: 0.0625rem;
    font-size: var(--text-sm);
    color: var(--ground-dim);
  }

  @media (prefers-reduced-motion: reduce) {
    .cover {
      transition: none;
    }
  }
</style>
