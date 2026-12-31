<script lang="ts">
  // The new design's top bar in a wide window: the reader's places in a pill, and
  // what else the sidebar held at the right (PlacesEnd). Channels and sources are
  // across the top of Feeds (feed/FeedTabs). On a phone the pill is at the bottom
  // (feed/MobileBottomBar).
  import { page } from '$app/stores';
  import Icon from './Icon.svelte';
  import PlacesEnd from './PlacesEnd.svelte';
  import { besideStore } from '$lib/stores/beside.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { useNewInFeeds } from '$lib/hooks/useNewInFeeds.svelte';
  import { PLACES, placeFor, type Place } from '$lib/utils/newDesign';

  let current = $derived(placeFor($page.url));
  const feeds = useNewInFeeds(
    () => $page.url,
    () => current !== 'feeds'
  );

  // While reading, a place opens beside the page instead of in its stead.
  function goBeside(e: MouseEvent, place: Place) {
    if (!besideStore.offered || place === 'home') return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    besideStore.toggle(place);
  }
</script>

<header class="places-bar">
  <nav class="places" aria-label="Places">
    {#each PLACES as { place, label, href, icon, key } (place)}
      {@const besides = besideStore.offered && place !== 'home'}
      <a
        class="place"
        class:lit={toastStore.hangsFrom === place}
        data-place={place}
        {href}
        aria-current={current === place && !(besideStore.offered && besideStore.place)
          ? 'page'
          : undefined}
        aria-expanded={besides ? besideStore.place === place : undefined}
        title={besides ? `${label} beside your page` : undefined}
        onclick={(e) => goBeside(e, place)}
      >
        <span class="place-icon"><Icon name={icon} size={17} /></span>
        {label}
        {#if keyboardStore.awaitingPlace}
          <kbd aria-hidden="true">{key.toUpperCase()}</kbd>
        {/if}
        {#if place === 'feeds' && feeds.isNew}
          <span
            class="new-dot"
            role="img"
            aria-label="New since your last visit"
            title="New since your last visit"
          ></span>
        {/if}
      </a>
    {/each}
    <button
      class="place"
      aria-haspopup="dialog"
      aria-expanded={searchStore.isOpen}
      onclick={() => searchStore.open()}
    >
      <span class="place-icon"><Icon name="search" size={17} /></span>
      Search
    </button>
  </nav>

  <div class="end"><PlacesEnd /></div>
</header>

<style>
  .places-bar {
    display: grid;
    /* The pill scrolls sideways before it reaches the buttons beside it. */
    grid-template-columns: minmax(0, 1fr) minmax(0, auto) minmax(max-content, 1fr);
    align-items: center;
    height: var(--places-bar-height);
    padding: 0 0.5rem;
  }

  .places {
    grid-column: 2;
    display: flex;
    gap: 2px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 4px;
    border-radius: 999px;
    background: var(--ground-card);
    /* The line keeps it apart from cards passing under it, in the dark too. */
    box-shadow:
      var(--shadow-ground),
      0 0 0 1px color-mix(in srgb, var(--ground-dim) 25%, transparent);
    pointer-events: auto;
  }

  .place {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.4375rem 0.875rem;
    border: none;
    border-radius: 999px;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    white-space: nowrap;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .place[aria-current='page'],
  .place[aria-expanded='true'] {
    background: var(--color-sidebar-active);
    color: var(--color-primary);
  }

  /* A message hangs from it (Toast). */
  .place.lit {
    color: var(--color-primary);
  }

  .place-icon {
    display: flex;
  }

  /* The letter that goes there, once `g` is pressed. Over the bar, so nothing in it moves. */
  kbd {
    position: absolute;
    top: 50%;
    left: 0.875rem;
    display: grid;
    place-items: center;
    width: 1.25rem;
    height: 1.25rem;
    margin-left: -2px;
    transform: translateY(-50%);
    border-radius: 4px;
    background: var(--color-primary);
    color: var(--color-bg);
    font: inherit;
    font-size: var(--text-xs);
    font-weight: var(--weight-semibold);
  }

  .new-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-primary);
  }

  .end {
    grid-column: 3;
    justify-self: end;
  }

  @media (hover: hover) {
    .place:not([aria-current='page']):hover {
      background: var(--color-bg-hover, rgba(0, 0, 0, 0.05));
    }
  }

  /* A mouse-driven window between the phone line and here: words only. */
  @media (max-width: 1100px) {
    .place-icon {
      display: none;
    }

    kbd {
      left: 0;
    }
  }
</style>
