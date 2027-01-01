<script lang="ts">
  // One horizontal lane on the Home view: a section header (title + optional
  // action) above a scroll-snapping track of compact tiles. Borrows Readwise's
  // lane structure without its loud cover-art carousels. Desktop gets hover
  // chevrons + edge fades when the track overflows; touch scrolls natively.
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import type { IconName } from '$lib/components/Icon.svelte';
  import HomeLaneCard from './HomeLaneCard.svelte';
  import LaneTrack from './LaneTrack.svelte';
  import LaneSortMenu from './LaneSortMenu.svelte';
  import type { LaneSort } from '$lib/utils/laneSort';
  import { preferences } from '$lib/stores/preferences.svelte';
  import type { LaneCardVM } from './homeLane';

  type Action =
    | { kind: 'button'; label: string; icon?: IconName; onClick: () => void }
    | { kind: 'link'; label: string; href: string };

  interface Props {
    title: string;
    items: LaneCardVM[];
    action?: Action;
    /** The orders this lane can be put in, for one that can. */
    sort?: { options: readonly LaneSort[]; value: LaneSort; onChange: (sort: LaneSort) => void };
    loading?: boolean;
    onOpen: (vm: LaneCardVM) => void;
    onHover?: (vm: LaneCardVM) => void;
    /** Draws each tile in place of HomeLaneCard, for a lane whose tiles say more
     *  (the Shelf's New connections). The tile owns its own open and hover. */
    card?: Snippet<[LaneCardVM]>;
    /** Snap back to the start when the set changes (a shuffle). Off for a lane
     *  that loses a tile as it's read, so the reader keeps their place. */
    resetOnChange?: boolean;
  }

  let {
    title,
    items,
    action,
    sort,
    loading = false,
    onOpen,
    onHover,
    card,
    resetOnChange = true,
  }: Props = $props();

  // Skeletons mirror the current density so the loading footprint matches the real
  // tiles (HomeLaneCard).
  let density = $derived(preferences.cardDensity);
</script>

<section class="lane" data-density={density} aria-label={title}>
  <div class="lane-header">
    <h2 class="lane-title">
      {title}
    </h2>
    {#if sort}<LaneSortMenu lane={title} {...sort} />{/if}
    {#if action}
      {#if action.kind === 'link'}
        <a class="lane-action" href={action.href} aria-label="{action.label}, {title}">
          {action.label}
          <Icon name="arrow-right" size={13} />
        </a>
      {:else}
        <button class="lane-action" onclick={action.onClick}>
          {#if action.icon}<Icon name={action.icon} size={13} />{/if}
          {action.label}
        </button>
      {/if}
    {/if}
  </div>

  <LaneTrack label={title} signature={items.map((vm) => vm.key).join('|')} {resetOnChange}>
    {#if loading}
      {#each Array(4) as _, i (i)}
        <div class="skeleton-card" aria-hidden="true">
          <div class="skeleton-line"></div>
          <div class="skeleton-line short"></div>
        </div>
      {/each}
    {:else}
      {#each items as vm (vm.key)}
        {#if card}
          {@render card(vm)}
        {:else}
          <HomeLaneCard
            pieceKey={vm.displayItem?.key}
            url={vm.url}
            title={vm.title}
            domain={vm.domain}
            image={vm.image}
            faviconUrl={vm.faviconUrl}
            metaLabel={vm.metaLabel}
            progress={vm.progress}
            read={vm.read ?? false}
            opening={vm.opening}
            rkey={vm.displayItem?.type === 'saved' ? vm.displayItem.item.rkey : undefined}
            onOpen={() => onOpen(vm)}
            onHover={() => onHover?.(vm)}
          />
        {/if}
      {/each}
    {/if}
  </LaneTrack>
</section>

<style>
  .lane {
    margin-bottom: 2.25rem;
    /* The size of the tiles (HomeLaneCard, and the skeletons below), by density. They
       live on the lane, so it sizes itself wherever it's used. */
    --lane-card-w: 14rem;
    --lane-card-h: 17rem;
    --lane-card-w-m: 9.75rem;
  }

  .lane[data-density='compact'] {
    --lane-card-w: 11rem;
    --lane-card-h: 13rem;
    --lane-card-w-m: 7.25rem;
  }

  .lane[data-density='comfortable'] {
    --lane-card-w: 16rem;
    --lane-card-h: 20rem;
    --lane-card-w-m: 11.5rem;
  }

  .lane-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    padding: 0 0.25rem;
    margin-bottom: 0.625rem;
  }

  .lane-title {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
  }

  .lane-action {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
    background: none;
    border: none;
    padding: 0.25rem 0.25rem;
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    text-decoration: none;
    cursor: pointer;
    border-radius: 6px;
    transition: color 0.15s ease;
  }

  @media (hover: hover) {
    .lane-action:hover {
      color: var(--color-primary);
    }
  }

  .lane-action:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  /* Skeletons mirror the tile footprint so first paint doesn't reflow. */
  .skeleton-card {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    gap: 0.5rem;
    width: var(--lane-card-w);
    height: var(--lane-card-h);
    box-sizing: border-box;
    padding: 0.875rem 1rem;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .skeleton-line {
    height: 0.7rem;
    border-radius: 4px;
    background: var(--color-bg-secondary, #f0f0f0);
  }

  .skeleton-line.short {
    width: 55%;
  }

  @media (max-width: 640px) {
    .skeleton-card {
      width: var(--lane-card-w-m);
    }
  }

  .skeleton-line {
    animation: pulse 1.4s ease-in-out infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.45;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton-line {
      animation: none;
    }
  }

  @media (prefers-color-scheme: dark) {
    .skeleton-line {
      background: rgba(255, 255, 255, 0.06);
    }
  }
</style>
