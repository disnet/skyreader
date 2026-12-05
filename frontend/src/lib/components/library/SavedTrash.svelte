<script lang="ts">
  // Saves another app removed from the reader's private space, kept 30 days so
  // they can be put back (backend services/saved-trash.ts). Shown in Settings →
  // Saved articles under the private space line; nothing at all when empty.
  import { onMount } from 'svelte';
  import { api } from '$lib/services/api';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { formatRelativeTime } from '$lib/utils/date';
  import { savedTrashIntro, trashedSaveLabel, type TrashedSave } from '$lib/utils/spaceBackup';

  // At most this many at once, the server's limit per restore.
  const RESTORE_BATCH = 50;

  let saves = $state<TrashedSave[]>([]);
  let busy = $state(false);
  let note = $state<string | null>(null);

  onMount(async () => {
    if (syncStore.isOnline) saves = await api.savedTrash();
  });

  async function restore(rkeys: string[]) {
    busy = true;
    note = null;
    try {
      const result = await api.restoreSavedTrash(rkeys.slice(0, RESTORE_BATCH));
      const gone = new Set([...result.restored, ...result.missing]);
      saves = saves.filter((s) => !gone.has(s.rkey));
      if (result.alreadySaved.length > 0) {
        note =
          result.alreadySaved.length === 1
            ? "One is already in your saves again, so it's left here."
            : `${result.alreadySaved.length} are already in your saves again, so they're left here.`;
      }
      // Brings the restored saves onto this device.
      if (result.restored.length > 0) void savesStore.load();
    } catch {
      note = "Couldn't put them back. Try again in a moment.";
    } finally {
      busy = false;
    }
  }
</script>

{#if saves.length > 0}
  <div class="trash">
    <p class="intro">{savedTrashIntro(saves.length)}</p>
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
            <span class="when">Removed {formatRelativeTime(save.trashedAt)}</span>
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
    {#if saves.length > 1}
      <button
        type="button"
        class="link-button"
        disabled={busy}
        onclick={() => restore(saves.map((s) => s.rkey))}
      >
        Put {saves.length > RESTORE_BATCH ? `${RESTORE_BATCH}` : 'them all'} back
      </button>
    {/if}
    {#if note}<p class="note" role="status">{note}</p>{/if}
  </div>
{/if}

<style>
  .trash {
    margin: 0.75rem 0 0 0;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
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
