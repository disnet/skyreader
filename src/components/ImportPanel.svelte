<script lang="ts">
  import { auth, connectSkyreader } from '../lib/atproto/auth.svelte';
  import { postUriFromInput } from '../lib/atproto/uri';
  import { DRAG_TYPE, insertPayload, onCanvas, type Payload } from '../lib/canvas/insert';
  import { board } from '../lib/canvas/store.svelte';
  import { seed } from '../lib/canvas/resolve.svelte';
  import { viewCenter } from '../lib/canvas/view.svelte';
  import { canonicalPostUri, getPost, listAuthorPosts, type PostSummary } from '../lib/sources/bluesky';
  import { loadSembleLibrary, type SembleLibrary } from '../lib/sources/semble';
  import {
    highlightComment,
    highlightPassage,
    listHighlights,
    listSaves,
    SpacesError,
    type MarginNoteValue,
    type SavedValue,
    type SpaceItem,
  } from '../lib/sources/skyreader';
  import { relativeTime } from '../lib/time';

  type Tab = 'bluesky' | 'semble' | 'skyreader';
  let tab = $state<Tab>('bluesky');
  let filter = $state('');

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);

  // --- Bluesky ---
  let posts = $state<PostSummary[]>([]);
  let postCursor = $state<string | undefined>();
  let postsLoading = $state(false);
  let postsError = $state<string | null>(null);
  let postsLoadedFor: string | null = null;
  let pasted = $state('');
  let pasteError = $state<string | null>(null);

  async function morePosts() {
    if (!me || postsLoading) return;
    postsLoading = true;
    postsError = null;
    try {
      const page = await listAuthorPosts(me.did, postCursor);
      for (const p of page.posts) seed(p.uri, { type: 'post', post: p });
      posts = [...posts, ...page.posts];
      postCursor = page.posts.length ? page.cursor : undefined;
    } catch (err) {
      postsError = err instanceof Error ? err.message : String(err);
    } finally {
      postsLoading = false;
    }
  }

  async function addPasted(e: SubmitEvent) {
    e.preventDefault();
    pasteError = null;
    const raw = postUriFromInput(pasted);
    if (!raw) {
      pasteError = 'Paste a bsky.app post link or an at:// post URI.';
      return;
    }
    try {
      const uri = await canonicalPostUri(raw);
      const post = await getPost(uri);
      if (!post) throw new Error('Post not found');
      seed(uri, { type: 'post', post });
      place({ kind: 'record', uri, cid: post.cid });
      pasted = '';
    } catch (err) {
      pasteError = err instanceof Error ? err.message : String(err);
    }
  }

  // --- Semble ---
  let semble = $state<SembleLibrary | null>(null);
  let sembleLoading = $state(false);
  let sembleError = $state<string | null>(null);
  let openCollections = $state<Record<string, boolean>>({});

  async function loadSemble() {
    if (!me || sembleLoading) return;
    sembleLoading = true;
    sembleError = null;
    try {
      const lib = await loadSembleLibrary(me.did);
      for (const [uri, card] of lib.cards) seed(uri, { type: 'card', card });
      for (const c of lib.collections) seed(c.uri, { type: 'collection', name: c.name, description: c.description });
      semble = lib;
    } catch (err) {
      sembleError = err instanceof Error ? err.message : String(err);
    } finally {
      sembleLoading = false;
    }
  }

  // --- Skyreader ---
  let saves = $state<SpaceItem<SavedValue>[]>([]);
  let highlights = $state<SpaceItem<MarginNoteValue>[]>([]);
  let skyLoading = $state(false);
  let skyError = $state<string | null>(null);
  let skyLoadedFor: string | null = null;
  let skyView = $state<'saves' | 'highlights'>('saves');

  async function loadSkyreader() {
    if (!me || !me.skyreader || skyLoading) return;
    skyLoading = true;
    skyError = null;
    try {
      const [s, h] = await Promise.all([listSaves(me.session), listHighlights(me.session)]);
      for (const item of s) seed(item.uri, { type: 'save', save: item.value });
      for (const item of h) seed(item.uri, { type: 'highlight', note: item.value });
      saves = s;
      highlights = h;
    } catch (err) {
      skyError =
        err instanceof SpacesError && err.code === 'forbidden'
          ? `${err.message} Try connecting Skyreader again.`
          : err instanceof Error
            ? err.message
            : String(err);
    } finally {
      skyLoading = false;
    }
  }

  $effect(() => {
    if (!me) return;
    if (tab === 'bluesky' && postsLoadedFor !== me.did) {
      postsLoadedFor = me.did;
      void morePosts();
    } else if (tab === 'semble' && !semble && !sembleError) {
      void loadSemble();
    } else if (tab === 'skyreader' && me.skyreader && skyLoadedFor !== me.did) {
      skyLoadedFor = me.did;
      void loadSkyreader();
    }
  });

  // --- placing ---
  function place(payload: Payload) {
    if (!board.canvas) return;
    const c = viewCenter();
    const ids = insertPayload(payload, { x: c.x - 130, y: c.y - 85 });
    board.selected = ids.slice(0, 1);
  }

  function dragStart(e: DragEvent, payload: Payload) {
    e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(payload));
    e.dataTransfer?.setData('text/plain', payload.uri);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
  }

  const q = $derived(filter.trim().toLowerCase());
  const match = (...parts: (string | undefined)[]) => !q || parts.some((p) => p?.toLowerCase().includes(q));
</script>

<aside class="panel">
  <nav class="tabs" aria-label="Sources">
    <button class:on={tab === 'bluesky'} onclick={() => (tab = 'bluesky')}>Bluesky</button>
    <button class:on={tab === 'semble'} onclick={() => (tab = 'semble')}>Semble</button>
    <button class:on={tab === 'skyreader'} onclick={() => (tab = 'skyreader')}>Skyreader</button>
  </nav>
  <input class="filter" type="search" placeholder="Filter" bind:value={filter} />
  <p class="tip">Drag onto the canvas, or click + to drop it in the middle.</p>

  <div class="list">
    {#if tab === 'bluesky'}
      <form class="paste" onsubmit={addPasted}>
        <input placeholder="Paste any bsky.app post link" bind:value={pasted} />
        <button type="submit">Add</button>
      </form>
      {#if pasteError}<p class="error">{pasteError}</p>{/if}
      <h3>Your posts</h3>
      {#each posts.filter((p) => match(p.text, p.external?.title)) as p (p.uri)}
        {@const payload: Payload = { kind: 'record', uri: p.uri, cid: p.cid }}
        <div class="item" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
          <div class="main">
            <div class="meta">{relativeTime(p.createdAt)}{#if p.images.length} · {p.images.length} image{p.images.length > 1 ? 's' : ''}{/if}</div>
            <div class="snippet">{p.text || p.external?.title || '(no text)'}</div>
          </div>
          <button class="add" class:placed={onCanvas(p.uri)} title="Add to canvas" onclick={() => place(payload)}>+</button>
        </div>
      {/each}
      {#if postsError}<p class="error">{postsError}</p>{/if}
      {#if postCursor}
        <button class="more" disabled={postsLoading} onclick={morePosts}>{postsLoading ? 'Loading…' : 'Load more'}</button>
      {:else if postsLoading}
        <p class="muted">Loading…</p>
      {:else if posts.length === 0}
        <p class="muted">No posts yet.</p>
      {/if}
    {:else if tab === 'semble'}
      {#if sembleLoading}
        <p class="muted">Loading your Semble library…</p>
      {:else if sembleError}
        <p class="error">{sembleError}</p>
        <button class="more" onclick={loadSemble}>Try again</button>
      {:else if semble}
        {#if semble.collections.length === 0 && semble.loose.length === 0}
          <p class="muted">No Semble cards or collections in your repo.</p>
        {/if}
        {#each semble.collections.filter((c) => match(c.name, c.description) || c.cardUris.some((u) => match(semble?.cards.get(u)?.title))) as c (c.uri)}
          {@const payload: Payload = { kind: 'collection', uri: c.uri, cid: c.cid, cardUris: c.cardUris }}
          <div class="collection">
            <div class="item" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <button class="twisty" onclick={() => (openCollections[c.uri] = !openCollections[c.uri])} aria-label="Show cards"
                >{openCollections[c.uri] ? '▾' : '▸'}</button
              >
              <div class="main">
                <div class="snippet"><strong>{c.name}</strong></div>
                <div class="meta">{c.cardUris.length} card{c.cardUris.length === 1 ? '' : 's'} · adds as a frame</div>
              </div>
              <button class="add" class:placed={onCanvas(c.uri)} title="Add collection as a frame" onclick={() => place(payload)}>+</button>
            </div>
            {#if openCollections[c.uri]}
              {#each c.cardUris as uri (uri)}
                {@const card = semble.cards.get(uri)}
                {@const cardPayload: Payload = { kind: 'record', uri, cid: card?.cid }}
                <div class="item nested" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, cardPayload)}>
                  <div class="main">
                    <div class="snippet">{card?.title ?? uri}</div>
                    {#if card?.site}<div class="meta">{card.site}</div>{/if}
                  </div>
                  <button class="add" class:placed={onCanvas(uri)} onclick={() => place(cardPayload)}>+</button>
                </div>
              {/each}
            {/if}
          </div>
        {/each}
        {#if semble.loose.length}
          <h3>Cards in no collection</h3>
          {#each semble.loose.filter((u) => match(semble?.cards.get(u)?.title, semble?.cards.get(u)?.text)) as uri (uri)}
            {@const card = semble.cards.get(uri)!}
            {@const payload: Payload = { kind: 'record', uri, cid: card.cid }}
            <div class="item" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <div class="main">
                <div class="snippet">{card.kind === 'note' ? card.text : card.title}</div>
                {#if card.site}<div class="meta">{card.site}</div>{/if}
              </div>
              <button class="add" class:placed={onCanvas(uri)} onclick={() => place(payload)}>+</button>
            </div>
          {/each}
        {/if}
      {/if}
    {:else if tab === 'skyreader'}
      {#if !me?.skyreader}
        <div class="connect">
          <p>Your Skyreader saves and highlights live in private atproto Spaces on your PDS.</p>
          <p>epsilon needs read access to them. It never writes to Skyreader, and a canvas only stores the address of a save, so what you place stays private.</p>
          <button class="primary" onclick={() => connectSkyreader()}>Connect Skyreader</button>
        </div>
      {:else}
        <div class="seg">
          <button class:on={skyView === 'saves'} onclick={() => (skyView = 'saves')}>Saves ({saves.length})</button>
          <button class:on={skyView === 'highlights'} onclick={() => (skyView = 'highlights')}>Highlights ({highlights.length})</button>
        </div>
        {#if skyLoading}
          <p class="muted">Loading…</p>
        {:else if skyError}
          <p class="error">{skyError}</p>
          <button class="more" onclick={loadSkyreader}>Try again</button>
          <button class="more" onclick={() => connectSkyreader()}>Connect again</button>
        {:else if skyView === 'saves'}
          {#if saves.length === 0}<p class="muted">No saves in your Skyreader space.</p>{/if}
          {#each saves.filter((s) => match(s.value.title, s.value.domain, s.value.author)) as s (s.uri)}
            {@const payload: Payload = { kind: 'space', uri: s.uri }}
            <div class="item" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <div class="main">
                <div class="snippet">{s.value.title || s.value.url || 'Untitled'}</div>
                <div class="meta">{[s.value.domain, relativeTime(s.value.savedAt)].filter(Boolean).join(' · ')}</div>
              </div>
              <button class="add" class:placed={onCanvas(s.uri)} onclick={() => place(payload)}>+</button>
            </div>
          {/each}
        {:else}
          {#if highlights.length === 0}<p class="muted">No highlights in your Skyreader space.</p>{/if}
          {#each highlights.filter((h) => match(highlightPassage(h.value), highlightComment(h.value), h.value.target?.title)) as h (h.uri)}
            {@const payload: Payload = { kind: 'space', uri: h.uri }}
            <div class="item" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <div class="main">
                <div class="snippet quote">“{highlightPassage(h.value)}”</div>
                <div class="meta">{h.value.target?.title ?? ''}</div>
              </div>
              <button class="add" class:placed={onCanvas(h.uri)} onclick={() => place(payload)}>+</button>
            </div>
          {/each}
        {/if}
      {/if}
    {/if}
  </div>
</aside>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    width: 320px;
    min-width: 320px;
    border-right: 1px solid var(--line);
    background: var(--paper);
    min-height: 0;
  }
  .tabs {
    display: flex;
    border-bottom: 1px solid var(--line);
  }
  .tabs button {
    flex: 1;
    font: inherit;
    font-size: 13px;
    padding: 10px 4px;
    background: none;
    border: 0;
    border-bottom: 2px solid transparent;
    cursor: pointer;
    color: var(--muted);
  }
  .tabs button.on {
    color: var(--ink);
    border-bottom-color: var(--accent);
    font-weight: 600;
  }
  .filter {
    margin: 10px 12px 0;
    font: inherit;
    font-size: 13px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .tip {
    margin: 6px 12px;
    font-size: 11px;
    color: var(--muted);
  }
  .list {
    overflow-y: auto;
    padding: 0 8px 16px;
    flex: 1;
  }
  h3 {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 14px 4px 6px;
  }
  .item {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 8px;
    border-radius: 8px;
    cursor: grab;
    border: 1px solid transparent;
  }
  .item:hover {
    background: var(--canvas);
    border-color: var(--line);
  }
  .item.nested {
    margin-left: 22px;
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .snippet {
    font-size: 13px;
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .snippet.quote {
    font-style: italic;
  }
  .meta {
    font-size: 11px;
    color: var(--muted);
    margin-top: 2px;
  }
  .add {
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    border: 1px solid var(--line);
    background: var(--paper);
    cursor: pointer;
    font-size: 16px;
    line-height: 1;
  }
  .add.placed {
    background: var(--accent-soft);
    border-color: var(--accent-soft);
  }
  .twisty {
    background: none;
    border: 0;
    cursor: pointer;
    padding: 0 2px;
    color: var(--muted);
  }
  .paste {
    display: flex;
    gap: 6px;
    margin: 8px 4px 0;
  }
  .paste input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 13px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .paste button,
  .more,
  .seg button {
    font: inherit;
    font-size: 13px;
    padding: 6px 10px;
    border: 1px solid var(--line);
    background: var(--paper);
    border-radius: 6px;
    cursor: pointer;
  }
  .more {
    margin: 8px 4px;
  }
  .seg {
    display: flex;
    gap: 6px;
    margin: 10px 4px;
  }
  .seg button.on {
    background: var(--ink);
    color: white;
    border-color: var(--ink);
  }
  .connect {
    padding: 8px 6px;
    font-size: 13px;
    line-height: 1.45;
  }
  .primary {
    font: inherit;
    padding: 8px 14px;
    border-radius: 8px;
    border: 0;
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  .muted {
    color: var(--muted);
    font-size: 13px;
    margin: 8px 4px;
  }
  .error {
    color: var(--danger);
    font-size: 13px;
    margin: 8px 4px;
  }
</style>
