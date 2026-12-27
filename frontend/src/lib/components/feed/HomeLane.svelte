<script lang="ts">
  // One horizontal lane on the Home view: a section header (title + optional
  // action) above a scroll-snapping track of compact tiles. Borrows Readwise's
  // lane structure without its loud cover-art carousels. Desktop gets hover
  // chevrons + edge fades when the track overflows; touch scrolls natively.
  import { onMount, type Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import type { IconName } from '$lib/components/Icon.svelte';
  import HomeLaneCard from './HomeLaneCard.svelte';
  import LaneSortMenu from './LaneSortMenu.svelte';
  import type { LaneSort } from '$lib/utils/laneSort';
  import { preferences } from '$lib/stores/preferences.svelte';
  import type { LaneCardVM } from './homeLane';

  type Action =
    | { kind: 'button'; label: string; icon?: IconName; onClick: () => void }
    | { kind: 'link'; label: string; href: string };

  interface Props {
    title: string;
    icon: IconName;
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
    icon,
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
  // tiles (compact = text-only square; see HomeLaneCard).
  let density = $derived(preferences.cardDensity);

  let track = $state<HTMLDivElement | null>(null);
  let canLeft = $state(false);
  let canRight = $state(false);

  function updateAffordances() {
    const el = track;
    if (!el) return;
    canLeft = el.scrollLeft > 4;
    canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
  }

  function scrollByCards(direction: 1 | -1) {
    const el = track;
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({
      left: direction * Math.round(el.clientWidth * 0.85),
      behavior: reduce ? 'auto' : 'smooth',
    });
  }

  onMount(() => {
    updateAffordances();
    const ro = new ResizeObserver(updateAffordances);
    if (track) ro.observe(track);
    return () => ro.disconnect();
  });

  // When the item set changes — a shuffle re-rolls the lane, or items reorder —
  // snap back to the start so the new set reads as a fresh lane rather than a
  // mid-scroll jump, then re-measure the affordances. Tracks the ordered key
  // signature, not just length: a reshuffle keeps the same count, so length alone
  // wouldn't fire this.
  let itemSignature = $derived(items.map((vm) => vm.key).join('|'));
  $effect(() => {
    itemSignature;
    if (track && resetOnChange) track.scrollLeft = 0;
    requestAnimationFrame(updateAffordances);
  });
</script>

<section class="lane" data-density={density} aria-label={title}>
  <div class="lane-header">
    <h2 class="lane-title">
      <span class="lane-icon"><Icon name={icon} size={16} /></span>
      {title}
    </h2>
    {#if sort}<LaneSortMenu lane={title} {...sort} />{/if}
    {#if action}
      {#if action.kind === 'link'}
        <a class="lane-action" href={action.href}>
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

  <div class="lane-viewport" class:fade-left={canLeft} class:fade-right={canRight}>
    <button
      class="scroll-btn left"
      class:visible={canLeft}
      onclick={() => scrollByCards(-1)}
      aria-label="Scroll {title} left"
      tabindex={canLeft ? 0 : -1}
    >
      <Icon name="chevron-left" size={18} />
    </button>

    <div class="lane-track" bind:this={track} onscroll={updateAffordances}>
      {#if loading}
        {#each Array(4) as _, i (i)}
          <div class="skeleton-card" data-density={density} aria-hidden="true">
            <div class="skeleton-thumb"></div>
            <div class="skeleton-lines">
              <div class="skeleton-line"></div>
              <div class="skeleton-line short"></div>
            </div>
          </div>
        {/each}
      {:else}
        {#each items as vm (vm.key)}
          {#if card}
            {@render card(vm)}
          {:else}
            <HomeLaneCard
              title={vm.title}
              domain={vm.domain}
              image={vm.image}
              faviconUrl={vm.faviconUrl}
              metaLabel={vm.metaLabel}
              progress={vm.progress}
              read={vm.read ?? false}
              opening={vm.opening}
              onOpen={() => onOpen(vm)}
              onHover={() => onHover?.(vm)}
            />
          {/if}
        {/each}
      {/if}
    </div>

    <button
      class="scroll-btn right"
      class:visible={canRight}
      onclick={() => scrollByCards(1)}
      aria-label="Scroll {title} right"
      tabindex={canRight ? 0 : -1}
    >
      <Icon name="chevron-right" size={18} />
    </button>
  </div>
</section>

<style>
  .lane {
    margin-bottom: 1.75rem;
    /* Density tokens for the tiles (read by HomeLaneCard and the skeletons below).
       Base = "cozy"; data-density overrides. They live on the lane, not the page,
       so the lane sizes itself wherever it's used (Home, the Shelf). */
    --lane-card-w: 16.5rem;
    --lane-card-w-m: 9.75rem;
    --lane-thumb: 3.25rem;
    --lane-thumb-h: 5.5rem;
    --lane-pad-x: 0.875rem;
    --lane-pad-t: 0.75rem;
    --lane-pad-b: 0.875rem;
    --lane-gap: 0.75rem;
  }

  /* Compact tiles are text-only squares (HomeLaneCard drops the thumbnail), so they
     need a small square footprint — several across the lane. Thumb vars go unused. */
  .lane[data-density='compact'] {
    --lane-card-w: 9rem;
    --lane-card-w-m: 7.25rem;
    --lane-pad-x: 0.7rem;
    --lane-pad-t: 0.6rem;
    --lane-pad-b: 0.7rem;
    --lane-gap: 0;
  }

  .lane[data-density='comfortable'] {
    --lane-card-w: 19.5rem;
    --lane-card-w-m: 11.5rem;
    --lane-thumb: 4rem;
    --lane-thumb-h: 6.5rem;
    --lane-pad-x: 1.05rem;
    --lane-pad-t: 1rem;
    --lane-pad-b: 1.05rem;
    --lane-gap: 0.95rem;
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
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
  }

  .lane-icon {
    display: inline-flex;
    color: var(--color-text-secondary);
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

  .lane-viewport {
    position: relative;
  }

  /* Edge fades cue that the track keeps going, only on the side that can scroll. */
  .lane-viewport.fade-left .lane-track {
    -webkit-mask-image: linear-gradient(to right, transparent, #000 2.5rem);
    mask-image: linear-gradient(to right, transparent, #000 2.5rem);
  }

  .lane-viewport.fade-right .lane-track {
    -webkit-mask-image: linear-gradient(to left, transparent, #000 2.5rem);
    mask-image: linear-gradient(to left, transparent, #000 2.5rem);
  }

  .lane-viewport.fade-left.fade-right .lane-track {
    -webkit-mask-image: linear-gradient(
      to right,
      transparent,
      #000 2.5rem,
      #000 calc(100% - 2.5rem),
      transparent
    );
    mask-image: linear-gradient(
      to right,
      transparent,
      #000 2.5rem,
      #000 calc(100% - 2.5rem),
      transparent
    );
  }

  .lane-track {
    display: flex;
    gap: 0.75rem;
    overflow-x: auto;
    scroll-snap-type: x proximity;
    scroll-padding-inline: 0.25rem;
    padding: 0.25rem 0.25rem 0.5rem;
    /* Hide the scrollbar — the chevrons + fades carry the affordance. */
    scrollbar-width: none;
  }

  .lane-track::-webkit-scrollbar {
    display: none;
  }

  .scroll-btn {
    position: absolute;
    top: calc(50% - 0.25rem);
    transform: translateY(-50%);
    z-index: 2;
    display: none;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 999px;
    color: var(--color-text);
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    opacity: 0;
    transition: opacity 0.15s ease;
  }

  .scroll-btn.left {
    left: -0.5rem;
  }

  .scroll-btn.right {
    right: -0.5rem;
  }

  /* Chevrons are a desktop pointer affordance; touch users scroll directly. */
  @media (hover: hover) and (pointer: fine) {
    .scroll-btn {
      display: flex;
    }

    .lane-viewport:hover .scroll-btn.visible {
      opacity: 1;
    }

    .scroll-btn:focus-visible {
      opacity: 1;
      outline: 2px solid var(--color-primary);
      outline-offset: 2px;
    }
  }

  /* Skeletons mirror the tile footprint (including the current density) so first
     paint doesn't reflow. Same density variables the real tile reads. */
  .skeleton-card {
    flex-shrink: 0;
    display: flex;
    gap: var(--lane-gap, 0.75rem);
    width: var(--lane-card-w, 16.5rem);
    padding: var(--lane-pad-t, 0.75rem) var(--lane-pad-x, 0.875rem) var(--lane-pad-b, 0.875rem);
    border: 1px solid var(--color-border);
    border-radius: 12px;
  }

  .skeleton-thumb {
    flex-shrink: 0;
    width: var(--lane-thumb, 3.25rem);
    height: var(--lane-thumb, 3.25rem);
    border-radius: 8px;
    background: var(--color-bg-secondary, #f0f0f0);
  }

  /* Compact skeleton mirrors the text-only square tile (no thumb). */
  .skeleton-card[data-density='compact'] {
    flex-direction: column;
    aspect-ratio: 1 / 1;
    gap: 0.4rem;
    padding: var(--lane-pad-t, 0.6rem) var(--lane-pad-x, 0.7rem) var(--lane-pad-b, 0.7rem);
  }

  .skeleton-card[data-density='compact'] .skeleton-thumb {
    display: none;
  }

  .skeleton-lines {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding-top: 0.25rem;
  }

  .skeleton-line {
    height: 0.7rem;
    border-radius: 4px;
    background: var(--color-bg-secondary, #f0f0f0);
  }

  .skeleton-line.short {
    width: 55%;
  }

  /* Match the compact, square mobile tile so loading doesn't reflow. */
  @media (max-width: 640px) {
    .skeleton-card {
      flex-direction: column;
      align-items: stretch;
      width: var(--lane-card-w-m, 9.75rem);
      padding: 0 0 0.7rem;
      gap: 0;
      overflow: hidden;
    }

    .skeleton-thumb {
      width: 100%;
      height: var(--lane-thumb-h, 5.5rem);
      border-radius: 0;
    }

    .skeleton-lines {
      padding: 0.5rem 0.625rem 0;
    }
  }

  .skeleton-thumb,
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
    .skeleton-thumb,
    .skeleton-line {
      animation: none;
    }
  }

  @media (prefers-color-scheme: dark) {
    .skeleton-thumb,
    .skeleton-line {
      background: rgba(255, 255, 255, 0.06);
    }

    .scroll-btn {
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
    }
  }
</style>
