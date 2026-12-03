<script lang="ts">
  // Where the Queue lives: in the reader's private Atmospheric backup (their
  // saved-space; the provider is 'skyreader', since D1 stays canonical and the
  // space mirrors it), or a Semble/Margin foreign collection (public). The one
  // place this is chosen: the Queue's "Where it lives" dialog, and the
  // first-run empty state. Owns its own backing/scope/collection
  // state and loads on mount; a dialog host reads `busy` so it isn't closed
  // mid-change.
  import { onMount } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { api, ScopeUpgradeError, type BackingCopyStatus } from '$lib/services/api';
  import { ownCollectionHref } from '$lib/services/rooms';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { formatResumeAt } from '$lib/utils/backingExport';
  import Icon from '$lib/components/Icon.svelte';
  import SpaceBackupStatus from '$lib/components/library/SpaceBackupStatus.svelte';
  import type { SaveBacking } from '$lib/types';
  import { integrationLabel } from '$lib/types';

  let {
    backing = $bindable({ provider: 'skyreader' }),
    allowExport = true,
    returnUrl = '/settings',
    busy = $bindable(false),
  }: {
    /** Current backing; bindable so the parent can reflect public/private state. */
    backing?: SaveBacking;
    /** Offer "copy my existing saves into this collection" (off for first-run). */
    allowExport?: boolean;
    /** Where to return after granting a provider's permission. */
    returnUrl?: string;
    /** True while a change is being made. Read-only for the host. */
    busy?: boolean;
  } = $props();

  let loaded = $state(false);
  let scopeStatus = $state<{ semble: boolean; margin: boolean }>({ semble: false, margin: false });
  let configuring = $state<'semble' | 'margin' | null>(null); // provider being set up
  let chosenCollectionUri = $state(''); // '' = create a new default "Skyreader Queue"
  let exportExisting = $state(true);
  let backingBusy = $state(false);
  $effect(() => {
    busy = backingBusy;
  });
  let backingError = $state<string | null>(null);
  let backingSuccess = $state<string | null>(null);
  // The background copy of saves into the collection, while one is under way
  // (an import's, or "copy my existing saves").
  let copyStatus = $state<BackingCopyStatus | null>(null);
  // With no copy under way: saves not in the collection yet ("copy the rest").
  let uncopied = $state(0);
  let copyBusy = $state(false);

  // Collection picker: users may have a lot of collections, so filter by name and
  // cap how many radios we render at once (search to reach the rest).
  const COLLECTION_DISPLAY_LIMIT = 8;
  let collectionSearch = $state('');
  const allCollections = $derived(configuring ? collectionsStore.collections[configuring] : []);
  const filteredCollections = $derived.by(() => {
    const q = collectionSearch.trim().toLowerCase();
    if (!q) return allCollections;
    return allCollections.filter((c) => (c.name || '').toLowerCase().includes(q));
  });
  const visibleCollections = $derived.by(() => {
    const list = filteredCollections;
    if (list.length <= COLLECTION_DISPLAY_LIMIT) return list;
    const head = list.slice(0, COLLECTION_DISPLAY_LIMIT);
    // Keep the currently-chosen collection visible even if it'd fall past the cap.
    const chosen = chosenCollectionUri && list.find((c) => c.uri === chosenCollectionUri);
    if (chosen && !head.some((c) => c.uri === chosen.uri)) {
      return [chosen, ...head.slice(0, COLLECTION_DISPLAY_LIMIT - 1)];
    }
    return head;
  });
  const hiddenCount = $derived(filteredCollections.length - visibleCollections.length);

  onMount(async () => {
    if (!syncStore.isOnline) {
      loaded = true;
      return;
    }
    try {
      const settings = await api.getSettings();
      backing = settings.backing;
      saveBackingStore.set(settings.backing, settings.lastSuccessfulBackingPoll);
      if (settings.backing.provider !== 'skyreader') {
        // Not awaited: the picker needn't wait on it.
        api
          .backingCopy('copyStatus')
          .then((r) => ({ copy: copyStatus, uncopied } = r))
          .catch((error) => console.error('Failed to load the backing copy:', error));
      }
    } catch (error) {
      console.error('Failed to load backing:', error);
    }
    // Scope status gates the engine picker (writing to Semble/Margin needs grants).
    try {
      const status = await api.getIntegrationStatus();
      scopeStatus = status.scopeStatus;
    } catch (error) {
      console.error('Failed to load integration status:', error);
    }
    loaded = true;
  });

  function startConfigure(provider: 'semble' | 'margin') {
    backingError = null;
    backingSuccess = null;
    configuring = provider;
    chosenCollectionUri = '';
    collectionSearch = '';
    exportExisting = true;
    collectionsStore.loadAndRefresh(provider);
  }

  function cancelConfigure() {
    configuring = null;
    backingError = null;
  }

  function grantAccess(provider: 'semble' | 'margin') {
    void auth.grantPermissions([provider], returnUrl);
  }

  async function handleEnableBacking() {
    if (!configuring || backingBusy) return;
    if (!syncStore.isOnline) {
      backingError = 'You are offline. Connect to the internet to change this.';
      return;
    }
    const provider = configuring;
    const copyExisting = allowExport && exportExisting;
    backingBusy = true;
    backingError = null;
    backingSuccess = null;
    try {
      const res = await api.setBacking({
        action: 'enable',
        provider,
        collectionUri: chosenCollectionUri || undefined,
      });
      backing = res.backing;
      saveBackingStore.set(res.backing);

      // Existing saves are copied in by the server, in the background, at the
      // pace the reader's PDS allows: a big Library takes hours or days.
      // Enabling dropped any copy queued for a previous collection.
      if (copyExisting) {
        ({ copy: copyStatus, uncopied } = await api.backingCopy('copyLibrary'));
      } else {
        copyStatus = null;
        uncopied = 0;
      }

      configuring = null;
      backingSuccess = `Your Queue is in ${integrationLabel(provider)} now.`;
      // Refresh the Saved list so it reflects the collection.
      try {
        await savesStore.load();
        // That load ran the first sync against the collection; pick up its time.
        void saveBackingStore.load();
      } catch {
        // best-effort; the saved view reloads on next open
      }
    } catch (err) {
      if (err instanceof ScopeUpgradeError) {
        // The status call said granted but the write disagreed: show the grant
        // panel so the reader can allow access in place.
        scopeStatus = { ...scopeStatus, [provider]: false };
        backingError = `${integrationLabel(provider)} needs your permission to turn this on.`;
      } else {
        backingError = err instanceof Error ? err.message : 'Failed to turn on backing.';
      }
    } finally {
      backingBusy = false;
    }
  }

  // Pause, resume, or start ("copy them in") the background copy.
  async function copyAction(action: 'pauseCopy' | 'resumeCopy' | 'copyLibrary') {
    if (copyBusy) return;
    if (!syncStore.isOnline) {
      backingError = 'You are offline. Connect to the internet to change this.';
      return;
    }
    copyBusy = true;
    backingError = null;
    backingSuccess = null;
    try {
      ({ copy: copyStatus, uncopied } = await api.backingCopy(action));
    } catch (err) {
      backingError = err instanceof Error ? err.message : "Couldn't change the copy.";
    } finally {
      copyBusy = false;
    }
  }

  async function handleDisableBacking() {
    if (backingBusy) return;
    if (!syncStore.isOnline) {
      backingError = 'You are offline. Connect to the internet to change this.';
      return;
    }
    backingBusy = true;
    backingError = null;
    backingSuccess = null;
    try {
      const res = await api.setBacking({ action: 'disable' });
      backing = res.backing;
      saveBackingStore.set(res.backing);
      copyStatus = null;
      uncopied = 0;
      backingSuccess = 'Your Queue is private again.';
      try {
        await savesStore.load();
        // That load ran the first sync against the collection; pick up its time.
        void saveBackingStore.load();
      } catch {
        // best-effort
      }
    } catch (err) {
      backingError = err instanceof Error ? err.message : 'Failed to turn off backing.';
    } finally {
      backingBusy = false;
    }
  }
</script>

{#if !loaded}
  <p class="loading">Loading…</p>
{:else}
  <div class="engine-options">
    <p class="engine-group">Private</p>
    <button
      class="engine-option"
      class:selected={backing.provider === 'skyreader'}
      onclick={() => backing.provider !== 'skyreader' && handleDisableBacking()}
      disabled={backingBusy}
      type="button"
    >
      <span class="engine-check" aria-hidden="true">
        {#if backing.provider === 'skyreader'}<Icon name="check" size={14} />{/if}
      </span>
      <span class="engine-info">
        <span class="engine-name">Private Atmospheric backup</span>
        <span class="engine-desc">
          A private copy of what you've saved, in your own corner of the Atmosphere. Only you, and
          apps you allow, can read it. Article text, highlights and notes stay on Skyreader.
        </span>
      </span>
    </button>
    {#if backing.provider === 'skyreader' && configuring === null}
      <SpaceBackupStatus />
    {/if}

    <p class="engine-group">Public</p>
    {#each ['semble', 'margin'] as const as provider}
      <button
        class="engine-option"
        class:selected={backing.provider === provider}
        onclick={() => backing.provider !== provider && startConfigure(provider)}
        disabled={backingBusy}
        type="button"
      >
        <span class="engine-check" aria-hidden="true">
          {#if backing.provider === provider}<Icon name="check" size={14} />{/if}
        </span>
        <span class="engine-info">
          <span class="engine-name">{integrationLabel(provider)}</span>
          <span class="engine-desc">
            Your Queue becomes a public {integrationLabel(provider)} collection. Edit it in
            {integrationLabel(provider)} or any Atmospheric app.
          </span>
        </span>
      </button>
    {/each}
  </div>

  <!-- Current backing summary -->
  {#if backing.provider !== 'skyreader' && configuring === null}
    <div class="backing-status">
      <p class="sync-time">
        In {integrationLabel(backing.provider)}, public.
        <a
          href={ownCollectionHref(backing.collectionUri, auth.user)}
          target="_blank"
          rel="noopener noreferrer">View the collection</a
        >
      </p>
      {#if copyStatus}
        <p class="setting-description" aria-live="polite">
          {#if copyStatus.paused}
            Copying is paused, with {copyStatus.pending.toLocaleString()}
            {copyStatus.pending === 1 ? 'save' : 'saves'} still to copy.
            <button
              type="button"
              class="link-button"
              disabled={copyBusy}
              onclick={() => copyAction('resumeCopy')}>Resume</button
            >
          {:else if copyStatus.stalled}
            {copyStatus.pending.toLocaleString()}
            {copyStatus.pending === 1 ? 'save is' : 'saves are'} still to copy into it. The copy stopped
            after failing for a while, often because Skyreader needs you to sign in again. Opening this
            page tries again.
          {:else}
            Copying {copyStatus.pending.toLocaleString()}
            {copyStatus.pending === 1 ? 'save' : 'saves'} into it in the background.
            {#if copyStatus.resumesAt}
              Waiting so your account stays under its write limit and you can still post; picks up
              again around {formatResumeAt(new Date(copyStatus.resumesAt))}.
            {/if}
            <button
              type="button"
              class="link-button"
              disabled={copyBusy}
              onclick={() => copyAction('pauseCopy')}>Pause</button
            >
          {/if}
        </p>
      {:else if uncopied > 0}
        <p class="setting-description">
          {uncopied.toLocaleString()} of your saves {uncopied === 1 ? "isn't" : "aren't"} in it yet, so
          they're private to Skyreader.
          <button
            type="button"
            class="link-button"
            disabled={copyBusy}
            onclick={() => copyAction('copyLibrary')}>Copy them in</button
          >
        </p>
      {/if}
      <button class="btn btn-danger" onclick={handleDisableBacking} disabled={backingBusy}>
        {#if backingBusy}Working…{:else}Make it private again{/if}
      </button>
    </div>
  {/if}

  <!-- Configure panel for a provider being enabled -->
  {#if configuring !== null}
    <div class="backing-config">
      {#if !scopeStatus[configuring]}
        <p class="setting-description" style="margin-top: 0;">
          Keeping your Queue in {integrationLabel(configuring)} needs permission to write to your
          {integrationLabel(configuring)} collections.
        </p>
        <div class="backing-actions">
          <button
            class="btn btn-primary"
            onclick={() => configuring && grantAccess(configuring)}
            disabled={auth.grantingPermissions}
            type="button"
          >
            Allow {integrationLabel(configuring)} access
          </button>
          <button class="btn btn-secondary" onclick={cancelConfigure} type="button">
            Cancel
          </button>
        </div>
      {:else}
        <p class="config-label">Choose a collection</p>
        <div class="collection-picker" role="radiogroup" aria-label="Choose a collection">
          <!-- Default: create a fresh collection. Always available, even while
               existing collections are still loading. -->
          <label class="collection-option is-new" class:selected={chosenCollectionUri === ''}>
            <input type="radio" value="" bind:group={chosenCollectionUri} />
            <span class="collection-radio" aria-hidden="true"></span>
            <span class="collection-glyph" aria-hidden="true">
              <Icon name="folder-plus" size={18} />
            </span>
            <span class="collection-info">
              <span class="collection-name">Create a new collection</span>
              <span class="collection-meta">A fresh “Skyreader Queue” collection</span>
            </span>
          </label>

          {#if collectionsStore.loading[configuring] && allCollections.length === 0}
            <p class="loading">Loading your collections…</p>
          {:else if allCollections.length > 0}
            <div class="collection-sep" role="presentation"></div>

            {#if allCollections.length > COLLECTION_DISPLAY_LIMIT}
              <div class="collection-search-wrap">
                <span class="collection-search-icon" aria-hidden="true">
                  <Icon name="search" size={15} />
                </span>
                <input
                  class="collection-search"
                  type="search"
                  placeholder="Search your collections…"
                  bind:value={collectionSearch}
                  aria-label="Search your collections"
                />
              </div>
            {/if}

            {#if filteredCollections.length === 0 && collectionSearch.trim()}
              <p class="collection-empty">
                No collections match “{collectionSearch.trim()}”.
              </p>
            {:else}
              <div class="collection-list">
                {#each visibleCollections as col (col.uri)}
                  <label class="collection-option" class:selected={chosenCollectionUri === col.uri}>
                    <input type="radio" value={col.uri} bind:group={chosenCollectionUri} />
                    <span class="collection-radio" aria-hidden="true"></span>
                    <span class="collection-info">
                      <span class="collection-name">{col.name || 'Untitled'}</span>
                      {#if col.description}
                        <span class="collection-meta">{col.description}</span>
                      {/if}
                    </span>
                  </label>
                {/each}
              </div>
            {/if}

            {#if hiddenCount > 0}
              <p class="collection-more">
                Showing {visibleCollections.length} of {filteredCollections.length}. Search to find
                the rest.
              </p>
            {/if}
          {/if}
        </div>

        <div class="backing-warning">
          <strong>This publishes all of your saves.</strong>
          Your {integrationLabel(configuring)} collection is public, and there is no per-save exception.
          It takes the place of your private backup. If you keep saves you would rather not share, keep
          your Queue private.
        </div>

        {#if allowExport}
          <label class="toggle-setting export-toggle">
            <input type="checkbox" bind:checked={exportExisting} />
            <span>Also copy my existing saves into this collection</span>
          </label>
        {/if}

        <div class="backing-actions">
          <button class="btn btn-primary" onclick={handleEnableBacking} disabled={backingBusy}>
            {#if backingBusy}Turning on…{:else}Use {integrationLabel(configuring)}{/if}
          </button>
          <button
            class="btn btn-secondary"
            onclick={cancelConfigure}
            disabled={backingBusy}
            type="button"
          >
            Cancel
          </button>
        </div>
      {/if}
    </div>
  {/if}

  {#if backingError}
    <p class="sync-error">{backingError}</p>
  {/if}
  {#if backingSuccess}
    <p class="sync-success">{backingSuccess}</p>
  {/if}
{/if}

<style>
  .loading {
    color: var(--color-text-secondary);
    font-style: italic;
  }

  .sync-time {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    margin: 0.25rem 0;
  }

  .sync-error {
    color: var(--color-error);
    font-size: var(--text-md);
    margin-top: 0.5rem;
  }

  .sync-success {
    color: var(--color-success, #22c55e);
    font-size: var(--text-md);
    margin-top: 0.5rem;
  }

  .setting-description {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    margin: 0.5rem 0 0 0;
  }

  .toggle-setting {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    cursor: pointer;
  }

  .toggle-setting input[type='checkbox'] {
    width: 1rem;
    height: 1rem;
    cursor: pointer;
  }

  /* External-backed saves: engine picker */
  .engine-options {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    margin-top: 1rem;
  }

  .engine-group {
    margin: 0.25rem 0 0 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  .engine-group:first-child {
    margin-top: 0;
  }

  .engine-option {
    display: flex;
    align-items: flex-start;
    gap: 0.75rem;
    width: 100%;
    text-align: left;
    padding: 0.75rem;
    background: var(--color-bg);
    border: 2px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
    transition:
      border-color 0.15s,
      background-color 0.15s;
  }

  .engine-option:hover:not(:disabled) {
    border-color: var(--color-primary);
  }

  .engine-option.selected {
    border-color: var(--color-primary);
    background: var(--color-sidebar-active);
  }

  .engine-option:disabled {
    cursor: default;
    opacity: 0.7;
  }

  .engine-check {
    flex-shrink: 0;
    width: 18px;
    height: 18px;
    margin-top: 0.1rem;
    border: 1.5px solid var(--color-border);
    border-radius: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--color-primary);
  }

  .engine-option.selected .engine-check {
    border-color: var(--color-primary);
  }

  .engine-info {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    min-width: 0;
  }

  .engine-name {
    font-weight: var(--weight-medium);
    color: var(--color-text);
  }

  .engine-desc {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
  }

  .backing-status {
    margin-top: 1rem;
  }

  .backing-config {
    margin-top: 1rem;
    padding-top: 1rem;
    border-top: 1px solid var(--color-border);
  }

  .config-label {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    margin: 0 0 0.5rem 0;
  }

  .collection-picker {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-bottom: 1rem;
  }

  /* Selectable rows mirror the .engine-option vocabulary used above, so the
     collection list reads as part of the same choice, not a new control. */
  .collection-option {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.65rem;
    width: 100%;
    padding: 0.55rem 0.7rem;
    background: var(--color-bg);
    border: 1.5px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background-color 0.15s ease;
  }

  .collection-option:hover {
    border-color: var(--color-primary);
  }

  .collection-option.selected {
    border-color: var(--color-primary);
    background: var(--color-sidebar-active);
  }

  /* Native radio stays present for keyboard + group semantics, visually hidden
     in favor of the custom .collection-radio dot. */
  .collection-option input[type='radio'] {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }

  .collection-option:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .collection-radio {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border: 1.5px solid var(--color-border);
    border-radius: 50%;
    transition: border-color 0.15s ease;
  }

  .collection-radio::after {
    content: '';
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--color-primary);
    transform: scale(0);
    transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .collection-option.selected .collection-radio {
    border-color: var(--color-primary);
  }

  .collection-option.selected .collection-radio::after {
    transform: scale(1);
  }

  .collection-glyph {
    flex-shrink: 0;
    display: flex;
    color: var(--color-text-secondary);
    transition: color 0.15s ease;
  }

  .collection-option.is-new.selected .collection-glyph {
    color: var(--color-primary);
  }

  .collection-info {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }

  .collection-name {
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-text);
  }

  .collection-meta {
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .collection-sep {
    height: 1px;
    background: var(--color-border);
    margin: 0.25rem 0;
  }

  .collection-list {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    max-height: 14rem;
    overflow-y: auto;
    /* Room so focus outlines on edge rows aren't clipped by the scroll box. */
    padding: 2px;
    margin: -2px;
  }

  .collection-search-wrap {
    position: relative;
    display: flex;
    align-items: center;
  }

  .collection-search-icon {
    position: absolute;
    left: 0.6rem;
    display: flex;
    color: var(--color-text-secondary);
    pointer-events: none;
  }

  .collection-search {
    width: 100%;
    padding: 0.45rem 0.6rem 0.45rem 2rem;
    font-size: var(--text-md);
    color: var(--color-text);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    transition: border-color 0.15s ease;
  }

  .collection-search:focus {
    outline: none;
    border-color: var(--color-primary);
  }

  .collection-empty {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    text-align: center;
    padding: 0.85rem 0.5rem;
    margin: 0;
  }

  .collection-more {
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    margin: 0.1rem 0 0 0;
  }

  @media (prefers-reduced-motion: reduce) {
    .collection-option,
    .collection-radio,
    .collection-radio::after,
    .collection-glyph,
    .collection-search {
      transition: none;
    }
  }

  .backing-warning {
    font-size: var(--text-md);
    color: var(--color-text);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    padding: 0.75rem;
    margin-bottom: 1rem;
  }

  .backing-warning strong {
    color: var(--color-warning);
  }

  .export-toggle {
    margin-bottom: 1rem;
  }

  .backing-actions {
    display: flex;
    gap: 0.5rem;
  }

  .link-button {
    padding: 0;
    border: none;
    background: none;
    color: var(--color-primary);
    font: inherit;
    cursor: pointer;
  }

  .link-button:hover {
    text-decoration: underline;
  }

  .link-button:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 2px;
  }

  .link-button:disabled {
    opacity: 0.6;
    cursor: default;
  }
</style>
