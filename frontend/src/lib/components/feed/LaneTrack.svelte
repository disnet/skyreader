<script lang="ts">
  // A sideways-scrolling row: hidden scrollbar, edges that fade where there's
  // more, and hover chevrons for a mouse. Home's lanes and its Desk are in one.
  import { onMount, type Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';

  interface Props {
    /** What's in it, for the chevrons' names. */
    label: string;
    /** The ordered set of what's in it: a change is measured again. */
    signature: string;
    /** Snap back to the start when the set changes. */
    resetOnChange?: boolean;
    children: Snippet;
  }

  let { label, signature, resetOnChange = true, children }: Props = $props();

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
  $effect(() => {
    void signature;
    if (track && resetOnChange) track.scrollLeft = 0;
    requestAnimationFrame(updateAffordances);
  });
</script>

<div class="lane-viewport" class:fade-left={canLeft} class:fade-right={canRight}>
  <button
    class="scroll-btn left"
    class:visible={canLeft}
    onclick={() => scrollByCards(-1)}
    aria-label="Scroll {label} left"
    tabindex={canLeft ? 0 : -1}
  >
    <Icon name="chevron-left" size={18} />
  </button>

  <div class="lane-track" bind:this={track} onscroll={updateAffordances}>
    {@render children()}
  </div>

  <button
    class="scroll-btn right"
    class:visible={canRight}
    onclick={() => scrollByCards(1)}
    aria-label="Scroll {label} right"
    tabindex={canRight ? 0 : -1}
  >
    <Icon name="chevron-right" size={18} />
  </button>
</div>

<style>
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

  /* Room for the shadows of what lies on the new design's ground. */
  :global(html.new-design .lies-on-ground) .lane-track {
    gap: 1rem;
    margin: -0.25rem -0.5rem -1.25rem;
    padding: 0.5rem 0.75rem 1.75rem;
    scroll-padding-inline: 0.75rem;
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

  @media (prefers-color-scheme: dark) {
    .scroll-btn {
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
    }
  }
</style>
