<script lang="ts">
  /**
   * Sign-in, patterned on Skyreader's own (frontend/src/routes/auth/login):
   * accounts that signed in here before come first, then a handle field with
   * typeahead, and signing up with a provider for someone new.
   */
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { auth, forgetAccount, recentAccounts, signIn, signUp, type RecentAccount } from '../lib/atproto/auth.svelte';
  import { searchActors, type Profile } from '../lib/atproto/identity';

  let handle = $state('');
  let busy = $state(false);
  let error = $state<string | null>(auth.current.status === 'signedOut' ? (auth.current.error ?? null) : null);

  const remembered = recentAccounts();
  let recent = $state<RecentAccount[]>(remembered);
  let showForm = $state(remembered.length === 0);
  let brokenAvatars = $state<Set<string>>(new Set());
  let explainerOpen = $state(false);

  async function go(start: () => Promise<unknown>) {
    closeSuggestions();
    busy = true;
    error = null;
    try {
      await start();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      busy = false;
    }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (active >= 0 && suggestions[active]) return pick(suggestions[active]);
    const h = handle.trim();
    if (!h) {
      error = 'Enter your handle to sign in.';
      return;
    }
    void go(() => signIn(h));
  }

  function forget(did: string) {
    recent = forgetAccount(did);
    if (recent.length === 0) showForm = true;
  }

  // Handle typeahead, from the Bluesky appview (public, so no session needed).
  let suggestions = $state<Profile[]>([]);
  let active = $state(-1);
  let searching = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortController | undefined;

  function suggest() {
    clearTimeout(timer);
    abort?.abort();
    active = -1;
    const q = handle.trim().replace(/^@/, '');
    if (q.length < 2) {
      suggestions = [];
      searching = false;
      return;
    }
    timer = setTimeout(async () => {
      const ctl = (abort = new AbortController());
      searching = true;
      const found = await searchActors(q, 6, ctl.signal);
      if (ctl.signal.aborted) return;
      searching = false;
      suggestions = found;
      active = -1;
    }, 200);
  }

  function closeSuggestions() {
    clearTimeout(timer);
    abort?.abort();
    searching = false;
    suggestions = [];
    active = -1;
  }

  function pick(p: Profile) {
    handle = p.handle;
    closeSuggestions();
  }

  function onKey(e: KeyboardEvent) {
    if (!suggestions.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      active = Math.min(active + 1, suggestions.length - 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      active = Math.max(active - 1, -1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeSuggestions();
    }
  }

  onDestroy(closeSuggestions);

  // Account providers in the Atmosphere: signing up runs OAuth against one, which
  // offers to make an account and sends you back signed in. Same list as Skyreader's.
  const providers = [
    { name: 'Bluesky', pds: 'https://bsky.social', note: 'Most popular, easiest start' },
    { name: 'Eurosky', pds: 'https://eurosky.social', note: 'Hosted in the EU' },
    { name: 'Blacksky', pds: 'https://blacksky.app', note: 'Community-run' },
  ];
  let providersOpen = $state(false);
  let splitEl = $state<HTMLDivElement>();

  function onWindowDown(e: PointerEvent) {
    if (providersOpen && splitEl && !splitEl.contains(e.target as Node)) providersOpen = false;
  }
  function onWindowKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && providersOpen) providersOpen = false;
  }
</script>

<svelte:window onpointerdown={onWindowDown} onkeydown={onWindowKey} />

<main class="login">
  <div class="box">
    <div class="mark" aria-hidden="true">ε</div>
    <h1>Skyreader Canvas <span class="beta">Beta</span></h1>
    <p class="tagline">Log in with your Atmosphere account</p>

    <button type="button" class="explainer-toggle" aria-expanded={explainerOpen} onclick={() => (explainerOpen = !explainerOpen)}>
      What’s an Atmosphere account? <Icon name="chevron" size={14} />
    </button>
    {#if explainerOpen}
      <p class="explainer">
        It’s your login for the open network Skyreader runs on. Your account lives with a provider you choose, not inside one app. Bluesky is the most popular
        provider, but any will work.
      </p>
    {/if}

    {#if recent.length && !showForm}
      <ul class="accounts">
        {#each recent as a (a.did)}
          <li class="account-row">
            <button type="button" class="account" disabled={busy} onclick={() => go(() => signIn(a.did))}>
              {#if a.avatar && !brokenAvatars.has(a.did)}
                <img class="avatar" src={a.avatar} alt="" onerror={() => (brokenAvatars = new Set(brokenAvatars).add(a.did))} />
              {:else}
                <span class="avatar">{a.handle.slice(0, 1).toUpperCase()}</span>
              {/if}
              <span class="who">
                <span class="name">{a.name || a.handle}</span>
                <span class="handle">@{a.handle}</span>
              </span>
            </button>
            <button type="button" class="forget" aria-label="Remove @{a.handle}" title="Remove from this list" disabled={busy} onclick={() => forget(a.did)}>
              <Icon name="close" size={14} />
            </button>
          </li>
        {/each}
      </ul>
      {#if error}<p class="error">{error}</p>{/if}
      <button type="button" class="text-link" onclick={() => ((showForm = true), (error = null))}>Use a different account</button>
    {:else}
      <form onsubmit={submit}>
        <label for="handle">Your handle</label>
        <div class="field">
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="handle"
            placeholder="you.bsky.social"
            bind:value={handle}
            disabled={busy}
            autofocus
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={suggestions.length > 0}
            aria-controls="handle-suggestions"
            aria-activedescendant={active >= 0 ? `handle-suggestion-${active}` : undefined}
            oninput={suggest}
            onkeydown={onKey}
            onblur={() => setTimeout(closeSuggestions, 150)}
          />
          {#if searching}<span class="spinner" aria-hidden="true"></span>{/if}
          {#if suggestions.length}
            <ul class="suggestions" id="handle-suggestions" role="listbox">
              {#each suggestions as p, i (p.did)}
                <li
                  id="handle-suggestion-{i}"
                  role="option"
                  aria-selected={i === active}
                  class:active={i === active}
                  onpointerdown={(e) => {
                    e.preventDefault();
                    pick(p);
                  }}
                  onpointerenter={() => (active = i)}
                >
                  {#if p.avatar}<img class="avatar" src={p.avatar} alt="" />{:else}<span class="avatar">{p.handle.slice(0, 1).toUpperCase()}</span>{/if}
                  <span class="who">
                    <span class="name">{p.name || p.handle}</span>
                    {#if p.name}<span class="handle">@{p.handle}</span>{/if}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
        {#if error}<p class="error">{error}</p>{/if}
        <button type="submit" class="primary" disabled={busy}>{busy ? 'Connecting…' : 'Log in'}</button>
        {#if recent.length}
          <button type="button" class="text-link" onclick={() => ((showForm = false), (error = null))}>Back to saved accounts</button>
        {/if}
      </form>
    {/if}

    <div class="signup">
      <p class="signup-prompt">New to the Atmosphere?</p>
      <div class="split" bind:this={splitEl}>
        <button type="button" class="split-main" disabled={busy} onclick={() => go(() => signUp(providers[0].pds))}>Sign up with {providers[0].name}</button>
        <button type="button" class="split-caret" aria-label="Other providers" aria-expanded={providersOpen} disabled={busy} onclick={() => (providersOpen = !providersOpen)}>
          <Icon name="chevron" size={16} />
        </button>
        {#if providersOpen}
          <div class="providers">
            {#each providers as p (p.pds)}
              <button type="button" class="provider" disabled={busy} onclick={() => ((providersOpen = false), go(() => signUp(p.pds)))}>
                <span class="name">{p.name}</span>
                <span class="handle">{p.note}</span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>

    <p class="fine">Canvases stay in your private space unless you share them.</p>
  </div>
</main>

<style>
  .login {
    height: 100%;
    overflow-y: auto;
    display: grid;
    place-items: center;
    padding: 24px 0;
    background-image: radial-gradient(circle, var(--dot) 1px, transparent 1.2px);
    background-size: 24px 24px;
  }
  .box {
    width: min(400px, 92vw);
    box-sizing: border-box;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 32px 28px 24px;
    text-align: center;
  }
  .mark {
    width: 56px;
    height: 56px;
    margin: 0 auto 12px;
    display: grid;
    place-items: center;
    border-radius: 14px;
    background: var(--accent);
    color: white;
    font-size: 30px;
    font-weight: 600;
  }
  h1 {
    margin: 0 0 6px;
    font-size: 26px;
    letter-spacing: -0.02em;
  }
  .beta {
    display: inline-block;
    vertical-align: middle;
    margin-left: 4px;
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--muted);
  }
  .tagline {
    color: var(--ink-soft);
    margin: 0 0 4px;
  }
  .explainer-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin: 0 auto 18px;
    padding: 4px 8px;
    background: none;
    border: 0;
    color: var(--accent);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
  }
  .explainer-toggle[aria-expanded='true'] :global(svg) {
    transform: rotate(180deg);
  }
  .explainer-toggle:hover,
  .text-link:hover {
    text-decoration: underline;
  }
  .explainer {
    text-align: left;
    margin: 0 0 18px;
    padding: 12px 14px;
    background: var(--hover);
    border-radius: 8px;
    color: var(--ink-soft);
    font-size: 14px;
    line-height: 1.5;
  }
  form {
    display: grid;
    gap: 8px;
    text-align: left;
  }
  label {
    font-size: 13px;
    font-weight: 600;
  }
  .field {
    position: relative;
  }
  input {
    width: 100%;
    box-sizing: border-box;
    font: inherit;
    padding: 10px 36px 10px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    color: var(--ink);
  }
  input:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .spinner {
    position: absolute;
    right: 12px;
    top: 50%;
    width: 14px;
    height: 14px;
    margin-top: -9px;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .suggestions,
  .providers {
    position: absolute;
    top: 100%;
    left: 0;
    right: 0;
    z-index: 10;
    margin: 4px 0 0;
    padding: 4px;
    list-style: none;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: var(--shadow);
    text-align: left;
  }
  .suggestions li,
  .provider {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px;
    border-radius: 7px;
    cursor: pointer;
  }
  .suggestions li.active,
  .provider:hover {
    background: var(--hover);
  }
  .provider {
    width: 100%;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
    border: 0;
    background: none;
    font: inherit;
    color: var(--ink);
  }
  .avatar {
    width: 34px;
    height: 34px;
    flex: none;
    border-radius: 50%;
    object-fit: cover;
    display: grid;
    place-items: center;
    background: var(--line);
    color: var(--ink-soft);
    font-weight: 600;
    font-size: 14px;
  }
  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
    text-align: left;
  }
  .name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .handle {
    font-size: 13px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .accounts {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .account-row {
    position: relative;
  }
  .account {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 40px 10px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
  }
  .account:hover:not(:disabled) {
    border-color: var(--accent);
    background: var(--hover);
  }
  .forget {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .forget:hover:not(:disabled) {
    background: var(--hover);
    color: var(--ink);
  }
  .primary {
    margin-top: 4px;
    font: inherit;
    padding: 10px 12px;
    border: 0;
    border-radius: 8px;
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  .primary:hover:not(:disabled) {
    background: var(--accent-ink);
  }
  button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .text-link {
    justify-self: center;
    margin-top: 6px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
  }
  .error {
    margin: 4px 0;
    color: var(--danger);
    font-size: 13px;
    text-align: left;
  }
  .signup {
    margin-top: 22px;
    padding-top: 20px;
    border-top: 1px solid var(--line);
  }
  .signup-prompt {
    margin: 0 0 10px;
    color: var(--muted);
    font-size: 14px;
  }
  .split {
    position: relative;
    display: flex;
  }
  .split-main,
  .split-caret {
    font: inherit;
    padding: 10px 12px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    font-weight: 600;
    cursor: pointer;
  }
  .split-main {
    flex: 1;
    border-radius: 8px 0 0 8px;
  }
  .split-caret {
    display: grid;
    place-items: center;
    padding: 0 10px;
    border-left: 0;
    border-radius: 0 8px 8px 0;
  }
  .split-main:hover:not(:disabled),
  .split-caret:hover:not(:disabled) {
    background: var(--hover);
  }
  .fine {
    color: var(--muted);
    font-size: 12px;
    margin: 18px 0 0;
  }
</style>
