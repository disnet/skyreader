<script lang="ts">
  // Finding a shared collection to read along with: from a link, among one's own on
  // Semble and Margin, or where people they follow are (`?collection=read-along`).
  import RoomOpenBox from '$lib/components/rooms/RoomOpenBox.svelte';
  import { docsUrl } from '$lib/constants/docs';
  import { roomsStore } from '$lib/stores/rooms.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import NearbyPiles from './NearbyPiles.svelte';

  interface Props {
    onOpen: (uri: string) => void;
  }

  let { onOpen }: Props = $props();

  let here = $derived(
    new Set([
      ...roomsStore.rooms.map((r) => r.subject),
      ...shelfStore.collections.flatMap((c) => (c.link ? [c.link.uri] : [])),
    ])
  );
</script>

<div class="read-along">
  <h1 tabindex="-1">Read along</h1>
  <p>
    A collection someone shares is one you can read together. Open it from its link, or one of yours
    on Semble or Margin. Nobody sees you until you choose Read along.
    <a href={docsUrl('sharedCollections')} target="_blank" rel="noopener noreferrer">Learn more</a>
  </p>
  <div class="open"><RoomOpenBox joinedSubjects={here} {onOpen} /></div>
  <NearbyPiles all {onOpen} />
</div>

<style>
  h1 {
    margin: 0;
    font-size: var(--text-2xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
  }

  h1:focus {
    outline: none;
  }

  p {
    max-width: 40rem;
    margin: 0.5rem 0 1rem;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  :global(html.new-design) p {
    color: var(--ground-dim);
  }

  p a {
    color: inherit;
  }

  .open {
    max-width: 40rem;
  }
</style>
