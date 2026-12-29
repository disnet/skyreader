<script lang="ts">
  // The new design's buttons at the top right: search (phones, where the bar of
  // places has no room for it), add, notifications, and the account menu with
  // what else the sidebar held.
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/stores';
  import Icon, { type IconName } from './Icon.svelte';
  import AddButton from './AddButton.svelte';
  import NotificationBell from './NotificationBell.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { canUseSearch } from '$lib/utils/search';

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

<div class="bar-end">
  <!-- Offline, full search hands over to saved search, which this then closes. -->
  {#if mobileStore.isMobile && canUseSearch(auth.user) && !savedSearchStore.open}
    <button class="search" aria-label="Search" onclick={() => searchStore.open()}>
      <Icon name="search" size={18} />
    </button>
  {:else if mobileStore.isMobile && savedSearchStore.available}
    <button
      class="search"
      aria-label="Search saved items"
      aria-pressed={savedSearchStore.open}
      onclick={() => savedSearchStore.toggle()}
    >
      <Icon name="search" size={18} />
    </button>
  {/if}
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

<style>
  .bar-end {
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
    .account-menu a:hover {
      background: var(--color-bg-hover, rgba(0, 0, 0, 0.05));
    }
  }

  /* Room for a thumb. */
  @media (--shell-mobile) {
    .bar-end {
      gap: 0;
    }

    .search,
    .bar-end :global(:is(.add-trigger, .notif-btn)) {
      display: grid;
      place-items: center;
      width: 38px;
      height: 38px;
      padding: 0;
      border: none;
      border-radius: 50%;
      background: none;
      color: var(--color-text);
    }

    .search[aria-pressed='true'] {
      color: var(--color-primary);
    }

    .account {
      margin-left: 0;
    }

    .account-btn {
      width: 38px;
      height: 38px;
    }

    .account-btn img {
      width: 28px;
      height: 28px;
      border-radius: 50%;
    }

    .account-menu {
      /* All of it in reach on a phone held sideways. */
      max-height: calc(100dvh - 5.5rem);
      overflow-y: auto;
    }

    .account-menu a {
      min-height: 44px;
    }
  }
</style>
