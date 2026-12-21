<script lang="ts">
  /**
   * A Semble collection or Popfeed list on the canvas: what's in it, read live
   * from its owner's repo, as a list to pick from. Dragging a row out (or its +)
   * puts a copy of that card on the canvas; the collection doesn't change. Your
   * own Semble collection can lose a card here (−); adding is on a card's menu.
   */
  import KindTag from './KindTag.svelte';
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { isRef } from '../lib/canvas/model';
  import { profileOf } from '../lib/atproto/identity';
  import { parseAtUri } from '../lib/atproto/uri';
  import { DRAG_TYPE, type Payload } from '../lib/canvas/insert';
  import { resolved } from '../lib/canvas/resolve.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { isBusy, collectionMembers, isSembleCollection, isYours, membersLoading, placeItem, refreshCollection, removeFromCollection } from '../lib/canvas/collections.svelte';
  import { sameRecord } from '../lib/sources/sembleCollections';

  let { node, name, description }: { node: CanvasNode; name: string; description?: string } = $props();

  const uri = $derived(isRef(node.content) ? node.content.uri : '');
  const semble = $derived(isSembleCollection(uri));
  const yours = $derived(isYours(uri));
  const list = $derived(collectionMembers(uri));
  const loading = $derived(membersLoading(uri));
  const changing = $derived(isBusy(uri));

  let owner = $state<string | null>(null);
  $effect(() => {
    const repo = parseAtUri(uri)?.repo;
    owner = null;
    if (!repo || yours) return;
    if (!repo.startsWith('did:')) {
      owner = `@${repo}`;
      return;
    }
    let live = true;
    void profileOf(repo).then((p) => {
      if (live) owner = p.handle && p.handle !== repo ? `@${p.handle}` : null;
    });
    return () => {
      live = false;
    };
  });

  /** Addresses on the canvas, so a row can say its card is there already. */
  const placed = $derived((board.canvas?.nodes ?? []).flatMap((n) => (isRef(n.content) ? [n.content.uri] : [])));
  const isPlaced = (u: string) => placed.some((p) => sameRecord(p, u));

  type Row = { title: string; sub?: string; href?: string; thumb?: string };
  /** Only web addresses become links or pictures: anyone writes these records. */
  const web = (u: string | undefined) => (u && /^https?:\/\//i.test(u) ? u : undefined);
  function row(u: string): Row {
    const r = resolved(u);
    if (r.state === 'loading') return { title: 'Loading…' };
    if (r.state === 'error') return { title: 'Couldn’t read this card', sub: r.message };
    const v = r.view;
    if (v.type === 'card') return v.card.kind === 'note' ? { title: v.card.text || 'Note', sub: 'Semble note' } : { title: v.card.title, sub: v.card.site, href: web(v.card.url), thumb: web(v.card.image) };
    if (v.type === 'popfeed') return { title: v.work.title, sub: [v.work.year, v.work.type].filter(Boolean).join(' · ') || undefined, href: web(v.work.href), thumb: web(v.work.poster) };
    return { title: v.type };
  }

  function dragStart(e: DragEvent, u: string) {
    if (!e.dataTransfer) return;
    const payload: Payload = { kind: 'record', uri: u };
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', u);
    e.dataTransfer.effectAllowed = 'copy';
  }

  const stop = (e: Event) => e.stopPropagation();
</script>

<article class="c-card collection-card">
  <KindTag kind={semble ? 'semble' : 'popfeed'} aside={yours ? 'Yours' : (owner ?? undefined)}>{semble ? 'Semble collection' : 'Popfeed list'}</KindTag>
  <div class="head" title={description}>
    <strong class="name">{name}</strong>
    <span class="count">
      {#if list.state === 'ok'}{list.uris.length}{/if}
      <button
        class="icon-btn tiny"
        class:spin={loading || changing}
        title="Read it again"
        aria-label="Read it again"
        onpointerdown={stop}
        ondblclick={stop}
        onclick={() => refreshCollection(uri)}><Icon name="refresh" size={13} /></button
      >
    </span>
  </div>

  {#if list.state === 'error'}
    <p class="muted empty">{list.message}</p>
  {:else if list.state === 'loading'}
    <p class="muted empty">Reading it…</p>
  {:else if list.uris.length === 0}
    <p class="muted empty">Nothing in it yet.{#if yours} Add cards from their menu.{/if}</p>
  {:else}
    <ul class="items" data-scrollable>
      {#each list.uris as u (u)}
        {@const it = row(u)}
        {@const there = isPlaced(u)}
        <li
          class="item"
          draggable="true"
          ondragstart={(e) => dragStart(e, u)}
          onpointerdown={stop}
          ondblclick={stop}
          title="Drag onto the canvas for a copy of this card"
        >
          {#if it.thumb}<img class="thumb" src={it.thumb} alt="" draggable="false" loading="lazy" />{/if}
          <div class="main">
            {#if it.href}
              <a class="title" href={it.href} target="_blank" rel="noreferrer" draggable="false">{it.title}</a>
            {:else}
              <span class="title">{it.title}</span>
            {/if}
            {#if it.sub}<span class="sub">{it.sub}</span>{/if}
          </div>
          <button
            class="icon-btn tiny"
            class:placed={there}
            title={there ? 'On the canvas: show it' : 'Put a copy on the canvas'}
            aria-label={there ? 'Show it on the canvas' : 'Put a copy on the canvas'}
            onclick={() => placeItem(node.id, u)}><Icon name={there ? 'check' : 'plus'} size={13} /></button
          >
          {#if yours}
            <button
              class="icon-btn tiny remove"
              title="Remove from this collection"
              aria-label="Remove from this collection"
              disabled={changing}
              onclick={() => removeFromCollection(uri, [u])}><Icon name="minus" size={13} /></button
            >
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</article>

<style>
  .collection-card {
    gap: 6px;
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }
  .name {
    flex: 1;
    min-width: 0;
    font-size: 15px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    display: flex;
    align-items: center;
    gap: 2px;
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .empty {
    margin: 4px 0 0;
    font-size: 13px;
  }
  .muted {
    color: var(--muted);
  }
  .items {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    touch-action: pan-y;
    margin: 0 -6px;
    padding: 0;
    list-style: none;
    border-top: 1px solid var(--line);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px;
    border-bottom: 1px solid var(--line);
    cursor: grab;
  }
  .item:hover {
    background: var(--hover);
  }
  .thumb {
    width: 32px;
    height: 32px;
    flex: none;
    object-fit: cover;
    border-radius: 4px;
    background: var(--hover);
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .title {
    font-size: 13px;
    line-height: 1.3;
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  a.title:hover {
    text-decoration: underline;
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tiny {
    width: 24px;
    height: 24px;
    flex: none;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .item .tiny {
    opacity: 0;
  }
  .item:hover .tiny,
  .item:focus-within .tiny,
  .item .tiny.placed {
    opacity: 1;
  }
  .tiny.placed {
    color: var(--accent);
  }
  .remove:hover {
    color: var(--danger);
  }
  @media (pointer: coarse) {
    .item .tiny {
      opacity: 1;
    }
  }
  .spin :global(svg) {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spin :global(svg) {
      animation: none;
    }
  }
</style>
