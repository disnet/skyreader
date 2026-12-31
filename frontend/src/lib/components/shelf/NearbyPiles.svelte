<script lang="ts">
  // Shared collections this reader isn't on yet: what people they follow are
  // reading (found by walking who they follow, stores/followingRooms.svelte.ts),
  // and a few chosen ones for when that's nobody. Under the Shelf's own piles, or
  // all of them on a page of their own (`all`).
  import { profileService } from '$lib/services/profiles';
  import {
    collectionOwnerDid,
    fetchCollectionMeta,
    FEATURED_ROOM_URIS,
    type CollectionMeta,
  } from '$lib/services/rooms';
  import {
    readFeaturedCache,
    readRoomSnapshots,
    roomCacheDid,
    writeFeaturedCache,
  } from '$lib/services/roomCache';
  import type { FollowLite } from '$lib/services/socialGraph';
  import { untrack } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { followingRoomsStore } from '$lib/stores/followingRooms.svelte';
  import { roomsStore } from '$lib/stores/rooms.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { BlueskyProfile, SavedItem } from '$lib/types';
  import { nameOf } from '$lib/utils/sharedCollection';
  import { READ_ALONG_PATH, sharedPath } from '$lib/utils/viewNav';
  import Faces from './Faces.svelte';
  import Pile from './Pile.svelte';
  import PileGrid from './PileGrid.svelte';
  import { sharedPieces } from './pile';

  interface Props {
    all?: boolean;
    onOpen: (uri: string) => void;
    /** To the page with the rest. */
    onMore?: () => void;
  }

  let { all = false, onOpen, onMore }: Props = $props();

  // Under the reader's own, a row or so.
  const FEW = 4;

  let about = $state<Record<string, CollectionMeta>>({});
  let covers = $state.raw<Record<string, SavedItem[]>>({});
  let owners = $state.raw(new Map<string, BlueskyProfile>());

  $effect(() => {
    if (!auth.isAuthenticated) return;
    // Once: a scan that fails would start again as soon as it's over.
    untrack(() => void followingRoomsStore.load());
    void readFeaturedCache().then((cached) => {
      for (const { subject, name, description } of cached ?? []) {
        about[subject] ??= { name, description };
      }
    });
  });

  // Not one they're on already, or their own.
  let taken = $derived(
    new Set([
      ...roomsStore.rooms.map((r) => r.subject),
      ...shelfStore.collections.flatMap((c) => (c.link ? [c.link.uri] : [])),
    ])
  );
  let followed = $derived(
    followingRoomsStore.rooms.filter(
      (r) => !taken.has(r.subject) && about[r.subject]?.name !== null
    )
  );
  let followedShown = $derived(all ? followed : followed.slice(0, FEW));
  let featured = $derived(
    !all && (followed.length > 0 || followingRoomsStore.scanning)
      ? []
      : FEATURED_ROOM_URIS.filter(
          (uri) =>
            !taken.has(uri) &&
            about[uri]?.name !== null &&
            !followingRoomsStore.rooms.some((r) => r.subject === uri)
        )
  );

  // What each is called comes from its own record, asked for once it's shown. A
  // record that can't be read has no name, and the collection isn't listed.
  const asked = new Set<string>();
  $effect(() => {
    const uris = [...followedShown.map((r) => r.subject), ...featured].filter(
      (uri) => !asked.has(uri)
    );
    if (uris.length === 0) return;
    uris.forEach((uri) => asked.add(uri));
    for (const uri of uris) {
      void fetchCollectionMeta(uri).then((meta) => {
        // A blip isn't a reason to take one away that was here from the cache.
        if (meta.name || !about[uri]) about[uri] = meta;
        if (FEATURED_ROOM_URIS.includes(uri)) cacheFeatured();
      });
    }
    // Covers only from what has been opened here: a picture is no reason to read
    // a whole collection.
    void readRoomSnapshots(uris, roomCacheDid(auth.user?.did)).then((found) => {
      const next = { ...covers };
      for (const [uri, { room }] of found) next[uri] = sharedPieces(room.items);
      covers = next;
    });
    void profileService
      .getProfiles([...new Set(uris.flatMap((uri) => collectionOwnerDid(uri) ?? []))])
      .then((found) => (owners = new Map([...owners, ...found])));
  });

  function cacheFeatured() {
    const known = FEATURED_ROOM_URIS.filter((uri) => about[uri]?.name);
    void writeFeaturedCache(
      known.map((subject) => ({ subject, ...$state.snapshot(about[subject]), link: null }))
    );
  }

  /** Who they follow is on it: two names at most, then a number. */
  function readersLabel(readers: FollowLite[]): string {
    const names = readers.map((r) => nameOf({ ...r, handle: r.handle ?? '' }) ?? 'Someone');
    if (names.length === 1) return names[0];
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names[0]} and ${names.length - 1} others`;
  }
</script>

{#snippet pile(uri: string, readers: FollowLite[])}
  {@const { name, description } = about[uri]}
  {@const owner = nameOf(owners.get(collectionOwnerDid(uri) ?? ''))}
  <li>
    <Pile
      href={sharedPath(uri)}
      name={name ?? 'Untitled'}
      items={covers[uri] ?? []}
      about={description ?? name}
      onOpen={() => onOpen(uri)}
    >
      {#snippet line()}
        <span class="line">
          {#if readers.length > 0}
            <Faces people={readers.map((r) => ({ ...r, handle: r.handle ?? '' }))} />
            <span>{readersLabel(readers)}</span>
          {:else if owner}
            <span>By {owner}</span>
          {/if}
        </span>
      {/snippet}
    </Pile>
  </li>
{/snippet}

{#if followedShown.some((r) => about[r.subject]?.name)}
  <section>
    <div class="head">
      <h2>People you follow are reading</h2>
      {#if !all}
        <a
          href={READ_ALONG_PATH}
          onclick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !onMore) return;
            e.preventDefault();
            onMore();
          }}>More public collections</a
        >
      {/if}
    </div>
    {#if !all}<p>Open one to look around. Nobody sees that you did.</p>{/if}
    <PileGrid aria-label="People you follow are reading">
      {#each followedShown as r (r.subject)}
        {#if about[r.subject]?.name}{@render pile(r.subject, r.readers)}{/if}
      {/each}
    </PileGrid>
  </section>
{:else if all && followingRoomsStore.scanning}
  <p class="quiet">Looking through the people you follow…</p>
{/if}

{#if featured.some((uri) => about[uri]?.name)}
  <section>
    <div class="head">
      <h2>To start with</h2>
    </div>
    <p>Collections anyone can read.</p>
    <PileGrid aria-label="To start with">
      {#each featured as uri (uri)}
        {#if about[uri]?.name}{@render pile(uri, [])}{/if}
      {/each}
    </PileGrid>
  </section>
{/if}

<style>
  section {
    margin-top: 3rem;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1rem;
    margin-bottom: 1rem;
  }

  .head:has(+ p) {
    margin-bottom: 0;
  }

  h2 {
    margin: 0;
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
  }

  a {
    color: var(--ground-dim);
    font-size: var(--text-sm);
  }

  p {
    margin: 0.25rem 0 1rem;
    font-size: var(--text-md);
    color: var(--ground-dim);
  }

  .quiet {
    margin-top: 2rem;
  }

  .line {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 1.25rem;
    --faces-on: var(--ground);
  }

  .line > span:last-child {
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
