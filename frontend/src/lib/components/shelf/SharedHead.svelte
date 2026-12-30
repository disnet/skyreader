<script lang="ts">
  // Under a shared collection's name: who's reading along, whose it is and who can
  // add, and the way to join. Its owner's page has it too.
  import Icon from '$lib/components/Icon.svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import RoomAddBox from '$lib/components/rooms/RoomAddBox.svelte';
  import type { useSharedCollection } from '$lib/hooks/useSharedCollection.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
  import { integrationLabel, type RoomInfo, type RoomItem } from '$lib/types';
  import { urlKey } from '$lib/utils/urlKey';
  import {
    copySharedLink,
    nameOf,
    ownerLabel,
    readingAlongLabel,
  } from '$lib/utils/sharedCollection';
  import Faces from './Faces.svelte';

  interface Props {
    common: ReturnType<typeof useSharedCollection>;
    room: RoomInfo;
    /** Its owner's page: the urls already on it, which the network may not have yet. */
    urls: string[];
    onAdded: (item: RoomItem) => void;
  }

  let { common, room, urls, onAdded }: Props = $props();

  let mine = $derived(room.ownerDid === auth.user?.did);
  let along = $derived(readingAlongStore.of(room.uri));
  let total = $derived(Math.max(along?.total ?? 0, common.joined ? 1 : 0));
  let whoOpen = $state(false);
  let keys = $derived(
    new Set([...room.items.map((i) => i.urlNormalized), ...urls.map((url) => urlKey(url) ?? url)])
  );
  let owner = $derived(nameOf(common.people.get(room.ownerDid)));
  let rule = $derived(
    room.open
      ? 'Anyone can add'
      : mine
        ? 'Only you add'
        : room.canAdd
          ? 'You can add'
          : owner
            ? `Only ${owner} adds`
            : null
  );
  let about = $derived(
    [
      ownerLabel(room, common.people, auth.user?.did),
      `Public on ${integrationLabel(room.provider)}`,
      // Not told, on a copy cached before it was sent.
      room.open === undefined ? null : rule,
    ].filter((part) => part !== null)
  );
</script>

<div class="shared-head">
  <div class="who">
    {#if total > 0}
      <button
        type="button"
        class="people"
        aria-haspopup="dialog"
        onclick={() => (whoOpen = true)}
        disabled={!along?.readers.length}
      >
        {#if along?.readers.length}<Faces people={along.readers} max={5} size="1.75rem" />{/if}
        {readingAlongLabel(total)}
      </button>
    {:else if along}
      <span>Nobody is reading along yet</span>
    {/if}
    <span class="about">{about.join(' · ')}</span>
  </div>

  {#if common.joinedKnown && !common.joined}
    <p>
      {mine
        ? 'This is already public, but you’re not shown on it. Reading along is public: anyone can see you’re on it.'
        : 'Reading along puts it on your Shelf. It is public: anyone can see you’re on it.'}
    </p>
  {/if}
  {#if !room.complete}
    <p>Some of it hasn’t come in yet. Come back in a minute for the rest.</p>
  {/if}

  <div class="acts">
    {#if common.joinedKnown && !common.joined}
      <button
        type="button"
        class="btn btn-primary"
        onclick={() => void common.setJoined(true)}
        disabled={common.busy}
      >
        <Icon name="users" size={16} />
        {common.busy ? 'Joining…' : 'Read along'}
      </button>
    {/if}
    <button type="button" class="btn btn-secondary" onclick={() => void copySharedLink(room.uri)}>
      <Icon name="link" size={16} />
      Copy link
    </button>
    {#if common.joined}
      <button
        type="button"
        class="quiet"
        onclick={() => void common.setJoined(false)}
        disabled={common.busy}
      >
        {common.busy ? 'Stopping…' : 'Stop reading along'}
      </button>
    {/if}
    {#if common.link}
      <a class="quiet" href={common.link.url} target="_blank" rel="noopener noreferrer">
        Open on {common.link.provider}
      </a>
    {/if}
  </div>

  {#if room.canAdd}
    <div class="add"><RoomAddBox collectionUri={room.uri} existingKeys={keys} {onAdded} /></div>
  {/if}
</div>

<Modal open={whoOpen} onclose={() => (whoOpen = false)} title="Reading along" maxWidth="360px">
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

  .quiet {
    padding: 0.375rem 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: none;
    cursor: pointer;
  }

  .quiet:hover {
    color: var(--color-text);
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
