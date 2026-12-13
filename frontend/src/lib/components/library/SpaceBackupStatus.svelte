<script lang="ts">
  // How much of the Queue is in the reader's private Atmospheric backup (their
  // saved-space, docs/plans/SPACES_SAVES_SPIKE.md), with the one action that
  // would help: allow it, check again, or back up the rest. Shown in Settings →
  // Saved articles, and under the private choice in the first-run picker.
  import { onMount } from 'svelte';
  import { api } from '$lib/services/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import {
    articleTextLine,
    filesLine,
    spaceBackupLine,
    type SpaceBackup,
  } from '$lib/utils/spaceBackup';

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
  // The saves' article text, kept beside them: its own line, under the saves'.
  const textLine = $derived(status ? articleTextLine(status, at) : null);
  // Their PDFs and EPUBs, which go there only when the reader adds them.
  const fileLine = $derived(status ? filesLine(status, at) : null);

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

  // The article text's own button: a pass for the text alone, its error on its own line.
  let textBusy = $state(false);
  let textError = $state<string | null>(null);
  async function copyText() {
    const mine = ++request;
    textBusy = true;
    textError = null;
    try {
      const snapshots = await api.copyArticleText();
      if (mine !== request || !status) return;
      status = { ...status, snapshots };
      at = new Date();
    } catch {
      textError = "Couldn't start copying. Try again in a moment.";
    } finally {
      textBusy = false;
    }
  }

  // The files' button: turn them on or off, or a pass like the text's.
  let filesBusy = $state(false);
  let filesError = $state<string | null>(null);
  async function fileAction(turn: 'on' | 'off' | undefined) {
    const mine = ++request;
    filesBusy = true;
    filesError = null;
    try {
      const snapshots = turn ? await api.setSpaceFiles(turn === 'on') : await api.copyArticleText();
      if (mine !== request || !status) return;
      status = { ...status, snapshots };
      at = new Date();
    } catch {
      filesError = "Couldn't change that. Try again in a moment.";
    } finally {
      filesBusy = false;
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
      error = "Couldn't start copying. Try again in a moment.";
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
    const running = (pass: { finishedAt: number | null; stalled: boolean } | null | undefined) =>
      !!pass && pass.finishedAt === null && !pass.stalled;
    if (!running(status?.backfill) && !running(status?.snapshots?.run)) return;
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
{#if line && textLine}
  <div class="space-status">
    <span>{textError ?? textLine.text}</span>
    {#if textLine.action}
      <button
        type="button"
        class="link-button"
        disabled={textBusy || auth.grantingPermissions}
        onclick={() => (textLine?.grant ? auth.grantPermissions([], returnUrl) : copyText())}
      >
        {textLine.action}
      </button>
    {/if}
  </div>
{/if}

{#if line && fileLine}
  <div class="space-status">
    <span>{filesError ?? fileLine.text}</span>
    {#if fileLine.action}
      <button
        type="button"
        class="link-button"
        disabled={filesBusy || auth.grantingPermissions}
        onclick={() =>
          fileLine?.grant ? auth.grantPermissions([], returnUrl) : fileAction(fileLine?.turn)}
      >
        {fileLine.action}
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
