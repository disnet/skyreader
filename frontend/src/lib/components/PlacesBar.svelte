<script lang="ts">
  // The new desktop design's top bar: the reader's places in a pill, and what
  // else the sidebar held at the right (add, notifications, and the account
  // menu). Channels and sources stay down the left of Feeds (Sidebar.svelte).
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/stores';
  import Icon, { type IconName } from './Icon.svelte';
  import AddButton from './AddButton.svelte';
  import NotificationBell from './NotificationBell.svelte';
  import { besideStore } from '$lib/stores/beside.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { useNewInFeeds } from '$lib/hooks/useNewInFeeds.svelte';
  import { canUseSearch } from '$lib/utils/search';
  import { placeFor, type Place } from '$lib/utils/newDesign';
  import { FEEDS_PATH, SAVED_PATH, SHELF_PATH } from '$lib/utils/viewNav';

  const PLACES: { place: Place; label: string; href: string; icon: IconName }[] = [
    { place: 'home', label: 'Home', href: '/home', icon: 'home' },
    { place: 'feeds', label: 'Feeds', href: FEEDS_PATH, icon: 'rss' },
    { place: 'queue', label: 'Queue', href: SAVED_PATH, icon: 'inbox' },
    { place: 'shelf', label: 'Shelf', href: SHELF_PATH, icon: 'shelf' },
    { place: 'highlights', label: 'Highlights', href: '/highlights', icon: 'highlighter' },
  ];

  let current = $derived(placeFor($page.url));
  const feeds = useNewInFeeds(
    () => $page.url,
    () => current !== 'feeds'
  );

  let menuLinks = $derived<{ label: string; href: string; icon: IconName }[]>([
    { label: 'Rooms', href: '/rooms', icon: 'book-open' },
    ...(preferences.linkblogDisabled
      ? []
      : [{ label: 'Linkblog', href: '/linkblog', icon: 'share' as const }]),
    { label: 'Discover', href: '/discover', icon: 'users' },
    { label: 'Manage Sources', href: '/sources', icon: 'rss' },
    { label: 'Settings', href: '/settings', icon: 'settings' },
    { label: 'Feedback', href: '/feedback', icon: 'message-circle' },
    ...(auth.user && auth.user.tier !== 'supporter'
      ? [{ label: 'Support Skyreader', href: '/supporter', icon: 'heart' as const }]
      : []),
  ]);
  const isCurrent = (href: string) =>
    $page.url.pathname === href || $page.url.pathname.startsWith(`${href}/`);

  let menuOpen = $state(false);
  let accountEl = $state<HTMLDivElement | null>(null);
  let accountBtn = $state<HTMLButtonElement | null>(null);

  // The bar outlives the page, so a shortcut or Back has to put the menu away.
  afterNavigate(() => (menuOpen = false));

  // While reading, a place opens beside the page instead of in its stead.
  function goBeside(e: MouseEvent, place: Place) {
    if (!besideStore.offered || place === 'home') return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    besideStore.toggle(place);
  }

  function onPointerDown(e: PointerEvent) {
    if (menuOpen && !accountEl?.contains(e.target as Node)) menuOpen = false;
  }
  function onKeydown(e: KeyboardEvent) {
    if (!menuOpen || e.key !== 'Escape') return;
    e.stopPropagation();
    menuOpen = false;
    accountBtn?.focus();
  }
  function onFocusOut(e: FocusEvent) {
    const to = e.relatedTarget as Node | null;
    if (to && !accountEl?.contains(to)) menuOpen = false;
  }
</script>

<!-- Captured, so Escape closes the menu before the page's own shortcuts see it. -->
<svelte:window onpointerdown={onPointerDown} onkeydowncapture={onKeydown} />

<header class="places-bar">
  <nav class="places" aria-label="Places">
    {#each PLACES as { place, label, href, icon } (place)}
      {@const besides = besideStore.offered && place !== 'home'}
      <a
        class="place"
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
    {#if canUseSearch(auth.user)}
      <button
        class="place"
        aria-haspopup="dialog"
        aria-expanded={searchStore.isOpen}
        onclick={() => searchStore.open()}
      >
        <span class="place-icon"><Icon name="search" size={17} /></span>
        Search
      </button>
    {/if}
  </nav>

  <div class="bar-end">
    <AddButton />
    <NotificationBell />
    <div class="account" bind:this={accountEl} onfocusout={onFocusOut}>
      <button
        class="account-btn"
        bind:this={accountBtn}
        aria-label="Account and more"
        aria-expanded={menuOpen}
        title="Account and more"
        onclick={() => (menuOpen = !menuOpen)}
      >
        {#if auth.user?.avatarUrl}
          <img src={auth.user.avatarUrl} alt="" />
        {:else}
          <Icon name="user" size={18} />
        {/if}
      </button>
      {#if menuOpen}
        <nav class="account-menu" aria-label="Account and more">
          <p class="handle">
            @{auth.user?.handle}
            {#if auth.user?.tier && auth.user.tier !== 'free'}<span>{auth.user.tier}</span>{/if}
          </p>
          {#each menuLinks as { label, href, icon } (href)}
            <a
              {href}
              aria-current={isCurrent(href) ? 'page' : undefined}
              onclick={() => (menuOpen = false)}
            >
              <Icon name={icon} size={16} />
              {label}
            </a>
          {/each}
        </nav>
      {/if}
    </div>
  </div>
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

  .place-icon {
    display: flex;
  }

  .new-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-primary);
  }

  .bar-end {
    grid-column: 3;
    justify-self: end;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 4px;
    border-radius: 999px;
    background: var(--ground-card);
    /* The line keeps it apart from cards passing under it, in the dark too. */
    box-shadow:
      var(--shadow-ground),
      0 0 0 1px color-mix(in srgb, var(--ground-dim) 25%, transparent);
    pointer-events: auto;
  }

  .account {
    position: relative;
    margin-left: 0.25rem;
  }

  .account-btn {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    border-radius: 50%;
    overflow: hidden;
    background: none;
    color: var(--color-text);
    cursor: pointer;
  }

  .account-btn img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .account-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    min-width: 210px;
    max-width: 280px;
    padding: 0.375rem;
    border: 1px solid var(--color-border);
    border-radius: 12px;
    background: var(--color-bg);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }

  .handle {
    margin: 0;
    padding: 0.375rem 0.75rem 0.5rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .handle span {
    margin-left: 0.25rem;
    text-transform: capitalize;
  }

  .account-menu a {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 0.75rem;
    border-radius: 8px;
    color: var(--color-text);
    font-size: var(--text-md);
    text-decoration: none;
  }

  .account-menu a[aria-current='page'] {
    color: var(--color-primary);
  }

  @media (hover: hover) {
    .place:not([aria-current='page']):hover,
    .account-menu a:hover {
      background: var(--color-bg-hover, rgba(0, 0, 0, 0.05));
    }
  }

  /* A mouse-driven window between the phone line and here: words only. */
  @media (max-width: 1100px) {
    .place-icon {
      display: none;
    }
  }
</style>
