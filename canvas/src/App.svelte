<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Canvas from './components/Canvas.svelte';
  import Controls from './components/Controls.svelte';
  import ImportPanel from './components/ImportPanel.svelte';
  import CardPreview from './components/CardPreview.svelte';
  import Login from './components/Login.svelte';
  import Outline from './components/Outline.svelte';
  import TopBar from './components/TopBar.svelte';
  import { auth, connectSharing, initAuth } from './lib/atproto/auth.svelte';
  import { board, flushSave, openLastOrFirst } from './lib/canvas/store.svelte';
  import { followAddress, openPlace, syncAddress } from './lib/canvas/navigate.svelte';
  import { askedForSharing, clearPendingLink, markAskedForSharing, pendingLink, takeLinkFromAddress } from './lib/canvas/join';
  import { onShortcut } from './lib/shortcuts.svelte';
  import { ui } from './lib/ui.svelte';
  import { watchNotifications } from './lib/notifications.svelte';
  import { applyReading } from './lib/reading.svelte';
  import { finishPendingHighlight, hasPendingHighlight, highlighting } from './lib/highlighting.svelte';
  import { loadMargin, loadSkyreader } from './lib/library.svelte';
  import ReadView from './components/ReadView.svelte';
  import { readView } from './lib/readView.svelte';

  let loadError = $state<string | null>(null);

  function reconnect() {
    if (auth.current.status === 'unreachable') void initAuth();
  }

  onMount(() => {
    takeLinkFromAddress();
    if (navigator.onLine) void initAuth();
    else auth.current = { status: 'unreachable' };
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (board.status === 'dirty' || board.status === 'saving') {
        void flushSave();
        e.preventDefault();
      }
    };
    const popstate = () => void followAddress();
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('popstate', popstate);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('popstate', popstate);
    };
  });

  // The address bar names the open canvas and the selected card, so either opens in another tab.
  $effect(syncAddress);

  // The reading font and size, for save cards and the Read view.
  $effect(() => applyReading(document.documentElement));

  let loadedFor: string | null = null;
  $effect(() => {
    const state = auth.current;
    if (state.status === 'signedIn' && loadedFor !== state.did) {
      loadedFor = state.did;
      // Back from giving permission to make highlights: write the one that was waiting.
      if (hasPendingHighlight()) void Promise.all([loadSkyreader(), loadMargin()]).then(finishPendingHighlight);
      start(state.sharing).catch((err) => {
        console.error(err);
        loadError = err instanceof Error ? err.message : String(err);
      });
    }
  });

  // Mentions of you are looked for once your canvases are listed (the shared ones are read for them).
  $effect(() => {
    const state = auth.current;
    const did = state.status === 'signedIn' && board.listLoaded ? state.did : null;
    untrack(() => watchNotifications(did));
  });

  /** Open what the address named (asking for the grant to open a shared canvas first, once), or else the last canvas. */
  async function start(sharing: boolean) {
    const link = pendingLink();
    if (link?.authority && !sharing && !askedForSharing()) {
      markAskedForSharing();
      try {
        await connectSharing();
        return;
      } catch (err) {
        console.error(err);
      }
    }
    if (link) {
      clearPendingLink();
      if (!link.authority || sharing) {
        try {
          await openPlace(link);
          return;
        } catch (err) {
          console.error(err);
          sharedError = `Couldn’t open the ${link.authority ? 'shared ' : ''}canvas: ${err instanceof Error ? err.message : err}`;
        }
      } else {
        sharedError = 'Opening a shared canvas needs permission to use shared canvases, which wasn’t given.';
      }
    }
    await openLastOrFirst({ firstRun: true });
  }

  let sharedError = $state<string | null>(null);
</script>

<svelte:window onkeydown={onShortcut} ononline={reconnect} />

{#if auth.current.status === 'unreachable'}
  <div class="center">
    <div class="offline" role="status">
      <img src="/icons/icon-512.svg" alt="" width="56" height="56" />
      <strong>No connection</strong>
      <span class="muted">Canvas couldn’t reach your account. It tries again when you’re back online.</span>
      <span>
        <button class="icon-btn" onclick={reconnect}>Try again</button>
        <button class="icon-btn" onclick={() => (auth.current = { status: 'signedOut' })}>Use another account</button>
      </span>
    </div>
  </div>
{:else if auth.current.status === 'loading'}
  <div class="center muted">Loading…</div>
{:else if auth.current.status === 'signedOut'}
  <Login />
{:else}
  <div class="stage">
    {#if board.canvas}
      <Canvas />
    {:else if loadError || board.error}
      <div class="center error">Couldn’t load your canvases: {loadError ?? board.error}</div>
    {:else}
      <div class="center muted">Opening your canvas…</div>
    {/if}
    <TopBar />
    {#if sharedError}
      <div class="toast error" role="alert">
        {sharedError}
        <button class="icon-btn small" onclick={() => (sharedError = null)}>Dismiss</button>
      </div>
    {/if}
    {#if highlighting.notice}
      <div class="toast" role="status">
        {highlighting.notice}
        <button class="icon-btn small" onclick={() => (highlighting.notice = null)}>Dismiss</button>
      </div>
    {/if}
    {#if ui.libraryOpen}<ImportPanel />{/if}
    {#if ui.outlineOpen && board.canvas}<Outline />{/if}
    <Controls />
    <CardPreview />
    {#if readView.current}{#key readView.current.nodeId}<ReadView />{/key}{/if}
  </div>
{/if}

<style>
  .stage {
    position: relative;
    height: 100%;
    overflow: hidden;
    /* Fingers scroll panels and zoom the canvas. Zooming the page itself from a toolbar would leave
       no way back, since the canvas takes every pinch on it. */
    touch-action: pan-x pan-y;
  }
  .center {
    height: 100%;
    display: grid;
    place-items: center;
  }
  .muted {
    color: var(--muted);
  }
  .offline {
    display: grid;
    justify-items: center;
    gap: 8px;
    padding: 24px;
    text-align: center;
  }
  .error {
    color: var(--danger);
  }
  .toast {
    position: absolute;
    left: 50%;
    bottom: 72px;
    transform: translateX(-50%);
    z-index: 30;
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 8px 12px;
    border-radius: 10px;
    background: var(--panel, white);
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.12);
    font-size: 13px;
  }
</style>
