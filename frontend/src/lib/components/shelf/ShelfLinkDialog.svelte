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
  import { collectionsStore, type CollectionEntry } from '$lib/stores/collections.svelte';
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
  type App = 'semble' | 'margin';
  const APPS: App[] = ['semble', 'margin'];

  // Two kinds of thing to link to, named for what they are rather than for one
  // app: a collection in an Atmospheric app (Semble, Margin), or the reader's
  // bookmarks in the shared format (kipclip, Sill), where a tag is the collection.
  // Everything can't be a tag: backing the whole Library is a collection only.
  let kind = $state<'collection' | 'bookmarks'>('collection');
  // Collections from both apps sit in one list, grouped by app. '' = make a new
  // collection named after this one, in `newApp`.
  let chosenUri = $state('');
  let newApp = $state<App>('semble');
  // Once the reader picks the new collection's app, stop defaulting it.
  let newAppPicked = false;
  // provider 'bookmarks': the tag to link (kipclip's reading list is "toread").
  // A tag the reader already uses, picked from the list; '' = the typed `tag`.
  let tagChoice = $state('');
  let tag = $state('');
  let tagValue = $derived(tagChoice || tag.trim().replace(/^#+/, '').trim().toLowerCase());
  // The tags on the reader's bookmarks, read once a dialog when they're asked for.
  let knownTags = $state<Array<{ tag: string; count: number }> | null>(null);
  let tagsFailed = $state(false);
  let tagsAsked = false;
  // Bumped each open, so a listing from an earlier open can't land in this one.
  let tagsAsk = 0;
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
        saveBackingStore.backing && 'collectionUri' in saveBackingStore.backing
          ? saveBackingStore.backing.collectionUri
          : null,
      ].filter((u): u is string => !!u)
    )
  );
  let available = $derived(
    Object.fromEntries(
      APPS.map((a) => [a, collectionsStore.collections[a].filter((c) => !linkedUris.has(c.uri))])
    ) as Record<App, CollectionEntry[]>
  );
  // The app the chosen collection lives in, from its record type: a pick that
  // has since dropped out of the list still names its own app.
  let chosenApp = $derived<App>(
    chosenUri.includes('/at.margin.collection/')
      ? 'margin'
      : chosenUri.includes('/network.cosmik.collection/')
        ? 'semble'
        : newApp
  );
  let provider = $derived<Provider>(kind === 'bookmarks' ? 'bookmarks' : chosenApp);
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
  let groups = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return APPS.map((app) => ({
      app,
      granted: scopes?.[app] ?? false,
      total: available[app].length,
      items: [...available[app]]
        .sort((a, b) =>
          (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })
        )
        .filter(
          (c) =>
            !q ||
            (c.name || '').toLowerCase().includes(q) ||
            (c.description || '').toLowerCase().includes(q)
        ),
    }));
  });
  let anyCollections = $derived(groups.some((g) => g.granted && g.total > 0));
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
    kind = 'collection';
    chosenUri = '';
    newApp = 'semble';
    newAppPicked = false;
    search = '';
    tag = '';
    tagChoice = '';
    knownTags = null;
    tagsFailed = false;
    tagsAsked = false;
    tagsAsk++;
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
    if (!open || !scopes) return;
    for (const app of APPS) if (scopes[app]) void collectionsStore.loadAndRefresh(app);
  });

  // A new collection goes where the reader already keeps theirs: Margin when
  // that's all they have (or all Skyreader may write to), Semble otherwise.
  $effect(() => {
    if (!open || !scopes || newAppPicked) return;
    // Wait for the lists, so the default doesn't flip as one arrives.
    if (APPS.some((a) => scopes![a] && collectionsStore.loading[a])) return;
    const has = (a: App) => scopes![a] && collectionsStore.collections[a].length > 0;
    newApp =
      (has('margin') && !has('semble')) || (scopes.margin && !scopes.semble) ? 'margin' : 'semble';
  });

  $effect(() => {
    // Not before the grant: granting leaves the page, and the listing with it.
    if (!open || kind !== 'bookmarks' || tagsAsked || !scopes?.bookmarks) return;
    tagsAsked = true;
    const ask = tagsAsk;
    api
      .getBookmarkTags()
      .then((res) => {
        if (ask === tagsAsk) knownTags = res.tags;
      })
      .catch(() => {
        if (ask !== tagsAsk) return;
        knownTags = [];
        tagsFailed = true;
      });
  });
  // Tags to offer: not one already linked to another collection, narrowed by search.
  let shownTags = $derived.by(() => {
    const q = search.trim().replace(/^#+/, '').toLowerCase();
    return (knownTags ?? []).filter((t) => !linkedTags.has(t.tag) && (!q || t.tag.includes(q)));
  });
  const bookmarkCount = (n: number) => (n === 1 ? '1 bookmark' : `${n} bookmarks`);

  function chooseKind(next: 'collection' | 'bookmarks') {
    if (next === kind) return;
    kind = next;
    search = '';
    error = null;
  }

  async function submit() {
    if (busy || !granted || !tagReady) return;
    // From here the app is the reader's: a refused grant or a refreshed list
    // mustn't move a new collection to the other one.
    newAppPicked = true;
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
        const chosen = available[chosenApp].find((c) => c.uri === chosenUri);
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
      ? 'Every save, in a collection there.'
      : undefined}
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
          onclick={() => chooseKind(k)}
          disabled={busy}
        >
          {label}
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
    {#if knownTags && knownTags.length > 0}
      <input
        class="search"
        type="search"
        placeholder="Search your tags…"
        aria-label="Search your tags"
        bind:value={search}
      />
    {/if}
    <div class="choices" role="radiogroup" aria-label="Choose a tag">
      <div class="choice new" class:selected={tagChoice === ''}>
        <label class="new-label">
          <input type="radio" value="" bind:group={tagChoice} disabled={busy} />
          <Icon name="plus" size={16} />
          <span class="choice-text">
            <span class="choice-name">New tag</span>
          </span>
        </label>
        <input
          class="tag-input"
          type="text"
          placeholder="Tag name"
          aria-label="New tag name"
          maxlength="64"
          autocomplete="off"
          spellcheck="false"
          bind:value={tag}
          onfocus={() => (tagChoice = '')}
          disabled={busy}
        />
      </div>
      {#if knownTags === null}
        <p class="muted small">Loading your tags…</p>
      {:else if tagsFailed}
        <p class="muted small">Couldn't load your tags. You can still type one.</p>
      {:else if knownTags.length > 0}
        <div class="list">
          {#each shownTags as t (t.tag)}
            <label class="choice" class:selected={tagChoice === t.tag}>
              <input type="radio" value={t.tag} bind:group={tagChoice} disabled={busy} />
              <Icon name="tag" size={16} />
              <span class="choice-text">
                <span class="choice-name">{t.tag}</span>
                <span class="choice-meta">{bookmarkCount(t.count)}</span>
              </span>
            </label>
          {:else}
            <p class="muted small">
              {search.trim()
                ? `No tags match “${search.trim()}”.`
                : 'Your other tags are each linked to a collection already.'}
            </p>
          {/each}
        </div>
      {/if}
    </div>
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
      <Icon name="globe" size={14} />
      <span>
        <strong>Atmospheric bookmarks are public.</strong>
        Highlights and notes stay in Skyreader{#if !importing && split.uploads > 0}, and so {split.uploads ===
          1
            ? 'does 1 uploaded file'
            : `do ${split.uploads} uploaded files`}{/if}.
      </span>
    </p>
  {:else}
    {#if anyCollections}
      <input
        class="search"
        type="search"
        placeholder="Search your collections…"
        aria-label="Search your collections"
        bind:value={search}
      />
    {/if}
    <div class="choices" role="radiogroup" aria-label="Choose a collection">
      {#if !importing}
        <div class="choice new" class:selected={chosenUri === ''}>
          <label class="new-label">
            <input type="radio" value="" bind:group={chosenUri} disabled={busy} />
            <Icon name="folder-plus" size={16} />
            <span class="choice-text">
              <span class="choice-name">New collection</span>
              <span class="choice-meta">“{collection?.name ?? 'Skyreader Queue'}”</span>
            </span>
          </label>
          <span class="new-app-wrap">
            <span class="new-app-mark" aria-hidden="true"><Icon name={newApp} size={14} /></span>
            <select
              class="new-app"
              aria-label="Make the new collection in"
              bind:value={newApp}
              onfocus={() => (chosenUri = '')}
              onchange={() => {
                newAppPicked = true;
                chosenUri = '';
              }}
              disabled={busy}
            >
              {#each APPS as a (a)}
                <option value={a}>in {integrationLabel(a)}</option>
              {/each}
            </select>
            <span class="new-app-caret" aria-hidden="true"
              ><Icon name="chevron-down" size={14} /></span
            >
          </span>
        </div>
      {/if}

      <div class="list">
        {#each groups as g (g.app)}
          <div class="group" role="group" aria-label="{integrationLabel(g.app)} collections">
            <div class="group-head">
              <Icon name={g.app} size={14} />
              {integrationLabel(g.app)}
            </div>
            {#if !g.granted}
              <button
                type="button"
                class="allow-btn"
                onclick={() =>
                  auth.grantPermissions([g.app], returnUrl ?? page.url.pathname + page.url.search)}
                disabled={auth.grantingPermissions}
              >
                Allow {integrationLabel(g.app)} access
              </button>
            {:else if collectionsStore.loading[g.app] && g.total === 0}
              <p class="muted small">Loading…</p>
            {:else if collectionsStore.error[g.app] && g.total === 0}
              <p class="muted small">Couldn't load your {integrationLabel(g.app)} collections.</p>
            {:else if g.total === 0}
              <p class="muted small">No collections{importing ? ' to import' : ''}.</p>
            {:else}
              {#each g.items as c (c.uri)}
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
            {/if}
          </div>
        {/each}
      </div>
    </div>

    {#if !granted}
      <p class="split">
        {importing ? 'Importing' : 'Linking'} needs permission to write to your {integrationLabel(
          chosenApp
        )} collections.
      </p>
    {:else if everything}
      <p class="split">
        Your saves will be added to {integrationLabel(chosenApp)} in the background{#if chosenUri},
          and what's already in it comes here{/if}. What you save from now on goes there too.
      </p>
    {:else if split.linkable > 0 || split.uploads > 0 || split.other > 0}
      <p class="split">
        {#if split.linkable > 0}
          {#if chosenUri}
            {articles} here will join it, and what's already in it comes here.
          {:else}
            {articles} will be added to {integrationLabel(chosenApp)}.
          {/if}
        {:else if split.other === 0}
          Everything here is an uploaded file, so nothing will be added to {integrationLabel(
            chosenApp
          )} yet. Articles you add later will be.
        {:else}
          Nothing here can be added to {integrationLabel(chosenApp)} yet. Articles you add later will
          be.
        {/if}
        {#if split.linkable > 0 && split.uploads > 0}
          {uploadsStay(split.uploads)} in Skyreader.
        {/if}
      </p>
    {/if}

    <p class="notice">
      <Icon name="globe" size={14} />
      <span>
        <strong>The {integrationLabel(chosenApp)} collection is public.</strong>
        {#if everything}
          Anyone can see what you save. Your highlights and notes stay in Skyreader, and saved
          newsletters and uploaded files stay private.
        {:else}
          Highlights and notes stay in Skyreader.
        {/if}
      </span>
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
    display: flex;
    gap: 0.4rem;
    align-items: baseline;
    margin: 1rem 0 0;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: 1.45;
  }

  .notice :global(svg) {
    flex-shrink: 0;
    position: relative;
    top: 2px;
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
  }

  .group + .group {
    margin-top: 0.5rem;
  }

  .group-head {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    padding: 0.25rem 0.1rem 0;
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
  }

  .allow-btn {
    align-self: flex-start;
    padding: 0.35rem 0.7rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: none;
    color: var(--color-primary);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .new-label {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 0.6rem;
    min-width: 0;
    cursor: pointer;
  }

  .new-label input {
    position: absolute;
    opacity: 0;
    pointer-events: none;
  }

  .choice.new:has(input[type='radio']:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  /* .choice hides its radio input; this one is a text field, shown. */
  .choice .tag-input {
    position: static;
    opacity: 1;
    pointer-events: auto;
    flex: 0 1 11rem;
    min-width: 0;
    padding: 0.3rem 0.5rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-sm);
  }

  /* The new collection's app: a menu that looks like one (app mark, caret). */
  .new-app-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    margin-left: auto;
    flex-shrink: 0;
  }

  .new-app {
    appearance: none;
    -webkit-appearance: none;
    padding: 0.3rem 1.8rem 0.3rem 1.85rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .new-app:hover:not(:disabled) {
    border-color: var(--color-text-secondary);
  }

  .new-app:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .new-app-mark,
  .new-app-caret {
    position: absolute;
    display: flex;
    pointer-events: none;
  }

  .new-app-mark {
    left: 0.55rem;
  }

  .new-app-caret {
    right: 0.5rem;
    color: var(--color-text-secondary);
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
