<script lang="ts">
  // The Shelf in the new desktop design: each collection a pile of its covers, in
  // the reader's own order, the pinned ones first. Everything leads, and what
  // was kept by hand and never filed comes last, while there is any. One is dragged to move it, or moved
  // from its menu. The ones they read along with lie among them, with the faces
  // of who else does.
  import { tick } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import { profileService } from '$lib/services/profiles';
  import { auth } from '$lib/stores/auth.svelte';
  import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
  import { roomsStore, type JoinedRoom } from '$lib/stores/rooms.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { shelfLinkLabel, type BlueskyProfile, type ShelfCollection } from '$lib/types';
  import { ownerLabel, readingAlongLabel } from '$lib/utils/sharedCollection';
  import { collectionPath, sharedPath } from '$lib/utils/viewNav';
  import Faces from './Faces.svelte';
  import NearbyPiles from './NearbyPiles.svelte';
  import NewCollection from './NewCollection.svelte';
  import Pile from './Pile.svelte';
  import PileGrid from './PileGrid.svelte';
  import { EVERYTHING, KEPT, sharedPieces, shelfPiles, type ShelfPile } from './pile';

  type Menu = Parameters<typeof PopoverMenu>[1]['items'];

  interface Props {
    /** What a collection's menu offers, but for its place among the others. */
    menu: (collection: ShelfCollection) => Menu;
    /** And one of someone else's that they read along with. */
    sharedMenu: (room: JoinedRoom) => Menu;
    /** The pile opening or closing, whose covers move to and from their places. */
    moving: string | null;
    onOpen: (id: string) => void;
    onImport: () => void;
    onReadAlong: () => void;
  }

  let { menu, sharedMenu, moving, onOpen, onImport, onReadAlong }: Props = $props();

  let piles = $derived(shelfPiles(shelfStore.collections, roomsStore.rooms, shelfStore.placeOf));
  let menuOpen = $state<string | null>(null);

  /** The at-uri of a pile others can see, if they can. */
  function publicUri(pile: ShelfPile): string | null {
    if (pile.room) return pile.room.subject;
    const link = pile.own?.link;
    return link && link.provider !== 'bookmarks' ? link.uri : null;
  }

  $effect(() => {
    for (const pile of piles) {
      const uri = publicUri(pile);
      if (uri) void readingAlongStore.load(uri);
    }
  });

  // Whose the others are.
  let owners = $state.raw(new Map<string, BlueskyProfile>());
  let ownersAsked = '';
  $effect(() => {
    const dids = [...new Set(piles.flatMap((p) => (p.room ? [p.room.info.ownerDid] : [])))];
    if (dids.length === 0 || dids.join() === ownersAsked) return;
    ownersAsked = dids.join();
    void profileService.getProfiles(dids).then((found) => (owners = found));
  });

  /** What's under a collection's name. */
  function ownLine(c: ShelfCollection): string {
    // Until the saves arrive, what the collection says it holds.
    const n = shelfStore.itemsIn(c.id).length || (savesStore.loading ? c.items.length : 0);
    const count = n === 0 ? 'Empty' : saves(n);
    if (!c.link) return count;
    const along =
      c.link.provider === 'bookmarks' ? 0 : (readingAlongStore.of(c.link.uri)?.total ?? 0);
    if (shelfStore.isSyncing(c.id)) return `${count} · Syncing…`;
    const pending = shelfStore.pendingIn(c.id);
    if (pending === 0) return along > 0 ? `${count} · ${readingAlongLabel(along)}` : count;
    return `${count} · ${pending} ${c.link.provider === 'bookmarks' ? 'not bookmarked' : `not on ${shelfLinkLabel(c.link)}`} yet`;
  }

  function sharedLine(room: JoinedRoom): string {
    const total = Math.max(1, readingAlongStore.of(room.subject)?.total ?? 1);
    return [ownerLabel(room.info, owners, auth.user?.did), `${total.toLocaleString()} reading`]
      .filter(Boolean)
      .join(' · ');
  }

  const saves = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'save' : 'saves'}`;

  // --- Their order ---
  /** Move one to just before or after another. Pinned ones stay ahead of the rest. */
  function place(id: string, target: string, after: boolean) {
    const ids = piles.map((p) => p.id).filter((other) => other !== id);
    ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, id);
    const pinned = new Set(piles.filter((p) => p.pinned).map((p) => p.id));
    const next = [...ids.filter((i) => pinned.has(i)), ...ids.filter((i) => !pinned.has(i))];
    if (next.some((other, i) => other !== piles[i].id)) void shelfStore.reorderCollections(next);
  }

  /** `place`, from the menu: the pile moves with its menu, and keeps the focus. */
  async function step(id: string, target: string, after: boolean) {
    const held = document.activeElement as HTMLElement | null;
    place(id, target, after);
    await tick();
    held?.focus();
  }

  function menuFor(p: ShelfPile, i: number): Menu {
    const offline = !shelfStore.canWrite;
    const before = piles[i - 1];
    const after = piles[i + 1];
    const [first, ...rest] = p.own ? menu(p.own) : sharedMenu(p.room!);
    return [
      first,
      // Always both, so a second press on one never lands on what's under it.
      {
        label: 'Move left',
        icon: 'arrow-left',
        keepOpen: true,
        disabled: offline || !before || before.pinned !== p.pinned,
        onclick: () => void step(p.id, before.id, false),
      },
      {
        label: 'Move right',
        icon: 'arrow-right',
        keepOpen: true,
        disabled: offline || !after || after.pinned !== p.pinned,
        onclick: () => void step(p.id, after.id, true),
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

<!-- The list takes the drop: the line saying where it goes is between the piles. -->
<PileGrid
  aria-label="Collections"
  ondragover={(e) => dragged && over && e.preventDefault()}
  ondrop={drop}
>
  <li>
    <Pile
      href={collectionPath(EVERYTHING)}
      name="Everything"
      items={shelfStore.items}
      moving={moving === EVERYTHING}
      onOpen={() => onOpen(EVERYTHING)}
    >
      {#snippet line()}{savesStore.loading && shelfStore.items.length === 0
          ? 'Loading…'
          : saves(shelfStore.items.length)}{/snippet}
    </Pile>
  </li>
  {#each piles as pile, i (pile.id)}
    {@const { id, own, room } = pile}
    {@const uri = publicUri(pile)}
    {@const faces = uri
      ? (readingAlongStore.of(uri)?.readers ?? []).filter((r) => r.did !== auth.user?.did)
      : []}
    <li
      class:dragged={dragged === id}
      class:before={over?.id === id && !over.after}
      class:after={over?.id === id && over.after}
      class:menu-open={menuOpen === id}
      ondragover={(e) => dragOver(e, id)}
    >
      <Pile
        href={own ? collectionPath(id) : sharedPath(id)}
        name={pile.name}
        items={own ? shelfStore.itemsIn(id) : sharedPieces(room!.items)}
        moving={moving === id}
        onOpen={() => onOpen(id)}
        draggable={shelfStore.canWrite}
        ondragstart={(e) => {
          dragged = id;
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
        ondragend={() => (dragged = over = null)}
      >
        {#snippet marks()}
          {#if pile.pinned}
            <span class="mark" role="img" aria-label="Pinned" title="Pinned"
              ><Icon name="pin" size={13} /></span
            >
          {/if}
          {#if own?.link}
            {@const linked = uri
              ? `Shared on ${shelfLinkLabel(own.link)}, public`
              : `Linked to ${shelfLinkLabel(own.link)}, public`}
            <span class="mark" role="img" aria-label={linked} title={linked}
              ><Icon name={uri ? 'globe' : 'link'} size={13} /></span
            >
          {/if}
        {/snippet}
        {#snippet line()}
          <span class="line">
            {#if faces.length > 0}<Faces people={faces} />{/if}
            <span>{own ? ownLine(own) : sharedLine(room!)}</span>
          </span>
        {/snippet}
      </Pile>
      <div class="more">
        <PopoverMenu
          label="More for {pile.name}"
          items={menuFor(pile, i)}
          bind:open={() => menuOpen === id, (now) => (menuOpen = now ? id : null)}
        />
      </div>
    </li>
  {/each}
  {#if shelfStore.kept.length > 0}
    <li>
      <Pile
        href={collectionPath(KEPT)}
        name="Kept"
        items={shelfStore.kept}
        moving={moving === KEPT}
        onOpen={() => onOpen(KEPT)}
      >
        {#snippet line()}{saves(shelfStore.kept.length)}{/snippet}
      </Pile>
    </li>
  {/if}
  <li><NewCollection place onCreated={onOpen} {onImport} {onReadAlong} /></li>
</PileGrid>

<NearbyPiles {onOpen} onMore={onReadAlong} />

<style>
  li {
    position: relative;
    min-width: 0;
  }

  li:has(.more) :global(:is(.name, .count)) {
    margin-right: 2.25rem;
  }

  .more {
    position: absolute;
    right: 0;
    bottom: 0.25rem;
  }

  .line {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    --faces-on: var(--ground);
  }

  .line > span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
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
</style>
