<script lang="ts">
  // The Desk at the top of Home (the new desktop design): the pieces the reader
  // has open, lying there as pages at the place each was left.
  import Icon from '$lib/components/Icon.svelte';
  import LaneTrack from '$lib/components/feed/LaneTrack.svelte';
  import DeskSheet from '$lib/components/feed/DeskSheet.svelte';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';

  export interface DeskPiece {
    key: string;
    title: string;
    source: string;
    image: string | null;
    /** "6 min left", or how far through it is. */
    meta: string | null;
    /** Null when it was left on a page of an original PDF, which isn't drawn. */
    place: number | null;
    progress: number | null;
    item: FeedDisplayItem | null;
    /** On the Desk itself, so it can be taken off. */
    onDesk: boolean;
  }

  interface Props {
    pieces: DeskPiece[];
    onOpen: (piece: DeskPiece) => void;
    onRemove: (piece: DeskPiece) => void;
  }

  let { pieces, onOpen, onRemove }: Props = $props();
</script>

<section aria-label="Your Desk">
  <LaneTrack label="Your Desk" signature={pieces.map((p) => p.key).join('|')} resetOnChange={false}>
    <ul class="strip">
      {#each pieces as piece (piece.key)}
        <li>
          <DeskSheet
            pieceKey={piece.key}
            title={piece.title}
            source={piece.source}
            image={piece.image}
            place={piece.place}
            progress={piece.progress}
            item={piece.item}
            onOpen={() => onOpen(piece)}
          />
          {#if piece.onDesk}
            <button
              type="button"
              class="off"
              aria-label={`Take “${piece.title}” off the Desk`}
              title="Take off the Desk"
              onclick={() => onRemove(piece)}
            >
              <Icon name="x" size={14} />
            </button>
          {/if}
          <span class="title">{piece.title}</span>
          <span class="meta">
            {[piece.source, piece.meta].filter(Boolean).join(' · ')}
          </span>
        </li>
      {/each}
    </ul>
  </LaneTrack>
</section>

<style>
  .strip {
    display: flex;
    gap: 1.5rem;
    margin: 0;
    padding: 0.5rem 0 1.5rem;
    list-style: none;
  }

  li {
    position: relative;
    flex: none;
    width: 20rem;
    scroll-snap-align: start;
  }

  .title,
  .meta {
    display: block;
    padding: 0 0.25rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .title {
    margin-top: 0.75rem;
    font-weight: var(--weight-semibold);
  }

  .meta {
    margin-top: 0.125rem;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
  }

  .off {
    position: absolute;
    top: 0.625rem;
    right: 0.625rem;
    display: grid;
    place-items: center;
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  /* Out of the way of the page until it's wanted; always there for touch. */
  @media (hover: hover) {
    .off {
      opacity: 0;
      transition: opacity 0.15s ease;
    }

    li:hover .off,
    .off:focus-visible {
      opacity: 1;
    }

    .off:hover {
      color: var(--color-text);
    }
  }

  .off:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
