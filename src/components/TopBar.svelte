<script lang="ts">
  import { exitPdf, pdfSpace } from '../lib/pdf/pdf.svelte';
  import Icon from './Icon.svelte';
  import { auth, connectSharing, signOut } from '../lib/atproto/auth.svelte';
  import SharePanel from './SharePanel.svelte';
  import NotificationsPanel from './NotificationsPanel.svelte';
  import { unreadCount } from '../lib/notifications.svelte';
  import { sharedAuthority } from '../lib/canvas/storage';
  import { parseSpaceRecordUri } from '../lib/atproto/uri';
  import {
    board,
    createCanvas,
    deleteCanvas,
    openCanvas,
    openLastOrFirst,
    reloadCanvas,
    renameCanvas,
    setNotesOpen,
    setVisibility,
  } from '../lib/canvas/store.svelte';
  import { backTo, placeCanvas } from '../lib/canvas/nested.svelte';
  import { openNotes, SPACE_RECORD_REF } from '../lib/canvas/model';
  import { openSearch, setLibraryOpen, setOutlineOpen, ui } from '../lib/ui.svelte';

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);
  /** Cards on this canvas with attached notes, and whether any of those are folded away. */
  const withNotes = $derived((board.canvas?.nodes ?? []).filter((n) => openNotes(n).length));
  const anyFolded = $derived(withNotes.some((n) => !n.notesOpen));
  /** A profile picture that didn't load: fall back to the ε mark. */
  let failedAvatar = $state<string | null>(null);
  const avatar = $derived(me?.avatar && me.avatar !== failedAvatar ? me.avatar : null);
  const onAvatarError = () => (failedAvatar = me?.avatar ?? null);
  let open = $state<'canvases' | 'visibility' | 'notifications' | null>(null);
  const unread = $derived(unreadCount());
  let confirmDelete = $state(false);
  let confirmPublic = $state(false);
  let confirmShare = $state(false);
  const SHARE_INTENT = 'epsilon:shareIntent';

  /** Back from granting shared canvases, to share the canvas that asked for it. */
  $effect(() => {
    const intent = sessionStorage.getItem(SHARE_INTENT);
    if (!intent || !me) return;
    const [vis, rkey, at] = intent.split(':');
    // Only straight back from the grant: a stale ask never shares anything later.
    if (Date.now() - Number(at) > 10 * 60_000) return sessionStorage.removeItem(SHARE_INTENT);
    if (!board.rkey || board.rkey !== rkey || board.visibility !== vis) return;
    sessionStorage.removeItem(SHARE_INTENT);
    if (me.sharing) void move('shared').then(() => (open = 'visibility'));
  });

  /** Cards on the open canvas that point into your private spaces: other members will see only a placeholder. */
  const privateCards = $derived(
    me && board.canvas ? board.canvas.nodes.filter((n) => n.content.$type === SPACE_RECORD_REF && parseSpaceRecordUri(n.content.uri)?.authority === me.did).length : 0,
  );

  async function share() {
    if (!me || !board.rkey) return;
    if (!me.sharing) {
      sessionStorage.setItem(SHARE_INTENT, `${board.visibility}:${board.rkey}:${Date.now()}`);
      await connectSharing();
      return;
    }
    await move('shared');
    open = 'visibility';
  }

  /** A canvas someone else shared with you: deleting it is leaving it. */
  // Same source as storage's delete, so the wording can't say "leave" when it deletes for everyone.
  const leaving = $derived(board.visibility === 'shared' && !!me && !!board.rkey && sharedAuthority.get(board.rkey) !== me.did);
  const visIcon = $derived(board.visibility === 'private' ? 'lock' : board.visibility === 'shared' ? 'people' : 'globe');
  const visText = $derived(board.visibility === 'private' ? 'Private' : board.visibility === 'shared' ? 'Shared' : 'Public');
  let moving = $state(false);
  let moveError = $state<string | null>(null);
  let barEl: HTMLElement;
  let nameEl: HTMLInputElement | undefined = $state();

  // A canvas just made inside another: put the cursor in its name.
  $effect(() => {
    if (ui.nameCanvas && nameEl && board.canvas) {
      ui.nameCanvas = false;
      nameEl.focus();
      nameEl.select();
    }
  });

  // A failed canvas action is about the canvas it was tried on.
  $effect(() => {
    void board.rkey;
    ui.canvasError = null;
  });

  async function climb(i: number) {
    open = null;
    // Out of a PDF first, without flying: the canvas further back takes over the camera.
    if (pdfSpace.current) await exitPdf(false);
    try {
      await backTo(i);
    } catch (err) {
      ui.canvasError = `Couldn’t open it: ${err instanceof Error ? err.message : err}`;
    }
  }

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

  function toggle(menu: NonNullable<typeof open>) {
    open = open === menu ? null : menu;
    confirmDelete = false;
    confirmPublic = false;
    confirmShare = false;
  }

  // Esc with a menu open only closes the menu: it doesn't also deselect cards or close the library.
  function onWindowKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return;
    // An open suggestion list inside the menu closes first, and the menu stays.
    if (e.target instanceof Element && e.target.matches('[role="combobox"][aria-expanded="true"]')) {
      e.target.dispatchEvent(new CustomEvent('dismiss'));
    } else {
      open = null;
    }
    e.preventDefault();
    // Immediate: the PDF reader listens on the window too, and shouldn't also close.
    e.stopImmediatePropagation();
  }

  function onWindowDown(e: PointerEvent) {
    if (!open) return;
    const t = e.target as Node;
    if (!barEl?.contains(t)) {
      open = null;
      ui.dismissedPress = e.timeStamp;
    }
  }

  async function move(to: 'private' | 'public' | 'shared') {
    open = null;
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

  const status = $derived.by(() => {
    if (moving) return { tone: 'busy', text: 'Moving…' };
    if (moveError) return { tone: 'bad', text: 'Couldn’t move it' };
    if (ui.canvasError) return { tone: 'bad', text: ui.canvasError };
    switch (board.status) {
      case 'dirty':
        return { tone: 'busy', text: 'Unsaved' };
      case 'saving':
        return { tone: 'busy', text: 'Saving…' };
      case 'saved':
        return { tone: 'ok', text: 'Saved' };
      case 'conflict':
        return { tone: 'bad', text: 'Changed elsewhere' };
      case 'error':
        return { tone: 'bad', text: 'Save failed, retrying' };
      default:
        return { tone: 'ok', text: '' };
    }
  });

  async function newCanvas() {
    open = null;
    await createCanvas('Untitled canvas');
  }

  async function remove() {
    if (!board.rkey) return;
    const rkey = board.rkey;
    confirmDelete = false;
    open = null;
    const parent = board.trail.length - 1;
    await deleteCanvas(rkey, board.visibility);
    // Deleted from inside another canvas: go back out to it.
    if (parent >= 0 && board.trail[parent]) await backTo(parent);
    else await openLastOrFirst();
  }
</script>

<svelte:window onpointerdowncapture={onWindowDown} onkeydowncapture={onWindowKey} />

<div class="island bar" bind:this={barEl}>
  <button class="logo" class:has-avatar={avatar} aria-label="Canvases" title="Canvases" onclick={() => toggle('canvases')} aria-expanded={open === 'canvases'}>
    {#if avatar}
      <img src={avatar} alt="" draggable="false" onerror={onAvatarError} />
    {:else}ε{/if}
  </button>
  {#each board.trail as crumb, i (crumb.rkey)}
    <button class="crumb" title="Back to {crumb.name}" onclick={() => climb(i)}>{crumb.name}</button>
    <span class="crumb-sep" aria-hidden="true">›</span>
  {/each}
  {#if board.canvas && pdfSpace.current}
    <!-- Inside a PDF: the canvas it's on is one step back. -->
    <button class="crumb" title="Back to {board.canvas.name}" onclick={() => exitPdf()}>{board.canvas.name}</button>
    <span class="crumb-sep" aria-hidden="true">›</span>
    <span class="name pdf-name" title={pdfSpace.current.title}>{pdfSpace.current.title}</span>
  {:else if board.canvas}
    <input
      bind:this={nameEl}
      class="name"
      value={board.canvas.name}
      aria-label="Canvas name"
      size={Math.max(8, Math.min(32, board.canvas.name.length + 1))}
      oninput={(e) => renameCanvas(e.currentTarget.value)}
      onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  {/if}
  <button class="icon-btn chev" aria-label="Your canvases" onclick={() => toggle('canvases')}><Icon name="chevron" size={16} /></button>
  {#if board.canvas}
    <span class="divider"></span>
    <span class="vis-wrap">
      <button
        class="icon-btn vis"
        class:public={board.visibility === 'public'}
        disabled={moving}
        onclick={() => toggle('visibility')}
        aria-expanded={open === 'visibility'}
      >
        <Icon name={visIcon} size={15} />
        <span class="vis-text">{visText}</span>
      </button>
    {#if open === 'visibility' && board.visibility === 'shared'}
      <div class="menu visibility" role="dialog" aria-label="Sharing">
        <SharePanel />
      </div>
    {:else if open === 'visibility'}
      <div class="menu visibility" role="menu">
        <button
          role="menuitemradio"
          aria-checked={board.visibility === 'private'}
          class="menu-item choice"
          disabled={!me?.privateCanvases}
          onclick={() => board.visibility !== 'private' && move('private')}
        >
          <Icon name="lock" size={16} />
          <span class="grow">
            <strong>Private</strong>
            <span class="sub">{me?.privateCanvases ? 'Only you. Kept in a private space on your PDS.' : 'Your PDS can’t keep private canvases yet.'}</span>
          </span>
          {#if board.visibility === 'private'}<Icon name="check" size={16} />{/if}
        </button>
        <button
          role="menuitemradio"
          aria-checked={board.visibility === 'public'}
          class="menu-item choice"
          onclick={() => board.visibility !== 'public' && (confirmPublic = true)}
        >
          <Icon name="globe" size={16} />
          <span class="grow">
            <strong>Public</strong>
            <span class="sub">Anyone can read it. Stored as a record in your repo.</span>
          </span>
          {#if board.visibility === 'public'}<Icon name="check" size={16} />{/if}
        </button>
        {#if confirmPublic}
          <div class="confirm">
            <span>Anyone will be able to read this canvas.</span>
            <button class="icon-btn" onclick={() => (confirmPublic = false)}>Cancel</button>
            <button class="icon-btn make-public" onclick={() => move('public')}>Make public</button>
          </div>
        {/if}
        <button role="menuitemradio" aria-checked="false" class="menu-item choice" disabled={!me?.privateCanvases} onclick={() => (confirmShare = true)}>
          <Icon name="people" size={16} />
          <span class="grow">
            <strong>Shared</strong>
            <span class="sub">{me?.privateCanvases ? 'With the people you add. Each keeps their changes on their own PDS.' : 'Your PDS can’t keep shared canvases yet.'}</span>
          </span>
        </button>
        {#if confirmShare}
          <div class="confirm">
            <span>It moves to a space you share. It stays shared after this.{me?.sharing ? '' : ' Your PDS will ask you to allow shared canvases first.'}</span>
            {#if privateCards}
              <span class="private-warn">
                {privateCards === 1 ? '1 card is' : `${privateCards} cards are`} from your private Skyreader. Other members will see only a placeholder, not what’s in it.
              </span>
            {/if}
            <button class="icon-btn" onclick={() => (confirmShare = false)}>Cancel</button>
            <button class="icon-btn make-public" onclick={share}>Share</button>
          </div>
        {/if}
      </div>
    {/if}
    </span>
    <span class="status {status.tone}" title={moveError ?? board.error ?? status.text}>
      <span class="dot"></span>{status.text}
    </span>
    {#if board.status === 'conflict'}
      <button class="icon-btn" onclick={reloadCanvas}>Reload</button>
    {/if}
  {/if}
  <span class="divider"></span>
  <button class="icon-btn" class:on={ui.libraryOpen} aria-pressed={ui.libraryOpen} onclick={() => setLibraryOpen(!ui.libraryOpen)} title="Library (L)">
    <Icon name="library" size={16} /><span class="label">Library</span>
  </button>
  <button
    class="icon-btn"
    class:on={ui.outlineOpen}
    aria-pressed={ui.outlineOpen}
    disabled={!board.canvas}
    onclick={() => setOutlineOpen(!ui.outlineOpen)}
    title="Outline (O): the canvas as a list"
  >
    <Icon name="outline" size={16} /><span class="label">Outline</span>
  </button>
  <button class="icon-btn" onclick={openSearch} title="Search this canvas and your library (/ or {isMac ? '⌘' : 'Ctrl'} K)" aria-label="Search">
    <Icon name="search" size={16} />
  </button>
  <span class="bell-wrap">
    <button
      class="icon-btn bell"
      class:on={open === 'notifications'}
      aria-expanded={open === 'notifications'}
      aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'}
      title="Notifications: where people @mentioned you"
      onclick={() => toggle('notifications')}
    >
      <Icon name="bell" size={16} />
      {#if unread}<span class="badge">{unread > 9 ? '9+' : unread}</span>{/if}
    </button>
    {#if open === 'notifications'}
      <div class="menu notifications" role="dialog" aria-label="Notifications">
        <NotificationsPanel onclose={() => (open = null)} />
      </div>
    {/if}
  </span>

  {#if open === 'canvases'}
    <div class="menu canvases" role="menu">
      <div class="menu-label">Your canvases</div>
      {#if board.listWarning}<div class="warn">{board.listWarning}</div>{/if}
      <div class="scroll">
        {#each board.list as c (c.visibility + c.rkey)}
          <div class="row">
            <button
              role="menuitem"
              class="menu-item"
              class:current={c.rkey === board.rkey && c.visibility === board.visibility}
              onclick={async () => {
                open = null;
                await openCanvas(c.rkey, c.visibility);
              }}
            >
              <span class="vis-ico" title={c.visibility}><Icon name={c.visibility === 'private' ? 'lock' : c.visibility === 'shared' ? 'people' : 'globe'} size={14} /></span>
              <span class="grow">{c.name}</span>
              <span class="count">{c.nodeCount}</span>
            </button>
            {#if board.canvas && c.rkey !== board.rkey}
              <button
                class="icon-btn place"
                title="Put a card for “{c.name}” on this canvas"
                aria-label="Put a card for {c.name} on this canvas"
                onclick={() => {
                  open = null;
                  placeCanvas(c.rkey);
                }}><Icon name="plus" size={14} /></button
              >
            {/if}
          </div>
        {/each}
      </div>
      <div class="menu-sep"></div>
      {#if withNotes.length}
        <button
          role="menuitem"
          class="menu-item"
          onclick={() => {
            open = null;
            setNotesOpen(withNotes.map((n) => n.id), anyFolded);
          }}><Icon name="note" size={15} /> {anyFolded ? 'Show all attached notes' : 'Hide all attached notes'}</button
        >
      {/if}
      <button role="menuitem" class="menu-item" onclick={newCanvas}><Icon name="plus" size={15} /> New canvas</button>
      {#if board.rkey}
        {#if confirmDelete}
          <button role="menuitem" class="menu-item danger" onclick={remove}
            ><Icon name="trash" size={15} />
            {leaving ? `Really leave “${board.canvas?.name}”? Your cards and notes leave with you.` : board.visibility === 'shared' ? `Really delete “${board.canvas?.name}” for every member?` : `Really delete “${board.canvas?.name}”?`}</button
          >
        {:else}
          <button role="menuitem" class="menu-item danger" onclick={() => (confirmDelete = true)}
            ><Icon name="trash" size={15} /> {leaving ? 'Leave this shared canvas…' : 'Delete this canvas…'}</button
          >
        {/if}
      {/if}
      {#if me}
        <div class="menu-sep"></div>
        <div class="account">
          {#if avatar}
            <img class="avatar" src={avatar} alt="" draggable="false" onerror={onAvatarError} />
          {:else}
            <span class="avatar">{me.handle.slice(0, 1).toUpperCase()}</span>
          {/if}
          <span class="grow handle" title="@{me.handle}">@{me.handle}</span>
          <button class="icon-btn small" onclick={signOut} title="Sign out"><Icon name="logout" size={15} /> Sign out</button>
        </div>
      {/if}
    </div>
  {/if}

</div>

<style>
  .island {
    position: absolute;
    top: 12px;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    z-index: 20;
  }
  .bar {
    left: 12px;
    max-width: calc(100vw - 24px);
  }
  .logo {
    width: 34px;
    height: 34px;
    border: 0;
    border-radius: 8px;
    background: var(--accent);
    color: white;
    font-size: 19px;
    font-weight: 600;
    cursor: pointer;
    flex: none;
  }
  .logo:hover {
    background: var(--accent-ink);
  }
  .logo.has-avatar {
    padding: 0;
    overflow: hidden;
    border-radius: 50%;
    background: var(--line, #ddd);
  }
  .logo.has-avatar:hover {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .logo img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .name {
    font: inherit;
    font-weight: 600;
    font-size: 14px;
    border: 1px solid transparent;
    border-radius: 7px;
    padding: 6px 4px 6px 8px;
    background: none;
    min-width: 0;
    max-width: 340px;
    field-sizing: content;
    color: var(--ink);
  }
  .name:hover {
    background: var(--hover);
  }
  .name:focus {
    outline: none;
    border-color: var(--accent);
    background: var(--paper);
  }
  .chev {
    min-width: 26px;
    padding: 0 4px;
  }
  .divider {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 4px;
    flex: none;
  }
  .vis {
    font-size: 12px;
    font-weight: 500;
  }
  .vis.public {
    color: var(--accent-ink);
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
    padding: 0 8px 0 6px;
    white-space: nowrap;
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ok);
  }
  .status.busy .dot {
    background: var(--warn);
  }
  .status.bad {
    color: var(--danger);
  }
  .status.bad .dot {
    background: var(--danger);
  }
  .menu {
    top: calc(100% + 6px);
    left: 0;
  }
  .canvases {
    width: 300px;
  }
  .scroll {
    max-height: 50vh;
    overflow: auto;
  }
  .crumb {
    font: inherit;
    font-size: 13px;
    color: var(--muted);
    border: 0;
    background: none;
    border-radius: 7px;
    padding: 6px 6px;
    max-width: 140px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
    flex: none;
  }
  .crumb:hover {
    background: var(--hover);
    color: var(--ink);
  }
  .pdf-name {
    display: inline-block;
    max-width: 260px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-weight: 600;
    padding: 6px 4px;
  }
  .crumb-sep {
    color: var(--muted);
    flex: none;
  }
  .row {
    position: relative;
  }
  .row .menu-item {
    width: 100%;
  }
  .row .place {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    min-width: 26px;
    height: 26px;
    padding: 0;
    display: none;
    background: var(--paper);
  }
  .row:hover .place,
  .row .place:focus-visible {
    display: inline-grid;
    place-items: center;
  }
  .row:hover .count {
    visibility: hidden;
  }
  .menu-item.current {
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-weight: 600;
  }
  .grow {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vis-ico,
  .count {
    color: var(--muted);
    font-size: 12px;
  }
  .warn {
    font-size: 12px;
    color: var(--danger);
    padding: 4px 9px 6px;
  }
  .vis-wrap,
  .bell-wrap {
    position: relative;
    display: inline-flex;
  }
  .bell {
    position: relative;
  }
  .badge {
    position: absolute;
    top: 2px;
    right: 1px;
    min-width: 15px;
    height: 15px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--danger);
    color: white;
    font-size: 10px;
    font-weight: 700;
    line-height: 15px;
    text-align: center;
    box-shadow: 0 0 0 2px var(--paper);
  }
  .notifications {
    width: 340px;
    max-width: calc(100vw - 24px);
    top: calc(100% + 10px);
    left: auto;
    right: -4px;
    padding: 4px;
  }
  .visibility {
    width: 320px;
    top: calc(100% + 10px);
    left: -4px;
  }
  .choice {
    align-items: flex-start;
    padding: 9px;
  }
  .choice:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .choice .grow {
    white-space: normal;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
    line-height: 1.35;
  }
  .confirm .private-warn {
    flex: 1 1 100%;
    color: var(--warn);
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-top: 4px;
    padding: 8px 4px 2px 9px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--ink-soft);
  }
  .confirm span {
    flex: 1;
  }
  .confirm .icon-btn {
    height: 28px;
    font-size: 12px;
  }
  .make-public {
    background: var(--accent) !important;
    color: white !important;
  }
  .account {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 2px 2px 0 9px;
  }
  .avatar {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    flex: none;
    display: grid;
    place-items: center;
    background: linear-gradient(135deg, #8aa0ff, #c48aff);
    color: white;
    font-size: 12px;
    font-weight: 600;
    object-fit: cover;
  }
  .handle {
    font-size: 13px;
    font-weight: 600;
  }
  .account .icon-btn {
    height: 30px;
    font-size: 12px;
  }
  @media (max-width: 720px) {
    .label,
    .vis-text,
    .status {
      display: none;
    }
  }
</style>
