<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { page } from '$app/stores';
  import { goto } from '$app/navigation';
  import { api } from '$lib/services/api';
  import { auth, getRecentUsers, forgetRecentUser, type LastUser } from '$lib/stores/auth.svelte';
  import { searchBlueskyActors, type BlueskySearchResult } from '$lib/services/blueskySearch';
  import Icon from '$lib/components/Icon.svelte';
  import Logo from '$lib/assets/logo.svg';
  import { workspaceShellOrigin } from '$lib/workspace/frame';
  import { signInFromFrame, type FrameSignInTarget } from '$lib/workspace/frameSignIn';

  let handle = $state('');
  let isLoading = $state(false);
  let error = $state('');

  // The accounts that have signed in on this device (most recent first). When
  // any exist we lead with one-click "continue as" cards. Read in onMount so it
  // resolves on the client (not during SSR, where it'd be empty).
  let recentUsers = $state<LastUser[]>([]);

  // What the card shows: the two plain buttons, or the remembered accounts in
  // front of them, or one of the two ways on for a reader who knows what an
  // Atmosphere account is (their own handle, or another provider).
  type View = 'accounts' | 'start' | 'handle' | 'providers';
  let view = $state<View>('start');
  let heading: HTMLHeadingElement | undefined = $state();
  let handleInputEl: HTMLInputElement | undefined = $state();

  // Focus moves with the view, since the button just pressed is gone.
  async function show(next: View) {
    view = next;
    error = '';
    await tick();
    (handleInputEl ?? heading)?.focus();
  }
  // Handles whose cached avatar URL failed to load (rotated/deleted since we
  // remembered it). We fall back to the placeholder swatch for these.
  let brokenAvatars = $state<Set<string>>(new Set());

  // A browser left in the retired guest mode: its local library migrates on the
  // first authenticated boot (appManager.migrateGuestSubscriptions for feeds;
  // the sync queue carries reads and local saves up), so say so, and let a
  // reader on a shared browser throw it away instead.
  // Not offered under a signed-in account: the store won't discard from under one.
  let hasGuestFeeds = $state(auth.hasGuestData && !auth.isAuthenticated);
  let discardingGuest = $state(false);
  // Signing in mid-discard would leave the page before the library is gone, and
  // the half left behind would carry into the account.
  let busy = $derived(isLoading || discardingGuest);

  async function discardGuestLibrary() {
    if (!confirm('Discard the feeds, saves and highlights on this browser? This can’t be undone.'))
      return;
    discardingGuest = true;
    error = '';
    try {
      await auth.discardGuestLibrary();
      hasGuestFeeds = false;
    } catch {
      error = 'Couldn’t discard them. Try again.';
    } finally {
      discardingGuest = false;
    }
  }

  function markAvatarBroken(handle: string) {
    brokenAvatars = new Set(brokenAvatars).add(handle);
  }

  // Inside an atworkplace workspace, the auth server can't be framed: sign-in
  // runs in a popup and the session comes back to this frame by relay
  // ($lib/workspace/frameSignIn.ts).
  const inWorkspace = workspaceShellOrigin() !== null;
  // Lets the reader stop waiting on a popup sign-in they abandoned.
  let frameSignIn: AbortController | null = $state(null);

  onMount(() => {
    recentUsers = getRecentUsers();
    if (recentUsers.length > 0) view = 'accounts';
    return () => frameSignIn?.abort();
  });

  // Carry ?returnUrl through OAuth so deep links (e.g. /follow) resume after
  // login. The backend validates it against open-redirects.
  const returnUrlParam = () => $page.url.searchParams.get('returnUrl') || undefined;

  // In a workspace frame: sign in through a popup, then finish here the way the
  // callback page would. Must stay synchronous up to the popup, which needs the
  // click's gesture.
  async function beginFrameSignIn(target: FrameSignInTarget) {
    error = '';
    isLoading = true;
    const controller = new AbortController();
    frameSignIn = controller;
    try {
      await signInFromFrame(target, returnUrlParam(), controller.signal);
      auth.setUser(await api.getMe());
      // An in-app path only: goto() can't leave the frame's origin, and an
      // external return (a linkblog) means nothing inside the workspace.
      const returnUrl = returnUrlParam();
      await goto(returnUrl?.startsWith('/') && !returnUrl.startsWith('//') ? returnUrl : '/');
    } catch (err) {
      if (!controller.signal.aborted) {
        error = err instanceof Error ? err.message : 'Failed to sign in';
      }
      isLoading = false;
    } finally {
      if (frameSignIn === controller) frameSignIn = null;
    }
  }

  function cancelFrameSignIn() {
    frameSignIn?.abort();
  }

  // Kick off OAuth for a specific handle (shared by the form submit and the
  // "continue as" card).
  async function startLogin(loginHandle: string) {
    closeDropdown();
    if (inWorkspace) return beginFrameSignIn({ handle: loginHandle });
    error = '';
    isLoading = true;
    try {
      const { authUrl } = await api.login(loginHandle, returnUrlParam());
      window.location.href = authUrl;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to start login';
      isLoading = false;
    }
  }

  function removeAccount(handle: string) {
    recentUsers = forgetRecentUser(handle);
    if (recentUsers.length === 0) show('start');
  }

  let explainerOpen = $state(false);

  // Where the two plain buttons go. Its own page takes a username or an email, so
  // nobody has to know their handle.
  const BLUESKY = 'https://bsky.social';

  // The other account providers in the Atmosphere, each a PDS/entryway host.
  // Keep in step with SIGNUP_PDS_HOSTS in backend/src/routes/auth.ts.
  const otherProviders = [
    { name: 'Eurosky', pds: 'https://eurosky.social', note: 'Hosted in the EU' },
    { name: 'Blacksky', pds: 'https://blacksky.app', note: 'Community-run' },
  ];

  // The button waiting on its provider's page, so it can say so.
  let pressed = $state('');

  async function startAtProvider(pds: string, mode: 'signup' | 'signin') {
    pressed = pds + mode;
    if (inWorkspace) return beginFrameSignIn({ pds, mode });
    error = '';
    isLoading = true;
    try {
      const { authUrl } = await api.loginAtProvider(pds, mode, returnUrlParam());
      window.location.href = authUrl;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Couldn’t start. Try again.';
      isLoading = false;
    }
  }

  const isWaiting = (pds: string, mode: 'signup' | 'signin') => isLoading && pressed === pds + mode;

  // Back from the provider's page can restore this one as it was left, waiting.
  function handlePageShow(event: PageTransitionEvent) {
    if (event.persisted) isLoading = false;
  }

  // Autocomplete state
  let results = $state<BlueskySearchResult[]>([]);
  let isSearching = $state(false);
  let isOpen = $state(false);
  let selectedIndex = $state(-1);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let containerRef: HTMLDivElement | undefined = $state();

  async function search(query: string) {
    if (query.length < 2) {
      results = [];
      isOpen = false;
      return;
    }

    isSearching = true;
    try {
      const searchResults = await searchBlueskyActors(query, 6);
      results = searchResults;
      isOpen = searchResults.length > 0;
      selectedIndex = -1;
    } catch (err) {
      console.error('Search error:', err);
      results = [];
    } finally {
      isSearching = false;
    }
  }

  function handleInput(event: Event) {
    const target = event.target as HTMLInputElement;
    handle = target.value;

    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }

    debounceTimer = setTimeout(() => {
      search(handle);
    }, 300);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!isOpen || results.length === 0) {
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        selectedIndex = Math.min(selectedIndex + 1, results.length - 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        selectedIndex = Math.max(selectedIndex - 1, -1);
        break;
      case 'Enter':
        if (selectedIndex >= 0 && selectedIndex < results.length) {
          event.preventDefault();
          selectUser(results[selectedIndex]);
        }
        break;
      case 'Escape':
        event.preventDefault();
        closeDropdown();
        break;
    }
  }

  function selectUser(user: BlueskySearchResult) {
    handle = user.handle;
    closeDropdown();
  }

  function closeDropdown() {
    isOpen = false;
    selectedIndex = -1;
    results = [];
  }

  function handleClickOutside(event: MouseEvent) {
    if (containerRef && !containerRef.contains(event.target as Node)) {
      closeDropdown();
    }
  }

  function handleFocus() {
    if (results.length > 0) {
      isOpen = true;
    }
  }

  $effect(() => {
    if (isOpen) {
      document.addEventListener('click', handleClickOutside);
      return () => {
        document.removeEventListener('click', handleClickOutside);
      };
    }
  });

  $effect(() => {
    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
    };
  });

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();

    const trimmedHandle = handle.trim();
    if (!trimmedHandle) {
      error = 'Enter your handle';
      return;
    }

    await startLogin(trimmedHandle);
  }
</script>

<svelte:window onpageshow={handlePageShow} />

{#snippet explainer()}
  <button
    type="button"
    class="explainer-toggle"
    aria-expanded={explainerOpen}
    onclick={() => (explainerOpen = !explainerOpen)}
  >
    What's an Atmosphere account?
    <Icon name={explainerOpen ? 'chevron-up' : 'chevron-down'} size={14} />
  </button>

  {#if explainerOpen}
    <p class="explainer">
      It's one account for Skyreader, Bluesky and other apps on the same open network. It lives with
      a provider you choose, not locked inside one app, so you can take it with you. Bluesky is the
      most popular provider, and you don't have to use Bluesky itself. What you save and what you
      mark stay private unless you share them.
    </p>
  {/if}
{/snippet}

{#snippet problem()}
  {#if error}
    <div class="error" role="alert">{error}</div>
  {/if}
{/snippet}

<div class="login-page">
  <div class="login-card card">
    <div class="logo-header">
      <img src={Logo} alt="" class="login-logo" />
      <h1 bind:this={heading} tabindex="-1">
        {#if view === 'accounts'}
          Choose an account
        {:else if view === 'start'}
          Start reading
        {:else if view === 'handle'}
          Use your Atmosphere account
        {:else}
          Choose a provider
        {/if}
      </h1>
    </div>

    {#if hasGuestFeeds}
      <p class="guest-note">
        This browser has feeds, saves and highlights from reading without an account. They’ll come
        into the account you sign in with.
        <button type="button" class="guest-discard" disabled={busy} onclick={discardGuestLibrary}
          >Not yours? Discard them</button
        >
      </p>
    {/if}

    {#if frameSignIn}
      <p class="frame-waiting" role="status">
        Finish signing in in the pop-up window.
        <button type="button" class="link-btn" onclick={cancelFrameSignIn}>Cancel</button>
      </p>
    {/if}

    {#if view === 'accounts'}
      <div class="continue-as">
        <ul class="account-list">
          {#each recentUsers as account (account.handle)}
            <li class="account-row">
              <button
                type="button"
                class="continue-card"
                disabled={busy}
                onclick={() => startLogin(account.handle)}
              >
                {#if account.avatarUrl && !brokenAvatars.has(account.handle)}
                  <img
                    src={account.avatarUrl}
                    alt=""
                    class="avatar"
                    onerror={() => markAvatarBroken(account.handle)}
                  />
                {:else}
                  <div class="avatar placeholder"></div>
                {/if}
                <div class="continue-info">
                  <span class="continue-name">{account.displayName || account.handle}</span>
                  <span class="continue-handle">@{account.handle}</span>
                </div>
              </button>
              <button
                type="button"
                class="account-remove"
                aria-label="Remove {account.handle}"
                disabled={busy}
                onclick={() => removeAccount(account.handle)}
              >
                <Icon name="x" size={14} />
              </button>
            </li>
          {/each}
        </ul>

        {@render problem()}

        <div class="links">
          <button type="button" class="text-link" disabled={busy} onclick={() => show('start')}>
            Use a different account
          </button>
        </div>
      </div>
    {:else if view === 'start'}
      <div class="choices">
        <button
          type="button"
          class="choice choice-main"
          disabled={busy}
          onclick={() => startAtProvider(BLUESKY, 'signup')}
        >
          {isWaiting(BLUESKY, 'signup') ? 'Connecting…' : 'Create an account'}
          <span class="choice-note">Free. Takes about a minute.</span>
        </button>
        <button
          type="button"
          class="choice"
          disabled={busy}
          onclick={() => startAtProvider(BLUESKY, 'signin')}
        >
          {isWaiting(BLUESKY, 'signin') ? 'Connecting…' : 'I have a Bluesky account'}
        </button>
      </div>

      {@render problem()}

      <p class="start-note">
        You’ll make your account with Bluesky, then come straight back here. You don’t have to use
        Bluesky, and what you save stays private unless you share it.
      </p>

      <div class="links other-ways">
        <button type="button" class="text-link" disabled={busy} onclick={() => show('handle')}>
          Use another Atmosphere account
        </button>
        <button type="button" class="text-link" disabled={busy} onclick={() => show('providers')}>
          Choose a different provider
        </button>
        {#if recentUsers.length > 0}
          <button type="button" class="text-link" disabled={busy} onclick={() => show('accounts')}>
            Back to saved accounts
          </button>
        {/if}
      </div>
    {:else if view === 'handle'}
      {@render explainer()}
      <form onsubmit={handleSubmit}>
        <div class="form-group" bind:this={containerRef}>
          <label for="handle">Your handle</label>
          <div class="input-wrapper">
            <input
              type="text"
              id="handle"
              bind:this={handleInputEl}
              value={handle}
              oninput={handleInput}
              onkeydown={handleKeydown}
              onfocus={handleFocus}
              placeholder="you.bsky.social"
              disabled={busy}
              aria-describedby="handle-hint"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
            />
            {#if isSearching}
              <div class="search-spinner"></div>
            {/if}
          </div>

          {#if isOpen && results.length > 0}
            <div class="dropdown">
              {#each results as user, index (user.did)}
                <button
                  type="button"
                  class="result-item"
                  class:selected={index === selectedIndex}
                  onclick={() => selectUser(user)}
                  onmouseenter={() => (selectedIndex = index)}
                >
                  {#if user.avatar}
                    <img src={user.avatar} alt="" class="avatar" />
                  {:else}
                    <div class="avatar placeholder"></div>
                  {/if}
                  <div class="user-info">
                    <span class="name">{user.displayName || user.handle}</span>
                    {#if user.displayName}
                      <span class="handle">@{user.handle}</span>
                    {/if}
                  </div>
                </button>
              {/each}
            </div>
          {/if}
        </div>
        <p class="field-hint" id="handle-hint">Your Bluesky handle works here.</p>

        {@render problem()}

        <button type="submit" class="btn btn-primary" disabled={busy}>
          {isLoading ? 'Connecting…' : 'Sign in'}
        </button>

        <div class="links">
          <button type="button" class="text-link" disabled={busy} onclick={() => show('start')}>
            Back
          </button>
        </div>
      </form>
    {:else}
      {@render explainer()}
      <div class="choices">
        {#each otherProviders as provider (provider.pds)}
          <button
            type="button"
            class="choice"
            disabled={busy}
            onclick={() => startAtProvider(provider.pds, 'signup')}
          >
            {isWaiting(provider.pds, 'signup') ? 'Connecting…' : provider.name}
            <span class="choice-note">{provider.note}</span>
          </button>
        {/each}
      </div>

      {@render problem()}

      <p class="start-note">
        You’ll make your account there, then come straight back here. It’s free.
      </p>

      <div class="links">
        <button type="button" class="text-link" disabled={busy} onclick={() => show('start')}>
          Back
        </button>
      </div>
    {/if}

    <a href="/" class="back-link">Back to Home</a>
  </div>
</div>

<style>
  .login-page {
    max-width: 400px;
    margin: 4rem auto;
  }

  .login-card {
    padding: 2rem;
    text-align: center;
  }

  .logo-header {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .login-logo {
    width: 72px;
    height: 72px;
  }

  .login-card h1 {
    font-size: var(--text-3xl);
    line-height: 1.2;
    text-wrap: balance;
    margin: 0;
  }

  /* Focused only to carry the reader along when the view changes. */
  .login-card h1:focus {
    outline: none;
  }

  .guest-note {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    margin-bottom: 1rem;
  }

  .guest-discard {
    padding: 0;
    background: none;
    border: none;
    color: var(--color-primary);
    font: inherit;
    cursor: pointer;
  }

  .guest-discard:hover {
    text-decoration: underline;
  }

  .explainer-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    margin: 0 auto 1.25rem;
    padding: 0.25rem 0.5rem;
    background: none;
    border: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-md);
    cursor: pointer;
  }

  .explainer-toggle:hover {
    text-decoration: underline;
  }

  .explainer {
    text-align: left;
    margin: 0 0 1.5rem;
    padding: 0.875rem 1rem;
    background: var(--color-bg-secondary);
    border-radius: 8px;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    line-height: 1.5;
  }

  .continue-as {
    margin-top: 1.25rem;
    margin-bottom: 0.5rem;
  }

  .account-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .account-row {
    position: relative;
    display: flex;
    align-items: center;
  }

  .continue-card {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex: 1;
    min-width: 0;
    padding: 0.75rem;
    padding-right: 2.75rem;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
    text-align: left;
    font: inherit;
    color: var(--color-text);
    transition:
      border-color 0.1s,
      background-color 0.1s;
  }

  .continue-card:hover:not(:disabled) {
    border-color: var(--color-primary);
    background: var(--color-bg-secondary);
  }

  .continue-card:disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }

  .continue-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }

  .continue-name {
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .continue-handle {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .account-remove {
    position: absolute;
    right: 0.5rem;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    background: none;
    border: none;
    border-radius: 50%;
    color: var(--color-text-secondary);
    opacity: 0.5;
    cursor: pointer;
    transition:
      opacity 0.1s,
      background-color 0.1s,
      color 0.1s;
  }

  .account-row:hover .account-remove,
  .account-remove:focus-visible {
    opacity: 1;
  }

  .account-remove:hover:not(:disabled) {
    background: var(--color-bg-secondary);
    color: var(--color-text);
  }

  .account-remove:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .links {
    display: flex;
    flex-direction: column;
    align-items: center;
    margin-top: 0.5rem;
  }

  .other-ways {
    margin-top: 1.25rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--color-border);
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .choice {
    width: 100%;
    min-height: 48px;
    padding: 0.625rem 1rem;
    background: var(--color-bg);
    color: var(--color-text);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .choice:hover:not(:disabled) {
    background: var(--color-bg-secondary);
  }

  .choice-main {
    background: var(--color-primary);
    border-color: var(--color-primary);
    color: white;
  }

  .choice-main:hover:not(:disabled) {
    background: var(--color-primary-dark);
  }

  .choice:disabled,
  .text-link:disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }

  .choice-note {
    display: block;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-regular);
  }

  .choice-main .choice-note {
    color: inherit;
  }

  .start-note {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
    line-height: 1.5;
    text-wrap: pretty;
  }

  .text-link {
    min-height: 40px;
    background: none;
    border: none;
    padding: 0 0.5rem;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-md);
    cursor: pointer;
  }

  .text-link:hover:not(:disabled) {
    text-decoration: underline;
  }

  .form-group {
    text-align: left;
    margin-bottom: 1rem;
    position: relative;
  }

  .form-group label {
    display: block;
    margin-bottom: 0.5rem;
    font-weight: var(--weight-medium);
  }

  .field-hint {
    margin: -0.5rem 0 1rem;
    text-align: left;
    color: var(--color-text-secondary);
    font-size: var(--text-md);
  }

  .input-wrapper {
    position: relative;
  }

  .form-group input {
    width: 100%;
    padding: 0.75rem;
    padding-right: 2.5rem;
    border: 1px solid var(--color-border);
    border-radius: 4px;
    font-size: var(--text-base);
    box-sizing: border-box;
    background: var(--color-bg);
    color: var(--color-text);
  }

  .form-group input:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 3px var(--color-sidebar-active);
  }

  .search-spinner {
    position: absolute;
    right: 0.75rem;
    top: 50%;
    transform: translateY(-50%);
    width: 1rem;
    height: 1rem;
    border: 2px solid var(--color-border);
    border-top-color: var(--color-primary);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
  }

  @keyframes spin {
    to {
      transform: translateY(-50%) rotate(360deg);
    }
  }

  .dropdown {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    margin-top: 4px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    max-height: 280px;
    overflow-y: auto;
    z-index: 100;
  }

  .result-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.625rem 0.75rem;
    background: none;
    border: none;
    text-align: left;
    cursor: pointer;
    color: var(--color-text);
    font: inherit;
    transition: background-color 0.1s;
  }

  .result-item:first-child {
    border-radius: 7px 7px 0 0;
  }

  .result-item:last-child {
    border-radius: 0 0 7px 7px;
  }

  .result-item:only-child {
    border-radius: 7px;
  }

  .result-item:hover,
  .result-item.selected {
    background: var(--color-bg-secondary);
  }

  .avatar {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    flex-shrink: 0;
    object-fit: cover;
  }

  .avatar.placeholder {
    background: var(--color-border);
  }

  .user-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .name {
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .handle {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .frame-waiting {
    margin: 0 0 1rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .frame-waiting .link-btn {
    background: none;
    border: none;
    padding: 0;
    color: var(--color-primary);
    font: inherit;
    cursor: pointer;
    text-decoration: underline;
  }

  .error {
    background: var(--color-error);
    color: white;
    padding: 0.75rem;
    border-radius: 4px;
    margin-bottom: 1rem;
    font-size: var(--text-md);
  }

  .btn-primary {
    width: 100%;
    padding: 0.75rem 1.5rem;
    background: var(--color-primary);
    color: white;
    border: none;
    border-radius: 4px;
    font-size: var(--text-base);
    cursor: pointer;
  }

  .btn-primary:hover:not(:disabled) {
    background: var(--color-primary-dark);
  }

  .btn-primary:disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }

  .back-link {
    display: inline-block;
    margin-top: 1.5rem;
    color: var(--color-text-secondary);
    text-decoration: none;
    font-size: var(--text-md);
  }

  .back-link:hover {
    text-decoration: underline;
  }
</style>
