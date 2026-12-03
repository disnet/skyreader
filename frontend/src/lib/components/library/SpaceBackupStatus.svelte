<script lang="ts">
  // How much of the Queue is in the reader's private Atmospheric backup (their
  // saved-space, docs/plans/SPACES_SAVES_SPIKE.md), with the one action that
  // would help: allow it, check again, or back up the rest. Shown in Settings →
  // Saved articles, and under the private choice in the first-run picker.
  import { onMount } from 'svelte';
  import { api } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { spaceBackupLine, type SpaceBackup } from '$lib/utils/spaceBackup';

  // Where Allow comes back to: somewhere this line shows again on load, so the
  // GET below starts the first pass (and shows a refusal).
  let { returnUrl }: { returnUrl: string } = $props();

  let status = $state<SpaceBackup | null>(null);
  let at = $state(new Date());
  let busy = $state(false);
  let error = $state<string | null>(null);
  // Only the newest answer lands, so a slow first load can't undo a restart.
  let request = 0;
  // Back from an Allow whose sign-in had to leave the permission out.
  const refused =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('spaces') === 'unavailable';

  const line = $derived(status ? spaceBackupLine(status, at, refused) : null);

  async function load() {
    const mine = ++request;
    try {
      const next = await api.spaceBackup();
      if (mine !== request) return;
      status = next;
      at = new Date();
    } catch (err) {
      console.error('Failed to load the private backup:', err);
    }
  }

  async function restart() {
    const mine = ++request;
    busy = true;
    error = null;
    try {
      const next = await api.spaceBackup(true);
      if (mine !== request) return;
      status = next;
      at = new Date();
    } catch {
      error = "Couldn't start the backup. Try again in a moment.";
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    // A GET also starts the first pass for a reader who just allowed it.
    if (syncStore.isOnline) void load();
  });

  // While a pass runs, check on it each minute the page is in view.
  $effect(() => {
    const pass = status?.backfill;
    if (!pass || pass.finishedAt !== null || pass.stalled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => clearInterval(timer);
  });
</script>

{#if line}
  <div class="space-status">
    <span role="status">{error ?? line.text}</span>
    {#if line.action}
      <button
        type="button"
        class="link-button"
        disabled={busy || auth.grantingPermissions}
        onclick={() =>
          line?.grant
            ? // Re-asks for the sign-in permissions, which include the space's;
              // back here after, where loading this line starts the first pass.
              auth.grantPermissions([], returnUrl)
            : restart()}
      >
        {line.action}
      </button>
    {/if}
  </div>
{/if}

<style>
  .space-status {
    font-size: var(--text-md);
    color: var(--color-text-secondary);
    margin: 0.5rem 0 0 0;
  }

  .link-button {
    padding: 0;
    margin-left: 0.25rem;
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
