<script lang="ts">
  // Saves the reader deleted, or another app removed from their private space, kept
  // 30 days so they can be put back (backend services/saved-trash.ts). Shown in
  // Settings → Saved articles under the private space line; nothing at all when empty.
  import { onMount } from 'svelte';
  import { api } from '$lib/services/api';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import { RESTORE_BATCH } from '$lib/utils/deleteSaves';
  import { savedTrashIntro, trashedSaveLabel, type TrashedSave } from '$lib/utils/spaceBackup';

  let saves = $state<TrashedSave[]>([]);
  let total = $state(0);
  let busy = $state(false);
  let note = $state<string | null>(null);
  // Saved again since: they stay in the list, but a "put them all back" skips them.
  let stuck = $state(new Set<string>());
  const restorable = $derived(saves.filter((s) => !stuck.has(s.rkey)));

  async function refresh() {
    const next = await api.savedTrash();
    saves = next.saves;
    total = next.total;
  }

  onMount(() => {
    if (syncStore.isOnline) void refresh();
  });

  async function restore(rkeys: string[]) {
    busy = true;
    note = null;
    try {
      const result = await api.restoreSavedTrash(rkeys.slice(0, RESTORE_BATCH));
      stuck = new Set([...stuck, ...result.alreadySaved]);
      // The list again from the server: past the first page there may be more.
      await refresh();
      if (result.alreadySaved.length > 0) {
        note =
          result.alreadySaved.length === 1
            ? "One is already in your saves again, so it's left here."
            : `${result.alreadySaved.length} are already in your saves again, so they're left here.`;
      }
      // Brings the restored saves onto this device.
      if (result.restored.length > 0) {
        void savesStore.loadRestored(result.restored);
        void shelfStore.load(true);
      }
    } catch {
      note = "Couldn't put them back. Try again in a moment.";
    } finally {
      busy = false;
    }
  }

  async function deleteForGood() {
    const n = saves.length;
    const what = n === 1 ? 'this save' : `these ${n.toLocaleString()} saves`;
    if (!confirm(`Delete ${what} for good?\n\nThis can't be undone.`)) return;
    busy = true;
    note = null;
    try {
      await api.deleteFromSavedTrash(saves.map((s) => s.rkey));
      await refresh();
    } catch {
      note = "Couldn't delete them. Try again in a moment.";
    } finally {
      busy = false;
    }
  }
</script>

{#if saves.length > 0}
  <div class="trash">
    <h4>Recently deleted</h4>
    <p class="intro">{savedTrashIntro(total)}</p>
    <ul>
      {#each saves as save (save.rkey)}
        <li>
          <span class="label">
            {#if save.url && /^https?:\/\//i.test(save.url)}
              <a href={save.url} target="_blank" rel="noopener noreferrer"
                >{trashedSaveLabel(save)}</a
              >
            {:else}
              {trashedSaveLabel(save)}
            {/if}
            <span class="when">Deleted {formatRelativeTime(save.trashedAt)}</span>
          </span>
          <button
            type="button"
            class="link-button"
            disabled={busy}
            onclick={() => restore([save.rkey])}
          >
            Put back
          </button>
        </li>
      {/each}
    </ul>
    <div class="all">
      {#if restorable.length > 1}
        <button
          type="button"
          class="link-button"
          disabled={busy}
          onclick={() => restore(restorable.map((s) => s.rkey))}
        >
          Put {restorable.length > RESTORE_BATCH ? `${RESTORE_BATCH}` : 'them all'} back
        </button>
      {/if}
      <button type="button" class="link-button" disabled={busy} onclick={deleteForGood}>
        Delete {saves.length === 1 ? 'it' : 'them'} for good
      </button>
    </div>
    {#if note}<p class="note" role="status">{note}</p>{/if}
  </div>
{/if}

<style>
  .trash {
    margin: 0.75rem 0 0 0;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
  }

  h4 {
    margin: 0 0 0.25rem 0;
    font-size: inherit;
    font-weight: 600;
    color: var(--color-text);
  }

  .all {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1.25rem;
    margin: 0 0 0.5rem 0;
  }

  .intro,
  .note {
    margin: 0 0 0.5rem 0;
  }

  ul {
    list-style: none;
    margin: 0 0 0.5rem 0;
    padding: 0;
    max-height: 16rem;
    overflow-y: auto;
  }

  li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.25rem 0;
  }

  .label {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .label a {
    color: var(--color-text);
    text-decoration: none;
  }

  .label a:hover {
    text-decoration: underline;
  }

  .when {
    margin-left: 0.5rem;
    white-space: nowrap;
  }

  .link-button {
    flex: none;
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
