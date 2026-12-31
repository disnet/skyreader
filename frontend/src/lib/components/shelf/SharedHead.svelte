<script lang="ts">
  // Under a public collection's name: whose it is, who's shown reading it, and for
  // someone else's, putting it on the Shelf. That it's public is said once, by its
  // owner's **Anyone** button; the rest is in the page's menu and behind the faces.
  import Icon from '$lib/components/Icon.svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import RoomAddBox from '$lib/components/rooms/RoomAddBox.svelte';
  import type { useSharedCollection } from '$lib/hooks/useSharedCollection.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import type { RoomInfo, RoomItem } from '$lib/types';
  import { urlKey } from '$lib/utils/urlKey';
  import { nameOf, readingLabel } from '$lib/utils/sharedCollection';
  import { tick } from 'svelte';
  import Faces from './Faces.svelte';

  interface Props {
    common: ReturnType<typeof useSharedCollection>;
    room: RoomInfo;
    /** Its owner's page: the urls already on it, which the network may not have yet. */
    urls?: string[];
    /** One of the reader's own collections, or Everything: nothing to put on the Shelf. */
    own?: boolean;
    /** The box to add an article is showing. */
    adding: boolean;
    onAdded: (item: RoomItem) => void;
  }

  let { common, room, urls = [], own = false, adding = $bindable(), onAdded }: Props = $props();

  let mine = $derived(room.ownerDid === auth.user?.did);
  let along = $derived(readingAlongStore.of(room.uri));
  let total = $derived(Math.max(along?.total ?? 0, common.shown ? 1 : 0));
  // Alone on their own, there's nobody to tell them about.
  let readers = $derived(total > (mine && common.shown ? 1 : 0) ? total : 0);
  let whoOpen = $state(false);
  let keys = $derived(
    new Set([...room.items.map((i) => i.urlNormalized), ...urls.map((url) => urlKey(url) ?? url)])
  );
  let owner = $derived(mine ? 'you' : nameOf(common.people.get(room.ownerDid)));
  let canKeep = $derived(!own && common.shownKnown && shelfStore.ready && !common.onShelf);
  let canAdd = $derived(!own && room.canAdd && !adding);

  let box = $state<HTMLDivElement>();
  $effect(() => {
    if (adding) void tick().then(() => box?.querySelector('input')?.focus());
  });
</script>

{#if !own || readers > 0 || adding || !room.complete}
  <div class="shared-head">
    {#if (!own && owner) || readers > 0}
      <div class="who">
        {#if !own && owner}<span>By {owner}</span>{/if}
        {#if readers > 0}
          <button
            type="button"
            class="people"
            aria-haspopup="dialog"
            onclick={() => (whoOpen = true)}
            disabled={!along?.readers.length}
          >
            {#if along?.readers.length}<Faces people={along.readers} max={5} size="1.75rem" />{/if}
            {readingLabel(readers)}
          </button>
        {/if}
      </div>
    {/if}

    {#if !room.complete}
      <p>Some of it hasn’t come in yet. Come back in a minute for the rest.</p>
    {/if}

    {#if canKeep || canAdd}
      <div class="acts">
        {#if canKeep}
          <button
            type="button"
            class="btn btn-primary"
            onclick={() => void common.add()}
            disabled={common.busy || !shelfStore.canWrite}
          >
            {common.busy ? 'Adding…' : 'Add to my Shelf'}
          </button>
        {/if}
        {#if canAdd}
          <button type="button" class="btn btn-secondary" onclick={() => (adding = true)}>
            <Icon name="plus" size={16} />
            Add an article
          </button>
        {/if}
      </div>
    {/if}

    {#if room.canAdd && adding}
      <div class="add" bind:this={box}>
        <RoomAddBox collectionUri={room.uri} existingKeys={keys} {onAdded} />
      </div>
    {/if}
  </div>
{/if}

<Modal open={whoOpen} onclose={() => (whoOpen = false)} title="Reading" maxWidth="360px">
  <ul>
    {#each along?.readers ?? [] as person (person.did)}
      <li>
        <a href="https://bsky.app/profile/{person.did}" target="_blank" rel="noopener noreferrer">
          <Faces people={[person]} size="2rem" />
          <span>
            {nameOf(person)}{person.did === auth.user?.did ? ' (you)' : ''}
            <small>@{person.handle}</small>
          </span>
        </a>
      </li>
    {/each}
  </ul>
  {#if along && along.total > along.readers.length}
    <p class="rest">And {(along.total - along.readers.length).toLocaleString()} more.</p>
  {/if}
  {#if common.shownKnown}
    <div class="show">
      <span>
        {common.shown ? 'Anyone can see you here.' : 'Show you’re reading? Anyone can see it.'}
      </span>
      <button
        type="button"
        class="btn btn-secondary"
        onclick={() => void (common.shown ? common.hide() : common.show())}
        disabled={common.busy}
      >
        {common.shown ? 'Stop showing me' : 'Show me too'}
      </button>
    </div>
  {/if}
</Modal>

<style>
  .shared-head {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-top: 0.75rem;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
  }

  :global(html.new-design) .shared-head {
    color: var(--ground-dim);
    --faces-on: var(--ground);
  }

  .who,
  .acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.875rem;
  }

  .people {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0;
    border: none;
    background: none;
    color: var(--color-text);
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .people:disabled {
    cursor: default;
  }

  .people:hover:not(:disabled) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  p {
    margin: 0;
    max-width: 40rem;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
  }

  button:focus-visible,
  a:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 6px;
  }

  .add {
    max-width: 36rem;
  }

  .show {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-top: 0.75rem;
    font-size: var(--text-md);
    color: var(--color-text-secondary);
  }

  .show button {
    flex: none;
  }

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li a {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    padding: 0.375rem 0;
    color: var(--color-text);
    text-decoration: none;
  }

  li small {
    display: block;
    color: var(--color-text-secondary);
    overflow-wrap: anywhere;
  }

  .rest {
    margin-top: 0.5rem;
    color: var(--color-text-secondary);
  }
</style>
