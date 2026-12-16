<script lang="ts">
  import { onMount } from 'svelte';
  import Canvas from './components/Canvas.svelte';
  import Controls from './components/Controls.svelte';
  import ImportPanel from './components/ImportPanel.svelte';
  import Login from './components/Login.svelte';
  import Outline from './components/Outline.svelte';
  import Search from './components/Search.svelte';
  import TopBar from './components/TopBar.svelte';
  import { auth, initAuth } from './lib/atproto/auth.svelte';
  import { board, flushSave, openLastOrFirst } from './lib/canvas/store.svelte';
  import { onShortcut } from './lib/shortcuts.svelte';
  import { ui } from './lib/ui.svelte';

  let loadError = $state<string | null>(null);

  onMount(() => {
    void initAuth();
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (board.status === 'dirty' || board.status === 'saving') {
        void flushSave();
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  });

  let loadedFor: string | null = null;
  $effect(() => {
    const state = auth.current;
    if (state.status === 'signedIn' && loadedFor !== state.did) {
      loadedFor = state.did;
      openLastOrFirst().catch((err) => {
        console.error(err);
        loadError = err instanceof Error ? err.message : String(err);
      });
    }
  });
</script>

<svelte:window onkeydown={onShortcut} />

{#if auth.current.status === 'loading'}
  <div class="center muted">Loading…</div>
{:else if auth.current.status === 'signedOut'}
  <Login />
{:else}
  <div class="stage">
    {#if board.canvas}
      <Canvas />
    {:else if loadError}
      <div class="center error">Couldn’t load your canvases: {loadError}</div>
    {:else}
      <div class="center muted">Opening your canvas…</div>
    {/if}
    <TopBar />
    {#if ui.libraryOpen}<ImportPanel />{/if}
    {#if ui.outlineOpen && board.canvas}<Outline />{/if}
    <Controls />
    {#if ui.searchOpen}<Search />{/if}
  </div>
{/if}

<style>
  .stage {
    position: relative;
    height: 100%;
    overflow: hidden;
  }
  .center {
    height: 100%;
    display: grid;
    place-items: center;
  }
  .muted {
    color: var(--muted);
  }
  .error {
    color: var(--danger);
  }
</style>
