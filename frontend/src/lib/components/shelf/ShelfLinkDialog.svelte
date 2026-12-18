<script lang="ts">
  // Link a Shelf collection to one of the reader's Semble or Margin collections,
  // which the server then keeps in step both ways (services/shelf-link.ts). The
  // reader picks a provider, then one of their collections there or a new one
  // named after this one. The foreign collection is public, so the dialog says
  // so before anything is linked, and says that uploads stay behind.
  //
  // With no `collection`, it imports instead: the reader picks one of their
  // collections there, and it comes in as a new Shelf collection, linked.
  //
  // Or to the reader's public bookmarks with one tag (provider 'bookmarks'): the
  // shared bookmark records kipclip and other apps write, where a tag stands in
  // for a collection (services/bookmark-tags.ts). Importing one makes a new
  // collection named after the tag.
  //
  // With `everything`, it links the Shelf's Everything, so every save: the
  // reader's whole Library becomes that collection (the save backing,
  // services/backing/), and the saves already here are copied in, in the
  // background.
  import { page } from '$app/state';
  import Modal from '$lib/components/common/Modal.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { api, ScopeUpgradeError } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { shelfStore, uploadsStay } from '$lib/stores/shelf.svelte';
  import type { ShelfCollection } from '$lib/types';
  import { integrationLabel } from '$lib/types';
  import type { ShelfLinkProvider } from '$lib/types';
  import { docsUrl } from '$lib/constants/docs';

  interface Props {
    open: boolean;
    /** The Shelf collection to link; absent to import one as a new collection. */
    collection?: ShelfCollection;
    onclose: () => void;
    /** After an import, with the new Shelf collection's id. */
    onimported?: (id: string) => void;
    /** Link every save (Everything) rather than one collection. */
    everything?: boolean;
    /** With `everything`: where a provider's grant comes back to. */
    returnUrl?: string;
  }

  let { open, collection, onclose, onimported, everything = false, returnUrl }: Props = $props();
  let importing = $derived(!collection && !everything);

  type Provider = ShelfLinkProvider;
  // Everything can't be a tag: backing the whole Library is Semble or Margin only.
  let providers = $derived<Provider[]>(
    everything ? ['semble', 'margin'] : ['semble', 'margin', 'bookmarks']
  );

  let provider = $state<Provider>('semble');
  // Two kinds of thing to link to, named for what they are rather than for one
  // app: a collection in an Atmospheric app (Semble, Margin), or the reader's
  // bookmarks in the shared format (kipclip, Sill), where a tag is the collection.
  let kind = $derived<'collection' | 'bookmarks'>(
    provider === 'bookmarks' ? 'bookmarks' : 'collection'
  );
  // The app last picked for a collection, so switching kinds back keeps it.
  let app = $state<'semble' | 'margin'>('semble');
  // provider 'bookmarks': the tag to link (kipclip's reading list is "toread").
  let tag = $state('');
  let tagValue = $derived(tag.trim().replace(/^#+/, '').trim().toLowerCase());
  // '' = make a new collection named after this one.
  let chosenUri = $state('');
  let search = $state('');
  let scopes = $state<Record<Provider, boolean> | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);

  // Each foreign collection links to one Shelf collection, so those already
  // linked aren't offered again; nor is the one backing the whole Library,
  // which the server refuses.
  let linkedUris = $derived(
    new Set(
      [
        ...shelfStore.collections.map((c) => c.link?.uri),
        provider !== 'bookmarks' && saveBackingStore.backing?.provider === provider
          ? saveBackingStore.backing.collectionUri
          : null,
      ].filter((u): u is string => !!u)
    )
  );
  let all = $derived(
    provider === 'bookmarks'
      ? []
      : collectionsStore.collections[provider].filter((c) => !linkedUris.has(c.uri))
  );
  // Tags already linked to a Shelf collection, which the server refuses again.
  let linkedTags = $derived(
    new Set(
      shelfStore.collections
        .filter((c) => c.link?.provider === 'bookmarks' && c.id !== collection?.id)
        .map((c) => c.link?.tag)
    )
  );
  let tagTaken = $derived(provider === 'bookmarks' && linkedTags.has(tagValue));
  let tagReady = $derived(
    provider !== 'bookmarks' || (tagValue.length > 0 && tagValue.length <= 64 && !tagTaken)
  );
  // Readers can keep hundreds of collections: alphabetical, so a name stays
  // where you'd look for it, narrowed by name or description as you type.
  let sorted = $derived(
    [...all].sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })
    )
  );
  let filtered = $derived.by(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (c) =>
        (c.name || '').toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q)
    );
  });
  let granted = $derived(scopes?.[provider] ?? false);
  // What linking does with what's here, so a collection of uploads doesn't
  // look broken when nothing shows up over there.
  let split = $derived(
    open && collection ? shelfStore.linkSplit(collection.id) : { linkable: 0, uploads: 0, other: 0 }
  );
  let articles = $derived(split.linkable === 1 ? '1 article' : `${split.linkable} articles`);

  // Each open starts fresh, and asks which providers Skyreader may write to.
  $effect(() => {
    if (!open) return;
    provider = 'semble';
    app = 'semble';
    chosenUri = '';
    search = '';
    tag = '';
    error = null;
    scopes = null;
    if (!saveBackingStore.loaded) void saveBackingStore.load();
    api
      .getIntegrationStatus()
      .then(
        (status) =>
          (scopes = {
            semble: status.scopeStatus.semble,
            margin: status.scopeStatus.margin,
            bookmarks: status.scopeStatus.bookmarks ?? false,
          })
      )
      .catch(() => (scopes = { semble: false, margin: false, bookmarks: false }));
  });

  $effect(() => {
    if (open && granted && provider !== 'bookmarks') void collectionsStore.loadAndRefresh(provider);
  });

  function choose(next: Provider) {
    if (next === provider) return;
    if (next !== 'bookmarks') app = next;
    provider = next;
    chosenUri = '';
    search = '';
    error = null;
  }

  async function submit() {
    if (busy || !granted || !tagReady) return;
    busy = true;
    error = null;
    try {
      if (provider === 'bookmarks') {
        if (collection) {
          await shelfStore.link(collection.id, 'bookmarks', undefined, tagValue);
          onclose();
          return;
        }
        const id = await shelfStore.importBookmarkTag(tagValue);
        if (!id) {
          error = "Couldn't make the collection here.";
          return;
        }
        onclose();
        onimported?.(id);
        return;
      }
      if (everything) {
        const res = await api.setBacking({
          action: 'enable',
          provider,
          collectionUri: chosenUri || undefined,
        });
        saveBackingStore.set(res.backing);
        if (!chosenUri) void collectionsStore.invalidate(provider);
        // The server copies what's already saved in the background, at the
        // pace the reader's PDS allows; the line under Everything shows it.
        await api
          .backingCopy('copyLibrary')
          .catch(() =>
            toastStore.update(
              toastStore.add(''),
              'error',
              "Linked, but the saves already here weren't queued. Choose Copy them in to try again."
            )
          );
        onclose();
        // The Saved list now reads through the collection; its load runs the
        // first sync, so pick up that time after.
        void savesStore
          .load()
          .then(() => saveBackingStore.load())
          .catch(() => {});
        return;
      }
      if (!collection) {
        const chosen = all.find((c) => c.uri === chosenUri);
        if (!chosen) {
          chosenUri = '';
          error = 'That collection is no longer there. Pick another.';
          return;
        }
        const id = await shelfStore.importLinked(
          provider,
          chosen.uri,
          chosen.name ?? '',
          chosen.description ?? null
        );
        if (!id) {
          error = "Couldn't make the collection here.";
          return;
        }
        onclose();
        onimported?.(id);
        return;
      }
      await shelfStore.link(collection.id, provider, chosenUri || undefined);
      if (!chosenUri) void collectionsStore.invalidate(provider);
      onclose();
    } catch (e) {
      if (e instanceof ScopeUpgradeError) {
        scopes = {
          ...(scopes ?? { semble: false, margin: false, bookmarks: false }),
          [provider]: false,
        };
        error =
          provider === 'bookmarks'
            ? 'Tagging your bookmarks needs your permission first.'
            : `${integrationLabel(provider)} needs your permission first.`;
      } else {
        error =
          e instanceof Error && e.message
            ? e.message
            : importing
              ? "Couldn't import the collection."
              : "Couldn't link the collection.";
      }
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  {open}
  onclose={() => !busy && onclose()}
  title={importing
    ? 'Import from the Atmosphere'
    : everything
      ? 'Link to Semble or Margin'
      : 'Link to the Atmosphere'}
  icon="link"
  description={importing
    ? 'It comes in as a new collection, and stays in step both ways.'
    : everything
      ? 'Every save, in a collection there. Add here or there, and it shows up in both.'
      : 'Add here or there, and it shows up in both.'}
  maxWidth="440px"
>
  {#if !everything}
    <div
      class="providers"
      role="radiogroup"
      aria-label={importing ? 'What to import' : 'What to link to'}
    >
      {#each [['collection', 'Atmospheric collection'], ['bookmarks', 'Atmospheric bookmarks']] as const as [k, label] (k)}
        <button
          type="button"
          role="radio"
          aria-checked={kind === k}
          class="provider"
          class:selected={kind === k}
          onclick={() => choose(k === 'bookmarks' ? 'bookmarks' : app)}
          disabled={busy}
        >
          {label}
        </button>
      {/each}
    </div>
  {/if}
  {#if kind === 'collection'}
    <div class="apps" role="radiogroup" aria-label="Which app">
      {#each providers.filter((p) => p !== 'bookmarks') as p (p)}
        <button
          type="button"
          role="radio"
          aria-checked={provider === p}
          class="app"
          class:selected={provider === p}
          onclick={() => choose(p)}
          disabled={busy}
        >
          {integrationLabel(p as 'semble' | 'margin')}
        </button>
      {/each}
    </div>
  {/if}

  {#if scopes === null}
    <p class="muted">Checking permissions…</p>
  {:else if !granted && provider === 'bookmarks'}
    <p class="muted">
      {importing ? 'Importing' : 'Linking'} needs permission to add and remove tags on your public bookmarks.
    </p>
    <button
      type="button"
      class="primary-btn"
      onclick={() =>
        auth.grantPermissions(['bookmarks'], returnUrl ?? page.url.pathname + page.url.search)}
      disabled={auth.grantingPermissions}
    >
      Allow access to your bookmarks
    </button>
  {:else if provider === 'bookmarks'}
    <label class="tag-field">
      <span class="tag-label">Tag</span>
      <input
        class="search"
        type="text"
        placeholder="toread"
        maxlength="64"
        autocomplete="off"
        spellcheck="false"
        bind:value={tag}
        disabled={busy}
      />
    </label>
    <p class="split">
      Your bookmarks with this tag come {importing ? 'in as a new collection' : 'here'}, from
      kipclip, Sill and other bookmark apps.
      {#if !importing && split.linkable > 0}
        {articles} here will get the tag.
      {/if}
      <a href={docsUrl('shelfBookmarks')} target="_blank" rel="noopener noreferrer">How it works</a>
    </p>
    {#if tagTaken}
      <p class="error" role="alert">Another collection is already linked to “{tagValue}”.</p>
    {/if}
    <p class="notice">
      <strong>Atmospheric bookmarks are public.</strong>
      Highlights and notes stay in Skyreader{#if !importing && split.uploads > 0}, and so {split.uploads ===
        1
          ? 'does 1 uploaded file'
          : `do ${split.uploads} uploaded files`}{/if}.
    </p>
  {:else if !granted}
    <p class="muted">
      {importing ? 'Importing' : 'Linking'} needs permission to write to your {integrationLabel(
        provider
      )} collections.
    </p>
    <button
      type="button"
      class="primary-btn"
      onclick={() =>
        auth.grantPermissions([provider], returnUrl ?? page.url.pathname + page.url.search)}
      disabled={auth.grantingPermissions}
    >
      Allow {integrationLabel(provider)} access
    </button>
  {:else}
    {#if all.length > 0}
      <input
        class="search"
        type="search"
        placeholder="Search your {integrationLabel(provider)} collections…"
        aria-label="Search your collections"
        bind:value={search}
      />
    {/if}
    <div class="choices" role="radiogroup" aria-label="Choose a collection">
      {#if !importing}
        <label class="choice" class:selected={chosenUri === ''}>
          <input type="radio" value="" bind:group={chosenUri} disabled={busy} />
          <Icon name="folder-plus" size={16} />
          <span class="choice-text">
            <span class="choice-name">New collection</span>
            <span class="choice-meta"
              >“{collection?.name ?? 'Skyreader Queue'}” in {integrationLabel(provider)}</span
            >
          </span>
        </label>
      {/if}

      {#if collectionsStore.loading[provider] && all.length === 0}
        <p class="muted">Loading your collections…</p>
      {:else if importing && all.length === 0}
        <p class="muted">
          {collectionsStore.error[provider]
            ? `Couldn't load your ${integrationLabel(provider)} collections.`
            : `No ${integrationLabel(provider)} collections to import.`}
        </p>
      {:else if all.length > 0}
        <div class="list">
          {#each filtered as c (c.uri)}
            <label class="choice" class:selected={chosenUri === c.uri}>
              <input type="radio" value={c.uri} bind:group={chosenUri} disabled={busy} />
              <Icon name="folder" size={16} />
              <span class="choice-text">
                <span class="choice-name">{c.name || 'Untitled'}</span>
                {#if c.description}<span class="choice-meta">{c.description}</span>{/if}
              </span>
            </label>
          {:else}
            <p class="muted small">No collections match “{search.trim()}”.</p>
          {/each}
        </div>
      {/if}
    </div>

    {#if everything}
      <p class="split">
        Your saves will be added to {integrationLabel(provider)} in the background{#if chosenUri},
          and what's already in it comes here{/if}. What you save from now on goes there too.
      </p>
    {:else if split.linkable > 0 || split.uploads > 0 || split.other > 0}
      <p class="split">
        {#if split.linkable > 0}
          {#if chosenUri}
            {articles} here will join it, and what's already in it comes here.
          {:else}
            {articles} will be added to {integrationLabel(provider)}.
          {/if}
        {:else if split.other === 0}
          Everything here is an uploaded file, so nothing will be added to {integrationLabel(
            provider
          )} yet. Articles you add later will be.
        {:else}
          Nothing here can be added to {integrationLabel(provider)} yet. Articles you add later will be.
        {/if}
        {#if split.linkable > 0 && split.uploads > 0}
          {uploadsStay(split.uploads)} in Skyreader.
        {/if}
      </p>
    {/if}

    <p class="notice">
      <strong>The {integrationLabel(provider)} collection is public.</strong>
      {#if everything}
        Anyone can see what you save. Your highlights and notes stay in Skyreader, and saved
        newsletters and uploaded files stay private.
      {:else}
        Highlights and notes stay in Skyreader.
      {/if}
    </p>
  {/if}

  {#if error}
    <p class="error" role="alert">{error}</p>
  {/if}

  {#snippet footer()}
    <div class="actions">
      <button type="button" class="text-btn" onclick={onclose} disabled={busy}>Cancel</button>
      <button
        type="button"
        class="primary-btn"
        onclick={submit}
        disabled={busy ||
          !granted ||
          !tagReady ||
          (importing && provider !== 'bookmarks' && (!chosenUri || shelfStore.loading))}
      >
        {#if importing}{busy ? 'Importing…' : 'Import collection'}{:else}{busy
            ? 'Linking…'
            : 'Link collection'}{/if}
      </button>
    </div>
  {/snippet}
</Modal>

<style>
  .providers {
    display: flex;
    gap: 0.25rem;
    padding: 0.2rem;
    margin-bottom: 1rem;
    border-radius: 8px;
    background: var(--color-bg-secondary);
  }

  .provider {
    flex: 1;
    padding: 0.4rem 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .provider.selected {
    background: var(--color-bg);
    color: var(--color-text);
  }

  /* Which app, under "Atmospheric collection": a quieter second choice. */
  .apps {
    display: flex;
    gap: 0.4rem;
    margin-bottom: 1rem;
  }

  .providers + .apps {
    margin-top: -0.25rem;
  }

  .app {
    padding: 0.25rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .app.selected {
    border-color: var(--color-primary);
    color: var(--color-primary);
  }

  .split a {
    color: var(--color-primary);
  }

  .choices {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .choice {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    padding: 0.5rem 0.65rem;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .choice.selected {
    border-color: var(--color-primary);
    color: var(--color-primary);
  }

  .choice input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .choice:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .choice-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .choice-name {
    color: var(--color-text);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .choice-meta {
    overflow: hidden;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    max-height: min(18rem, 40vh);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .search {
    width: 100%;
    margin-bottom: 0.5rem;
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-sm);
  }

  .tag-field {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .tag-label {
    color: var(--color-text);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .split {
    margin: 1rem 0 0;
    color: var(--color-text);
    font-size: var(--text-sm);
    line-height: 1.45;
  }

  .split + .notice {
    margin-top: 0.5rem;
  }

  .notice {
    margin: 1rem 0 0;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: 1.45;
  }

  .notice strong {
    color: var(--color-text);
  }

  .muted {
    margin: 0.25rem 0 0.75rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .muted.small {
    margin: 0.25rem 0 0;
    font-size: var(--text-xs);
  }

  .error {
    margin: 0.75rem 0 0;
    color: var(--color-error);
    font-size: var(--text-sm);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .text-btn {
    padding: 0.375rem 0.5rem;
    border: none;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .text-btn:hover:not(:disabled) {
    color: var(--color-text);
    background: var(--color-bg-secondary);
  }

  .primary-btn {
    padding: 0.375rem 0.875rem;
    border: none;
    border-radius: 6px;
    background: var(--color-primary);
    color: #fff;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .primary-btn:disabled,
  .text-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
