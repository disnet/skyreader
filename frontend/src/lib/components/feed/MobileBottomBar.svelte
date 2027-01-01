<script lang="ts">
  // The bar at the bottom of a phone's page: the places in a pill, with search beside
  // it. The rest is at the top right (PlacesEnd) and beside the page's name.
  import { page } from '$app/stores';
  import Icon from '$lib/components/Icon.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { useNewInFeeds } from '$lib/hooks/useNewInFeeds.svelte';
  import { PLACES, placeFor } from '$lib/utils/places';
  import { bottomBarInset } from '$lib/stores/bottomBarInset.svelte';

  interface Props {
    controlsVisible: boolean;
    onScrollToTop: () => void;
  }

  let { controlsVisible, onScrollToTop }: Props = $props();

  let current = $derived(placeFor($page.url));
  const feeds = useNewInFeeds(
    () => $page.url,
    () => current !== 'feeds'
  );

  /** The place you're at already goes back to its top. */
  function goTo(e: MouseEvent, href: string) {
    if ($page.url.pathname + $page.url.search !== href) return;
    e.preventDefault();
    onScrollToTop();
  }

  // While the bar is up it owns the bottom edge, so anything else anchored there
  // (the share composer's minibar) stacks above it instead of sharing the strip.
  // Claimed by measured height — it includes the safe-area inset the bar absorbs.
  let barHeight = $state(0);

  $effect(() => {
    if (!controlsVisible || barHeight === 0) return;
    return bottomBarInset.claim(barHeight);
  });
</script>

<div class="mobile-bottom-bar" class:hidden={!controlsVisible} bind:clientHeight={barHeight}>
  <nav class="places" aria-label="Places">
    {#each PLACES as { place, label, href, icon } (place)}
      <a
        {href}
        class:lit={toastStore.hangsFrom === place}
        data-place={place}
        aria-current={current === place ? 'page' : undefined}
        onclick={(e) => goTo(e, href)}
      >
        <Icon name={icon} size={20} />
        {label}
        {#if place === 'feeds' && feeds.isNew}
          <span class="new-dot" role="img" aria-label="New since your last visit"></span>
        {/if}
      </a>
    {/each}
  </nav>
  <button
    class="search"
    aria-label="Search"
    aria-haspopup="dialog"
    onclick={() => searchStore.open()}
  >
    <Icon name="search" size={22} />
  </button>
</div>
<div class="screen-edge" aria-hidden="true"></div>

<style>
  /* A pill over the page, which shows on either side of it. */
  .mobile-bottom-bar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    justify-content: center;
    gap: 0.625rem;
    padding: 0 0.75rem calc(0.5rem + env(safe-area-inset-bottom, 0px));
    pointer-events: none;
    z-index: 10;
    transition: transform 0.25s ease;
  }

  .places {
    display: flex;
    flex: 0 1 22rem;
    min-width: 0;
    height: 3.625rem;
    padding: 4px;
    border-radius: 999px;
    background: var(--ground-card);
    box-shadow:
      0 8px 28px rgba(15, 31, 46, 0.18),
      0 0 0 1px color-mix(in srgb, var(--ground-dim) 25%, transparent);
    pointer-events: auto;
  }

  /* The same height as the pill, and what the search field grows out of (SearchOverlay). */
  .search {
    display: grid;
    flex: none;
    place-items: center;
    width: 3.625rem;
    height: 3.625rem;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: var(--ground-card);
    box-shadow:
      0 8px 28px rgba(15, 31, 46, 0.18),
      0 0 0 1px color-mix(in srgb, var(--ground-dim) 25%, transparent);
    color: var(--color-text);
    pointer-events: auto;
    -webkit-tap-highlight-color: transparent;
  }

  .search:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .hidden .search,
  .hidden .places {
    pointer-events: none;
  }

  .places a {
    position: relative;
    flex: 1 1 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-width: 0;
    padding: 0.375rem 0 0.3125rem;
    border-radius: 999px;
    color: var(--color-text);
    font-size: var(--text-2xs);
    font-weight: var(--weight-medium);
    line-height: 1.3;
    text-decoration: none;
    -webkit-tap-highlight-color: transparent;
  }

  .places a[aria-current='page'] {
    background: var(--color-sidebar-active);
    color: var(--color-primary);
  }

  /* A message hangs from it (Toast). */
  .places a.lit {
    color: var(--color-primary);
  }

  .places a:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .new-dot {
    position: absolute;
    top: 0.375rem;
    left: calc(50% + 0.625rem);
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-primary);
  }

  /* Slides fully clear rather than fading in place, so nothing ghosts over the list. */
  .mobile-bottom-bar.hidden {
    transform: translateY(100%);
  }

  @media (prefers-reduced-motion: reduce) {
    .mobile-bottom-bar {
      transition: none;
    }
  }

  /* Only show on mobile */
  @media (--shell-framed) {
    .mobile-bottom-bar {
      display: none;
    }
  }
</style>
