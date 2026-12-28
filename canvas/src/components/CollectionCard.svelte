<script lang="ts">
  /**
   * A Semble collection, Popfeed list, Skyboard board or Lichen wiki on the canvas: what's in it (a
   * board's tasks under their columns), read live, as a list to pick from. Dragging a row out (or its +)
   * puts a copy of that card on the canvas; the collection doesn't change. Your
   * own Semble collection can lose a card here (−); adding is on a card's menu.
   */
  import KindTag from './KindTag.svelte';
  import Icon from './Icon.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { isRef, recordRef } from '../lib/canvas/model';
  import { LICHEN_WIKI, SKYBOARD_BOARD } from '../lib/nsid';
  import { KIND_STYLE } from '../lib/kinds';
  import { previewOf } from '../lib/canvas/preview.svelte';
  import { profileOf } from '../lib/atproto/identity';
  import { parseAtUri } from '../lib/atproto/uri';
  import { DRAG_TYPE, type Payload } from '../lib/canvas/insert';
  import { resolved } from '../lib/canvas/resolve.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { isBusy, collectionMembers, isSembleCollection, isYours, membersLoading, placeItem, refreshCollection, removeFromCollection } from '../lib/canvas/collections.svelte';
  import { sameRecord } from '../lib/sources/sembleCollections';

  let { node, name, description, href }: { node: CanvasNode; name: string; description?: string; href?: string } = $props();

  const uri = $derived(isRef(node.content) ? node.content.uri : '');
  const semble = $derived(isSembleCollection(uri));
  const yours = $derived(isYours(uri));
  const list = $derived(collectionMembers(uri));
  /** Columns, for a board; one nameless run of everything otherwise. */
  const sections = $derived<{ name?: string; uris: string[] }[]>(list.state === 'ok' ? (list.sections ?? [{ uris: list.uris }]) : []);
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

  type Row = { title: string; sub?: string; href?: string };
  /** Only web addresses become links or pictures: anyone writes these records. */
  const web = (u: string | undefined) => (u && /^https?:\/\//i.test(u) ? u : undefined);
  function row(u: string): Row {
    const listed = list.state === 'ok' ? list.rows?.get(u) : undefined;
    if (listed) return listed;
    const r = resolved(u);
    if (r.state === 'loading') return { title: 'Loading…' };
    if (r.state === 'error') return { title: 'Couldn’t read this card', sub: r.message };
    const v = r.view;
    if (v.type === 'card') return v.card.kind === 'note' ? { title: v.card.text || 'Note', sub: 'Semble note' } : { title: v.card.title, sub: v.card.site, href: web(v.card.url) };
    if (v.type === 'popfeed') return { title: v.work.title, sub: [v.work.year, v.work.type].filter(Boolean).join(' · ') || undefined, href: web(v.work.href) };
    if (v.type === 'skyboard') return { title: v.task.title, sub: v.task.labels.map((l) => l.name).join(' · ') || undefined };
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

  // A row's menu (its … or a right-click): what to do with it, kept inside the card, which clips.
  let cardEl: HTMLElement | undefined = $state();
  let menuEl: HTMLDivElement | undefined = $state();
  let menuH = $state(0);
  let menuFor = $state<{ uri: string; below: number } | null>(null);
  function openMenu(u: string, rowEl: HTMLElement) {
    const listEl = rowEl.parentElement as HTMLElement;
    // Layout offsets (the card is the row's offset parent), unscaled by the canvas's zoom: the row's foot, in the card.
    menuFor = { uri: u, below: rowEl.offsetTop - listEl.scrollTop + rowEl.offsetHeight };
    queueMicrotask(() => menuEl?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }));
  }
  /** Under the row, or as low as fits. */
  const menuTop = $derived(menuFor ? Math.max(6, Math.min(menuFor.below, (cardEl?.clientHeight ?? Infinity) - menuH - 6)) : 0);
  // The action runs before the menu shuts: what it names is read from the open menu.
  const act = (fn: () => unknown) => () => {
    fn();
    menuFor = null;
  };
  // Not left open on a card that's no longer the one in hand.
  $effect(() => {
    if (!board.selected.includes(node.id)) menuFor = null;
  });
  const KIND_OF: Record<string, 'skyboard' | 'lichen'> = { [SKYBOARD_BOARD]: 'skyboard', [LICHEN_WIKI]: 'lichen' };
  const kind = $derived(semble ? 'semble' : (KIND_OF[parseAtUri(uri)?.collection ?? ''] ?? 'popfeed'));
  const KIND_LABEL = { semble: 'Semble collection', popfeed: 'Popfeed list', skyboard: 'Skyboard board', lichen: 'Lichen wiki' };
  const style = $derived(KIND_STYLE[kind]);

  /** The site's own icon, as the library shows it; hidden if the site has none. */
  function favicon(url?: string): string | undefined {
    try {
      const u = new URL(url ?? '');
      // An http: icon would be blocked as mixed content on the https app.
      return u.protocol === 'https:' ? `${u.origin}/favicon.ico` : undefined;
    } catch {
      return undefined;
    }
  }
</script>

<article class="c-card collection-card" bind:this={cardEl}>
  <KindTag {kind} aside={yours ? 'Yours' : (owner ?? undefined)}>{KIND_LABEL[kind]}</KindTag>
  <div class="head" title={description}>
    {#if href}
      <a class="name" {href} target="_blank" rel="noreferrer" draggable="false" onpointerdown={stop}>{name}</a>
    {:else}
      <strong class="name">{name}</strong>
    {/if}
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

  {#if list.state === 'ok' && list.partial}<p class="muted empty">{kind === 'lichen' ? 'This wiki has more notes than Canvas lists.' : 'Some people’s tasks or changes couldn’t be read, so this may be out of date.'}</p>{/if}
  {#if list.state === 'error'}
    <p class="muted empty">{list.message}</p>
  {:else if list.state === 'loading'}
    <p class="muted empty">Reading it…</p>
  {:else if list.uris.length === 0}
    <p class="muted empty">Nothing in it yet.{#if yours} Add cards from their menu.{/if}</p>
  {:else}
    <ul class="items" data-scrollable>
      {#snippet item(u: string)}
        {@const it = row(u)}
        {@const there = isPlaced(u)}
        <li
          class="item"
          draggable="true"
          class:menu-open={menuFor?.uri === u}
          ondragstart={(e) => dragStart(e, u)}
          onpointerdown={stop}
          ondblclick={stop}
          oncontextmenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openMenu(u, e.currentTarget as HTMLElement);
          }}
          {@attach previewOf(recordRef(u))}
        >
          <span class="kind-icon" style:color={style.color} style:background={style.tint}><Icon name={style.icon} size={14} /></span>
          <div class="main">
            {#if it.href}
              <a class="snippet" href={it.href} target="_blank" rel="noreferrer" draggable="false" title={it.title}>{it.title}</a>
            {:else}
              <span class="snippet" title={it.title}>{it.title}</span>
            {/if}
            {#if it.sub}
              <div class="meta">
                {#if favicon(it.href)}<img class="favicon" src={favicon(it.href)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror={(e) => ((e.currentTarget as HTMLElement).hidden = true)} />{/if}
                <span>{it.sub}</span>
              </div>
            {/if}
          </div>
          <span class="end">
            <button
              class="add"
              title="More"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menuFor?.uri === u}
              onclick={(e) => (menuFor?.uri === u ? (menuFor = null) : openMenu(u, (e.currentTarget as HTMLElement).closest('li')!))}><Icon name="more" size={14} /></button
            >
            <button
              class="add"
              class:placed={there}
              title={there ? 'On the canvas: show it' : 'Put a copy on the canvas'}
              aria-label={there ? 'Show it on the canvas' : 'Put a copy on the canvas'}
              onclick={() => placeItem(node.id, u)}><Icon name={there ? 'check' : 'plus'} size={14} /></button
            >
          </span>
        </li>
      {/snippet}
      {#each sections as s, i (i)}
        {#if s.name}<li class="section">{s.name}<span>{s.uris.length}</span></li>{/if}
        {#each s.uris as u (u)}{@render item(u)}{/each}
      {/each}
    </ul>
  {/if}

  {#if menuFor && list.state === 'ok'}
    {@const u = menuFor?.uri ?? ""}
    {@const it = row(u)}
    {@const there = isPlaced(u)}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="menu row-menu"
      role="menu"
      tabindex="-1"
      aria-label={it.title}
      bind:this={menuEl}
      bind:clientHeight={menuH}
      style:top="{menuTop}px"
      onpointerdown={stop}
      ondblclick={stop}
      oncontextmenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onkeydown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') menuFor = null;
      }}
    >
      <button role="menuitem" class="menu-item" onclick={act(() => placeItem(node.id, u))}>
        <Icon name={there ? 'check' : 'plus'} size={15} /><span>{there ? 'Show it on the canvas' : 'Put a copy on the canvas'}</span>
      </button>
      {#if it.href}
        <a role="menuitem" class="menu-item plain" href={it.href} target="_blank" rel="noreferrer" onclick={() => (menuFor = null)}>
          <Icon name="link" size={15} /><span>Open the page</span>
        </a>
      {/if}
      {#if yours}
        <div class="menu-sep"></div>
        <button role="menuitem" class="menu-item danger" disabled={changing} onclick={act(() => removeFromCollection(uri, [u]))}>
          <Icon name="minus" size={15} /><span>Remove from collection</span>
        </button>
      {/if}
    </div>
  {/if}
</article>

<svelte:window
  onpointerdowncapture={(e) => {
    if (menuFor && !menuEl?.contains(e.target as Node)) menuFor = null;
  }}
/>

<style>
  .collection-card {
    gap: 6px;
    position: relative;
  }
  .row-menu {
    right: 8px;
    min-width: 200px;
    z-index: 5;
  }
  .row-menu .menu-item {
    width: 100%;
  }
  a.menu-item.plain {
    color: inherit;
    text-decoration: none;
    box-sizing: border-box;
  }
  .item.menu-open {
    background: var(--paper);
    border-color: var(--line);
  }
  .item.menu-open .add {
    opacity: 1;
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
  a.name {
    font-weight: 700;
    color: var(--ink);
    text-decoration: none;
  }
  a.name:hover {
    text-decoration: underline;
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
  /* Rows as the library draws them: a kind tile, one line of title, one of where it's from. */
  .items {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    touch-action: pan-y;
    margin: 0 -6px;
    padding: 0;
    list-style: none;
  }
  .section {
    display: flex;
    gap: 6px;
    padding: 8px 8px 3px;
    font-size: 11px;
    font-weight: 600;
    color: var(--ink-soft);
  }
  .section span {
    font-weight: 400;
    color: var(--muted);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 6px 6px 8px;
    border-radius: 9px;
    border: 1px solid transparent;
    cursor: grab;
  }
  .item:hover {
    background: var(--paper);
    border-color: var(--line);
    box-shadow: var(--shadow-sm);
  }
  .item:active {
    cursor: grabbing;
  }
  .kind-icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .snippet {
    display: block;
    font-size: 13px;
    line-height: 1.35;
    font-weight: 550;
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  a.snippet:hover {
    text-decoration: underline;
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 1px;
    min-width: 0;
    font-size: 11px;
    color: var(--muted);
  }
  .meta span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .favicon {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 2px;
  }
  .end {
    flex: none;
    display: flex;
    gap: 4px;
  }
  .add {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink-soft);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .item:hover .add,
  .item:focus-within .add,
  .add.placed {
    opacity: 1;
  }
  .add:hover {
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  .add.placed {
    background: var(--accent-soft);
    border-color: transparent;
    color: var(--accent-ink);
  }
  .tiny {
    width: 24px;
    height: 24px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  @media (hover: none) {
    .add {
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
