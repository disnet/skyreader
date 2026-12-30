<script lang="ts">
  // Bring in a collection the reader keeps in another app, or their public bookmarks
  // with one tag: it becomes a Shelf collection, public there as it was, and the two
  // stay in step (the server's services/shelf-link.ts).
  import Modal from '$lib/components/common/Modal.svelte';
  import { docsUrl } from '$lib/constants/docs';
  import { api, ScopeUpgradeError } from '$lib/services/api';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
  import { SHELF_PATH } from '$lib/utils/viewNav';
  import KeptPicker from './KeptPicker.svelte';
  import type { AppScopes, KeptIn } from './keptIn';

  interface Props {
    onclose: () => void;
    /** With the new Shelf collection's id. */
    onBrought: (id: string) => void;
  }

  let { onclose, onBrought }: Props = $props();

  let kept = $state<KeptIn | null>(null);
  let scopes = $state<AppScopes | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);

  // For which ones have a collection here already.
  if (!saveBackingStore.loaded) void saveBackingStore.load();
  api.getIntegrationStatus().then(
    ({ scopeStatus: { semble, margin, bookmarks = false } }) =>
      (scopes = { semble, margin, bookmarks }),
    () => (error = "Couldn't reach Skyreader. Try again.")
  );

  async function bring() {
    if (!kept || busy) return;
    busy = true;
    error = null;
    try {
      const id =
        kept.provider === 'bookmarks'
          ? await shelfStore.importBookmarkTag(kept.tag!)
          : await shelfStore.importLinked(
              kept.provider,
              kept.uri!,
              kept.name ?? '',
              kept.description ?? null
            );
      if (id) return onBrought(id);
      error = "Couldn't make the collection here.";
    } catch (e) {
      if (e instanceof ScopeUpgradeError && scopes) {
        scopes = { ...scopes, [kept.provider]: false };
        kept = null;
      } else error = e instanceof Error && e.message ? e.message : "Couldn't bring it in.";
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  open
  onclose={() => !busy && onclose()}
  title="Bring in a collection"
  icon="folder-plus"
  maxWidth="440px"
>
  <p>
    One you already keep in another app. It stays public there, and the two stay in step.
    <a href={docsUrl('shelfCollections')} target="_blank" rel="noopener noreferrer">Learn more</a>
  </p>
  {#if scopes}
    <KeptPicker bind:kept {scopes} returnUrl={SHELF_PATH} disabled={busy} />
  {:else if !error}
    <p>Loading…</p>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#snippet footer()}
    <button type="button" class="btn btn-secondary" onclick={onclose} disabled={busy}>Cancel</button
    >
    <button
      type="button"
      class="btn btn-primary"
      onclick={bring}
      disabled={busy || !kept || shelfStore.loading}
    >
      {busy ? 'Bringing it in…' : 'Bring it in'}
    </button>
  {/snippet}
</Modal>

<style>
  p {
    margin: 0 0 1rem;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
  }

  a {
    color: var(--color-primary);
  }

  .error {
    color: var(--color-error);
  }
</style>
