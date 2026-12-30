<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { ScopeUpgradeError, UrlSaveLimitError } from '$lib/services/api';
  import { grantPermissions, permissionMessage } from '$lib/services/permissions';
  import { tellIfPublic } from '$lib/services/publicSave';
  import type { ScopeFeature } from '$lib/types';
  import LimitNotice from '$lib/components/LimitNotice.svelte';
  import { saveLimitLine } from '$lib/utils/limitCopy';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { FIRST_SAVE_TIP_KEY, firstSaveTip } from '$lib/utils/saveAnywhere';

  interface Props {
    /** Called once the save landed, just before the panel navigates to it. */
    onclose?: () => void;
    initialValue?: string;
    /** On a page rather than in the Add dialog (first-run Home, the empty
        Queue): one row, no description or upsell, and no grabbing the caret. */
    inline?: boolean;
    /** Inline and slimmer, for a page's header (Home's masthead). */
    compact?: boolean;
    /** The field's placeholder. */
    placeholder?: string;
  }

  let {
    onclose = () => {},
    initialValue = '',
    inline: inlineProp = false,
    compact = false,
    placeholder = 'Paste an article URL',
  }: Props = $props();
  let inline = $derived(inlineProp || compact);

  let urlValue = $state('');
  let error = $state<string | null>(null);
  let inputEl = $state<HTMLInputElement | null>(null);
  let showScopeUpgrade = $state(false);
  let scopeFeature = $state<ScopeFeature | undefined>(undefined);
  // Set when the monthly URL-save cap refuses the save. Held apart from `error`
  // so it renders as a notice with a way forward rather than a red line.
  let limitInfo = $state<{ limit: number; resetsAt: string } | null>(null);

  // PDFs and EPUBs by link are a Supporter feature; uploads have their own tab.
  let canSavePdf = $derived(Boolean(auth.user?.limits?.pdfSaves));

  // The panel mounts fresh each time its tab is shown, so state starts clean;
  // just carry over a URL handed in and put the caret in the field.
  onMount(() => {
    urlValue = initialValue;
    if (!inline) requestAnimationFrame(() => inputEl?.focus());
  });

  async function handleSave() {
    const url = urlValue.trim();
    if (!url) return;

    try {
      new URL(url);
    } catch {
      error = 'Please enter a valid URL';
      return;
    }

    error = null;
    limitInfo = null;
    try {
      // A page Skyreader couldn't fetch still saves, as the link plus a note
      // pointing at the extension — so opening it below is right either way.
      // A library's first save is the moment to mention faster ways to save.
      // Only once this device knows the library (an empty list before the
      // first load says nothing about the account).
      const firstSave = libraryKnown() && savesStore.articles.length === 0;
      const saved = await savesStore.saveFromUrl(url);
      urlValue = '';
      // Take the user to the saved article. Navigate first, THEN signal which
      // item to open: SavedListView opens it via pushState, which must happen
      // after the goto navigation has settled (otherwise the navigation resets
      // page.state and the reader is torn down mid-render → null deref crash).
      await openSaved(saved.uri || saved.itemGuid || saved.rkey);
      // A save whose fetch failed already opens on a note about the extension.
      if (firstSave && !saved.fetchFailed) offerSaveAnywhere();
      void tellIfPublic(saved.url);
    } catch (err) {
      if (err instanceof ScopeUpgradeError) {
        scopeFeature = err.feature;
        showScopeUpgrade = true;
      } else if (err instanceof UrlSaveLimitError) {
        limitInfo = { limit: err.limit, resetsAt: err.resetsAt };
      } else {
        error = err instanceof Error ? err.message : 'Failed to save article';
      }
    }
  }

  // The same test as Home's: the backend has answered on this device.
  function libraryKnown(): boolean {
    return (
      appManager.phase === 'ready' ||
      (appManager.phase === 'refreshing' && appManager.lastRefreshAt !== null)
    );
  }

  // Once per device, after a library's first save by paste: the quicker way to save that
  // fits this browser. Lingers long enough to read over the opening reader.
  function offerSaveAnywhere() {
    try {
      if (localStorage.getItem(FIRST_SAVE_TIP_KEY)) return;
      localStorage.setItem(FIRST_SAVE_TIP_KEY, String(Date.now()));
    } catch {
      return; // No storage: it would show on every save.
    }
    const tip = firstSaveTip(navigator.userAgent);
    const id = toastStore.add(tip.message);
    toastStore.update(id, 'success', tip.message, { label: tip.label, href: tip.href }, 9000);
  }

  // Open the save in the reader, the same way a saved link does.
  async function openSaved(key: string) {
    onclose();
    await goto('/saved');
    savesStore.pendingOpenKey = key;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    }
  }
</script>

<div class="panel">
  {#if limitInfo}
    <div class="limit-wrap">
      <LimitNotice kind="saves">
        <p>{saveLimitLine(limitInfo.limit, limitInfo.resetsAt)}</p>
        <p class="limit-aside">Saving from a feed you subscribe to doesn't count against this.</p>
        {#if inline}
          <!-- On a page the panel outlives the save, so the box can come back. -->
          <button class="dismiss-btn" onclick={() => (limitInfo = null)}>Dismiss</button>
        {/if}
      </LimitNotice>
    </div>
  {:else if showScopeUpgrade}
    <div class="scope-upgrade">
      <p>{permissionMessage(scopeFeature)} to save this. Then try again.</p>
      <div class="scope-upgrade-actions">
        <button
          class="scope-upgrade-btn"
          type="button"
          onclick={() => grantPermissions(scopeFeature ? [scopeFeature] : [])}
          >{scopeFeature ? 'Allow access' : 'Refresh access'}</button
        >
        <button class="dismiss-btn" onclick={() => (showScopeUpgrade = false)}>Dismiss</button>
      </div>
    </div>
  {:else}
    <div class="form" class:inline class:compact>
      {#if !inline}
        <p class="modal-desc">
          {canSavePdf
            ? 'Paste a link to an article, PDF, or EPUB to save it to your Queue, ready to read and highlight.'
            : 'Paste a link to save the article to your Queue, ready to read.'}
        </p>
      {/if}
      <input
        bind:this={inputEl}
        bind:value={urlValue}
        type="url"
        {placeholder}
        aria-label="Article URL"
        class="url-input"
        onkeydown={handleKeydown}
        disabled={savesStore.saving}
      />
      {#if error && !inline}
        <p class="error">{error}</p>
      {/if}
      <div class="actions">
        <button
          class="save-btn"
          onclick={handleSave}
          disabled={savesStore.saving || !urlValue.trim()}
        >
          {#if savesStore.saving}
            Saving...
          {:else}
            Save
          {/if}
        </button>
      </div>
      {#if error && inline}
        <p class="error">{error}</p>
      {/if}
      {#if !canSavePdf && auth.user && !inline}
        <p class="pdf-upsell">
          Supporters can save PDFs and EPUBs too, and highlight them like any article.
          <a href="/supporter" onclick={onclose}>Become a Supporter</a>
        </p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .limit-wrap {
    padding: 0.25rem 0 0.5rem;
  }

  .limit-aside {
    color: var(--color-text-secondary);
  }

  .modal-desc {
    margin: 0;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  /* Inline: the field and Save on one row, the error under both. */
  .form.inline {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .form.inline .url-input {
    flex: 1 1 10rem;
    min-width: 0;
    width: auto;
  }

  .form.inline .error {
    flex-basis: 100%;
  }

  /* Compact: the same row at a header's height. Only the padding shrinks, so
     the touch-screen font floor below still holds. */
  .form.compact .url-input {
    padding: 0.4375rem 0.625rem;
  }

  .form.compact .save-btn {
    padding: 0.4375rem 1rem;
  }

  .url-input {
    width: 100%;
    padding: 0.625rem 0.75rem;
    border: 1px solid var(--color-border, #ddd);
    border-radius: 6px;
    font-size: var(--text-md);
    background: var(--color-bg, #fff);
    color: var(--color-text);
    outline: none;
    box-sizing: border-box;
  }

  .url-input:focus {
    border-color: var(--color-primary, #0066cc);
    box-shadow: 0 0 0 2px rgba(0, 102, 204, 0.1);
  }

  .url-input:disabled {
    opacity: 0.6;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }

  .pdf-upsell {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .pdf-upsell a {
    color: var(--color-primary, #0066cc);
  }

  .save-btn {
    padding: 0.5rem 1.25rem;
    background: var(--color-primary, #0066cc);
    color: white;
    border: none;
    border-radius: 6px;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .save-btn:hover:not(:disabled) {
    opacity: 0.9;
  }

  .save-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .error {
    margin: 0;
    font-size: var(--text-xs);
    color: var(--color-error, #dc2626);
  }

  .scope-upgrade {
    font-size: var(--text-md);
  }

  .scope-upgrade p {
    margin: 0 0 0.75rem;
  }

  .scope-upgrade-actions {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }

  .scope-upgrade-btn {
    padding: 0.375rem 0.75rem;
    background: var(--color-primary, #0066cc);
    color: white;
    border: none;
    border-radius: 6px;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    text-decoration: none;
    cursor: pointer;
  }

  .dismiss-btn {
    padding: 0.375rem 0.75rem;
    background: none;
    border: 1px solid var(--color-border, #ddd);
    border-radius: 6px;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  @media (max-width: 600px) {
    .url-input {
      font-size: var(--text-base); /* Prevents iOS zoom on focus */
    }
  }

  /* iOS Safari zooms the viewport when a focused input is smaller than 16px,
     a wide touch screen (an iPad) included. */
  @media (hover: none) and (pointer: coarse) {
    .url-input {
      font-size: 1rem;
    }
  }
</style>
