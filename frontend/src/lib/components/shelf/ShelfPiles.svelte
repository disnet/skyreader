<script lang="ts">
  // The Shelf in the new desktop design: each collection a pile of its covers, in
  // the reader's own order, the pinned ones first. Everything on the Shelf leads,
  // and what's in no collection comes last. One is dragged to move it, or moved
  // from its menu.
  import { tick } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import { savedCoverUrl } from '$lib/services/api';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { shelfLinkLabel, type SavedItem, type ShelfCollection } from '$lib/types';
  import { decodeEntities } from '$lib/utils/entities';
  import { pinnedFirst } from '$lib/utils/shelf';
  import NewCollection from './NewCollection.svelte';
  import { EVERYTHING, LOOSE, coverName, pileCovers } from './pile';

  type Menu = Parameters<typeof PopoverMenu>[1]['items'];

  interface Props {
    /** What's in no collection. */
    loose: SavedItem[];
    /** What a collection's menu offers, but for its place among the others. */
    menu: (collection: ShelfCollection) => Menu;
    /** The pile opening or closing, whose covers move to and from their places. */
    moving: string | null;
    onOpen: (id: string) => void;
    onImport: () => void;
  }

  let { loose, menu, moving, onOpen, onImport }: Props = $props();

  let collections = $derived(pinnedFirst(shelfStore.collections));
  let menuOpen = $state<string | null>(null);

  function open(e: MouseEvent, id: string) {
    // A new tab or window is the link's own.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(id);
  }

  /** What's under a collection's name. */
  function line(c: ShelfCollection): string {
    // Until the saves arrive, what the collection says it holds.
    const n = shelfStore.itemsIn(c.id).length || (savesStore.loading ? c.items.length : 0);
    const count = n === 0 ? 'Empty' : pieces(n);
    if (!c.link) return count;
    if (shelfStore.isSyncing(c.id)) return `${count} · Syncing…`;
    const pending = shelfStore.pendingIn(c.id);
    if (pending === 0) return count;
    return `${count} · ${pending} ${c.link.provider === 'bookmarks' ? 'not bookmarked' : `not on ${shelfLinkLabel(c.link)}`} yet`;
  }

  const pieces = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'piece' : 'pieces'}`;

  // --- Their order ---
  /** Move one to just before or after another. Pinned ones stay ahead of the rest. */
  function place(id: string, target: string, after: boolean) {
    const ids = collections.map((c) => c.id).filter((other) => other !== id);
    ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, id);
    const byId = new Map(collections.map((c) => [c.id, c]));
    const next = pinnedFirst(ids.map((other) => byId.get(other)!)).map((c) => c.id);
    if (next.some((other, i) => other !== collections[i].id)) {
      void shelfStore.reorderCollections(next);
    }
  }

  /** `place`, from the menu: the pile moves with its menu, and keeps the focus. */
  async function step(id: string, target: string, after: boolean) {
    const held = document.activeElement as HTMLElement | null;
    place(id, target, after);
    await tick();
    held?.focus();
  }

  function menuFor(c: ShelfCollection, i: number): Menu {
    const offline = !shelfStore.canWrite;
    const before = collections[i - 1];
    const after = collections[i + 1];
    const [first, ...rest] = menu(c);
    return [
      first,
      // Always both, so a second press on one never lands on what's under it.
      {
        label: 'Move left',
        icon: 'arrow-left',
        keepOpen: true,
        disabled: offline || !before || !!before.pinned !== !!c.pinned,
        onclick: () => void step(c.id, before.id, false),
      },
      {
        label: 'Move right',
        icon: 'arrow-right',
        keepOpen: true,
        disabled: offline || !after || !!after.pinned !== !!c.pinned,
        onclick: () => void step(c.id, after.id, true),
      },
      ...rest,
    ];
  }

  let dragged = $state<string | null>(null);
  let over = $state<{ id: string; after: boolean } | null>(null);

  function dragOver(e: DragEvent, id: string) {
    if (!dragged) return;
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    over = dragged === id ? null : { id, after: e.clientX > box.left + box.width / 2 };
  }

  function drop(e: DragEvent) {
    if (!dragged) return;
    e.preventDefault();
    if (over) place(dragged, over.id, over.after);
    dragged = over = null;
  }
</script>

{#snippet stack(id: string, items: SavedItem[])}
  {@const covers = pileCovers(items)}
  <span class="stack" aria-hidden="true">
    {#each covers.toReversed() as save, i (save.rkey)}
      {@const picture = savedCoverUrl(save)}
      <span
        class="cover"
        style:--under={covers.length - 1 - i}
        style:view-transition-name={moving === id ? coverName(save.rkey) : undefined}
      >
        <span class="words">
          {decodeEntities(save.title || '') || save.domain}
          {#if save.description}<em>{decodeEntities(save.description)}</em>{/if}
        </span>
        {#if picture}
          <img
            src={picture}
            alt=""
            loading="lazy"
            draggable="false"
            onerror={(e) => e.currentTarget.remove()}
          />
        {/if}
      </span>
    {:else}
      <span class="cover empty"></span>
    {/each}
  </span>
{/snippet}

<!-- The list takes the drop: the line saying where it goes is between the piles. -->
<ul
  class="piles"
  aria-label="Collections"
  ondragover={(e) => dragged && over && e.preventDefault()}
  ondrop={drop}
>
  <li>
    <a class="pile" href="/shelf?collection={EVERYTHING}" onclick={(e) => open(e, EVERYTHING)}>
      {@render stack(EVERYTHING, shelfStore.items)}
      <span class="name">Everything</span>
      <span class="count"
        >{savesStore.loading && shelfStore.items.length === 0
          ? 'Loading…'
          : pieces(shelfStore.items.length)}</span
      >
    </a>
  </li>
  {#each collections as collection, i (collection.id)}
    {@const id = collection.id}
    <li
      class:dragged={dragged === id}
      class:before={over?.id === id && !over.after}
      class:after={over?.id === id && over.after}
      class:menu-open={menuOpen === id}
      ondragover={(e) => dragOver(e, id)}
    >
      <a
        class="pile"
        href="/shelf?collection={id}"
        draggable={shelfStore.canWrite}
        onclick={(e) => open(e, id)}
        ondragstart={(e) => {
          dragged = id;
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
        ondragend={() => (dragged = over = null)}
      >
        {@render stack(id, shelfStore.itemsIn(id))}
        <span class="name">
          <span>{collection.name}</span>
          {#if collection.pinned}
            <span class="mark" role="img" aria-label="Pinned" title="Pinned"
              ><Icon name="pin" size={13} /></span
            >
          {/if}
          {#if collection.link}
            {@const linked = `Linked to ${shelfLinkLabel(collection.link)}, public`}
            <span class="mark" role="img" aria-label={linked} title={linked}
              ><Icon name="link" size={13} /></span
            >
          {/if}
        </span>
        <span class="count">{line(collection)}</span>
      </a>
      <div class="more">
        <PopoverMenu
          label="More for {collection.name}"
          items={menuFor(collection, i)}
          bind:open={() => menuOpen === id, (now) => (menuOpen = now ? id : null)}
        />
      </div>
    </li>
  {/each}
  {#if loose.length > 0}
    <li>
      <a class="pile" href="/shelf?collection={LOOSE}" onclick={(e) => open(e, LOOSE)}>
        {@render stack(LOOSE, loose)}
        <span class="name">Not in a collection</span>
        <span class="count">{pieces(loose.length)}</span>
      </a>
    </li>
  {/if}
  <li><NewCollection place onCreated={onOpen} {onImport} /></li>
</ul>

<style>
  .piles {
    --pile-height: 12.25rem;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(13.5rem, 1fr));
    gap: 2rem 1.75rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  /* Two side by side on a phone. */
  @media (--shell-mobile) {
    .piles {
      --pile-height: 8.5rem;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
      gap: 1.5rem 0.875rem;
    }
  }

  li {
    position: relative;
    min-width: 0;
  }

  .pile {
    display: block;
    color: var(--color-text);
    text-decoration: none;
  }

  .pile:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 6px;
    border-radius: 8px;
  }

  .stack {
    display: block;
    position: relative;
    height: var(--pile-height);
    margin-bottom: 0.8125rem;
  }

  .cover {
    position: absolute;
    inset: 1.375rem 1.625rem 0 0;
    overflow: hidden;
    border-radius: 14px;
    background: var(--ground-card);
    box-shadow: var(--shadow-ground);
    transform: translate(calc(var(--under, 0) * 0.75rem), calc(var(--under, 0) * -0.625rem));
    transition: transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .pile:hover .cover {
    transform: translate(calc(var(--under, 0) * 1.0625rem), calc(var(--under, 0) * -0.8125rem));
  }

  @media (--shell-mobile) {
    .cover {
      inset: 1.125rem 1.25rem 0 0;
    }
  }

  .cover.empty {
    border: 2px dashed color-mix(in srgb, var(--ground-dim) 55%, transparent);
    background: none;
    box-shadow: none;
  }

  .words {
    display: block;
    height: 100%;
    box-sizing: border-box;
    padding: 0.875rem 1rem;
    font-family: var(--font-serif);
    font-size: var(--text-md);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  em {
    display: block;
    margin-top: 0.375rem;
    font-size: var(--text-sm);
    font-style: normal;
    color: var(--ground-dim);
  }

  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    background: var(--ground-card);
  }

  .name {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-base);
    font-weight: var(--weight-semibold);
  }

  .name > span:first-child,
  .count {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mark {
    display: inline-flex;
    flex: none;
    color: var(--ground-dim);
  }

  .count {
    display: block;
    margin-top: 0.0625rem;
    font-size: var(--text-sm);
    color: var(--ground-dim);
  }

  li:has(.more) .name,
  li:has(.more) .count {
    margin-right: 2.25rem;
  }

  .more {
    position: absolute;
    right: 0;
    bottom: 0.25rem;
  }

  li.menu-open {
    z-index: 2;
  }

  @media (hover: hover) {
    li:not(:hover, :focus-within, .menu-open) .more {
      opacity: 0;
    }
  }

  .dragged {
    opacity: 0.35;
  }

  .before::before,
  .after::after {
    content: '';
    position: absolute;
    inset-block: 0;
    width: 3px;
    border-radius: 3px;
    background: var(--color-primary);
  }

  .before::before {
    left: -1rem;
  }

  .after::after {
    right: -1rem;
  }

  @media (prefers-reduced-motion: reduce) {
    .cover {
      transition: none;
    }
  }
</style>
