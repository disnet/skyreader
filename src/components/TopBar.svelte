<script lang="ts">
  import { auth, signOut } from '../lib/atproto/auth.svelte';
  import {
    board,
    createCanvas,
    deleteCanvas,
    openCanvas,
    openLastOrFirst,
    reloadCanvas,
    renameCanvas,
    setVisibility,
  } from '../lib/canvas/store.svelte';

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);
  let menuOpen = $state(false);
  let confirmDelete = $state(false);
  let confirmPublic = $state(false);
  let moving = $state(false);
  let moveError = $state<string | null>(null);

  async function move(to: 'private' | 'public') {
    confirmPublic = false;
    moving = true;
    moveError = null;
    try {
      await setVisibility(to);
    } catch (err) {
      moveError = err instanceof Error ? err.message : String(err);
    } finally {
      moving = false;
    }
  }

  const statusText = $derived(
    {
      idle: '',
      dirty: 'Unsaved',
      saving: 'Saving…',
      saved: board.visibility === 'private' ? 'Saved privately' : 'Saved publicly',
      conflict: 'Changed elsewhere',
      error: 'Save failed, retrying',
    }[board.status],
  );

  async function newCanvas() {
    menuOpen = false;
    await createCanvas('Untitled canvas');
  }

  async function remove() {
    if (!board.rkey) return;
    const rkey = board.rkey;
    confirmDelete = false;
    menuOpen = false;
    await deleteCanvas(rkey, board.visibility);
    await openLastOrFirst();
  }
</script>

<header class="bar">
  <strong class="logo">ε</strong>
  <div class="picker">
    <button class="menu-btn" onclick={() => (menuOpen = !menuOpen)} aria-expanded={menuOpen}>Canvases ▾</button>
    {#if menuOpen}
      <div class="menu" role="menu">
        {#if board.listWarning}<div class="warn">{board.listWarning}</div>{/if}
        {#each board.list as c (c.visibility + c.rkey)}
          <button
            role="menuitem"
            class:current={c.rkey === board.rkey && c.visibility === board.visibility}
            onclick={async () => {
              menuOpen = false;
              await openCanvas(c.rkey, c.visibility);
            }}
          >
            <span><span class="vis" title={c.visibility}>{c.visibility === 'private' ? '🔒' : '🌐'}</span> {c.name}</span>
            <span class="count">{c.nodeCount}</span>
          </button>
        {/each}
        <hr />
        <button role="menuitem" onclick={newCanvas}>+ New canvas</button>
        {#if board.rkey}
          {#if confirmDelete}
            <button role="menuitem" class="danger" onclick={remove}>Really delete “{board.canvas?.name}”?</button>
          {:else}
            <button role="menuitem" class="danger" onclick={() => (confirmDelete = true)}>Delete this canvas…</button>
          {/if}
        {/if}
      </div>
    {/if}
  </div>
  {#if board.canvas}
    <input
      class="name"
      value={board.canvas.name}
      aria-label="Canvas name"
      oninput={(e) => renameCanvas(e.currentTarget.value)}
      onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  {/if}
  {#if board.canvas}
    {#if confirmPublic}
      <span class="confirm">
        Anyone will be able to read this canvas.
        <button class="small" onclick={() => move('public')}>Make public</button>
        <button class="small" onclick={() => (confirmPublic = false)}>Cancel</button>
      </span>
    {:else if board.visibility === 'private'}
      <button class="small vis-btn" disabled={moving} title="Only you can see this canvas. It lives in a private space on your PDS." onclick={() => (confirmPublic = true)}
        >🔒 Private</button
      >
    {:else}
      <button
        class="small vis-btn"
        disabled={moving || !me?.privateCanvases}
        title={me?.privateCanvases ? 'Anyone can read this canvas. Click to make it private.' : 'Your PDS can’t keep private canvases.'}
        onclick={() => move('private')}>🌐 Public</button
      >
    {/if}
    {#if moving}<span class="status">Moving…</span>{/if}
    {#if moveError}<span class="status bad" title={moveError}>Couldn’t move it</span>{/if}
  {/if}
  <span class="status" class:bad={board.status === 'error' || board.status === 'conflict'} title={board.error ?? ''}>{statusText}</span>
  {#if board.status === 'conflict'}
    <button class="small" onclick={reloadCanvas}>Reload</button>
  {/if}
  <span class="spacer"></span>
  {#if me}
    <span class="who">@{me.handle}</span>
    <button class="small" onclick={signOut}>Sign out</button>
  {/if}
</header>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 48px;
    padding: 0 12px;
    border-bottom: 1px solid var(--line);
    background: var(--paper);
    position: relative;
    z-index: 10;
  }
  .logo {
    font-size: 22px;
    color: var(--accent);
    width: 24px;
    text-align: center;
  }
  .picker {
    position: relative;
  }
  .menu-btn,
  .small {
    font: inherit;
    font-size: 13px;
    padding: 5px 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--paper);
    cursor: pointer;
  }
  .menu {
    position: absolute;
    top: 36px;
    left: 0;
    min-width: 260px;
    max-height: 60vh;
    overflow: auto;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.12);
    padding: 4px;
  }
  .menu button {
    display: flex;
    width: 100%;
    justify-content: space-between;
    gap: 10px;
    font: inherit;
    font-size: 13px;
    text-align: left;
    padding: 7px 10px;
    border: 0;
    background: none;
    border-radius: 5px;
    cursor: pointer;
  }
  .menu button:hover {
    background: var(--canvas);
  }
  .menu button.current {
    font-weight: 600;
  }
  .menu .count {
    color: var(--muted);
  }
  .menu hr {
    border: 0;
    border-top: 1px solid var(--line);
    margin: 4px 0;
  }
  .danger {
    color: var(--danger);
  }
  .name {
    font: inherit;
    font-weight: 600;
    font-size: 15px;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 4px 8px;
    min-width: 200px;
    background: none;
  }
  .name:hover,
  .name:focus {
    border-color: var(--line);
    outline: none;
  }
  .status {
    font-size: 12px;
    color: var(--muted);
  }
  .status.bad {
    color: var(--danger);
  }
  .vis {
    font-size: 11px;
  }
  .confirm {
    font-size: 12px;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .warn {
    font-size: 12px;
    color: var(--danger);
    padding: 6px 10px;
  }
  .spacer {
    flex: 1;
  }
  .who {
    font-size: 13px;
    color: var(--muted);
  }
</style>
