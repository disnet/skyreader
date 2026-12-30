<script lang="ts">
  // Share a collection: it goes to a new one on Semble or Margin, in public, kept in
  // step with this one, and its owner reads along. Asked first, as it makes something
  // public. Linking to one they already have is the link dialog's (`onLink`).
  import { page } from '$app/state';
  import Modal from '$lib/components/common/Modal.svelte';
  import { docsUrl } from '$lib/constants/docs';
  import { api, ScopeUpgradeError } from '$lib/services/api';
  import { readAlong } from '$lib/services/readAlong';
  import { auth } from '$lib/stores/auth.svelte';
  import { collectionsStore } from '$lib/stores/collections.svelte';
  import { shelfStore, uploadsStay } from '$lib/stores/shelf.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { integrationLabel, type ShelfCollection } from '$lib/types';
  import { copySharedLink } from '$lib/utils/sharedCollection';

  interface Props {
    open: boolean;
    collection: ShelfCollection;
    /** Back from allowing it: what they'd chosen, as `share` in the address had it. */
    start?: string | null;
    onclose: () => void;
    /** It's shared now. */
    onShared: () => void;
    /** Use a collection, or a tag on their bookmarks, that they already have. */
    onLink: () => void;
  }

  let { open, collection, start = null, onclose, onShared, onLink }: Props = $props();

  type App = 'semble' | 'margin';
  const APPS: { value: App; about: string }[] = [
    { value: 'semble', about: 'An app for collecting links' },
    { value: 'margin', about: 'An app for notes on web pages' },
  ];

  let app = $state<App>('semble');
  let anyone = $state(false);
  let scopes = $state<Record<App, boolean> | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);

  let split = $derived(shelfStore.linkSplit(collection.id));

  $effect(() => {
    if (!open) return;
    app = start === 'margin' ? 'margin' : 'semble';
    anyone = start === 'semble-open';
    error = null;
    scopes = null;
    api
      .getIntegrationStatus()
      .then(({ scopeStatus: { semble, margin } }) => (scopes = { semble, margin }))
      // Sharing says so if it turns out they haven't allowed it.
      .catch(() => (scopes = { semble: true, margin: true }));
  });

  let allowed = $derived(scopes?.[app] ?? true);

  async function share(e: SubmitEvent) {
    e.preventDefault();
    if (busy || !scopes) return;
    if (!allowed) {
      const url = new URL(page.url);
      url.searchParams.set('collection', collection.id);
      url.searchParams.set('share', app === 'semble' && anyone ? 'semble-open' : app);
      return auth.grantPermissions([app], url.pathname + url.search);
    }
    busy = true;
    error = null;
    const { id } = collection;
    try {
      await shelfStore.link(
        id,
        app,
        undefined,
        undefined,
        app === 'semble' && anyone ? 'open' : 'closed'
      );
    } catch (err) {
      if (err instanceof ScopeUpgradeError) scopes = { ...scopes, [app]: false };
      else error = err instanceof Error && err.message ? err.message : "Couldn't share it.";
      busy = false;
      return;
    }
    void collectionsStore.invalidate(app);
    const uri = shelfStore.find(id)?.link?.uri;
    // It's shared either way: if this fails it says so, and its page offers it again.
    const on =
      uri &&
      (await api.getRoom(uri).then(
        (room) => readAlong(room),
        () => false
      ));
    busy = false;
    onShared();
    if (!uri) return;
    toastStore.update(
      toastStore.add('', 'shelf'),
      'success',
      on ? 'Shared. Send people the link' : 'Shared. You’re not shown as reading along yet',
      { label: 'Copy link', run: () => copySharedLink(uri) }
    );
  }
</script>

<Modal
  {open}
  onclose={() => !busy && onclose()}
  title="Share “{collection.name}”"
  icon="users"
  maxWidth="440px"
>
  <form id="share-collection" onsubmit={share}>
    <p>
      Anyone can then read it, and see who’s reading along, you included. Nothing else on your Shelf
      is shown.
    </p>
    {#if split.uploads > 0}
      <p>{uploadsStay(split.uploads)} with you. Only pages with a web address are shared.</p>
    {/if}
    <fieldset disabled={busy}>
      <legend>Where it’s kept</legend>
      {#each APPS as option (option.value)}
        <label>
          <input type="radio" value={option.value} bind:group={app} />
          <span>{integrationLabel(option.value)}<small>{option.about}</small></span>
        </label>
      {/each}
    </fieldset>
    {#if app === 'semble'}
      <fieldset disabled={busy}>
        <legend>Who can add to it</legend>
        <label>
          <input type="radio" value={false} bind:group={anyone} />
          <span>Only you</span>
        </label>
        <label>
          <input type="radio" value={true} bind:group={anyone} />
          <span>Anyone</span>
        </label>
      </fieldset>
    {/if}
    {#if !allowed}
      <p>Skyreader needs your permission to write to {integrationLabel(app)} first.</p>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <p class="quiet">
      <button type="button" onclick={onLink} disabled={busy}>
        Link to a collection or bookmark tag you already have
      </button>
      <a href={docsUrl('sharedCollections')} target="_blank" rel="noopener noreferrer">Learn more</a
      >
    </p>
  </form>
  {#snippet footer()}
    <div class="actions">
      <button type="button" class="btn btn-secondary" onclick={onclose} disabled={busy}>
        Cancel
      </button>
      <button
        type="submit"
        form="share-collection"
        class="btn btn-primary"
        disabled={busy || !scopes || auth.grantingPermissions}
      >
        {busy ? 'Sharing…' : allowed ? 'Share' : `Allow ${integrationLabel(app)}`}
      </button>
    </div>
  {/snippet}
</Modal>

<style>
  p {
    margin: 0 0 1rem;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
  }

  fieldset {
    margin: 0 0 1rem;
    padding: 0;
    border: none;
  }

  legend {
    padding: 0;
    margin-bottom: 0.375rem;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }

  label {
    display: flex;
    gap: 0.625rem;
    align-items: baseline;
    padding: 0.375rem 0;
    font-size: var(--text-md);
    cursor: pointer;
  }

  input {
    accent-color: var(--color-primary);
  }

  small {
    display: block;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .quiet {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    margin: 0;
    font-size: var(--text-sm);
  }

  .quiet button,
  .quiet a {
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    text-align: left;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }

  .error {
    color: var(--color-error);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
</style>
