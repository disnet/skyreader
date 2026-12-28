<script lang="ts">
  // The Desk at the top of Home (the new desktop design): the pieces the reader
  // has open, lying there as pages at the place each was left.
  import { tick, untrack } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import LaneTrack from '$lib/components/feed/LaneTrack.svelte';
  import DeskSheet from '$lib/components/feed/DeskSheet.svelte';
  import DeskFind from '$lib/components/feed/DeskFind.svelte';
  import { deskStore } from '$lib/stores/desk.svelte';
  import type { SavedItem } from '$lib/types';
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
    /** The reader is open over it. */
    reading: boolean;
    onOpen: (piece: DeskPiece) => void;
    onRemove: (piece: DeskPiece) => void;
    /** Put something in the empty place and read it; without it, there isn't one. */
    onPick?: (save: SavedItem) => void;
  }

  let { pieces, reading, onOpen, onRemove, onPick }: Props = $props();

  // Nothing on the Desk: what's half read stands after its empty place, under a name
  // of its own, so that a piece just closed doesn't look as if it were still there.
  let clear = $derived(!pieces.some((p) => p.onDesk));

  // The piece read last is in sight, to see its page land. A clear Desk starts
  // over once the reader closes, at its empty place.
  let strip = $state<HTMLUListElement>();
  let lastRead = $derived.by(() => {
    const key = deskStore.latest?.key;
    return pieces.some((p) => p.key === key) ? key : undefined;
  });
  $effect(() => {
    const at = untrack(() => pieces.findIndex((p) => p.key === lastRead));
    const track = strip?.closest('.lane-track');
    if (clear && !reading && track) track.scrollLeft = 0;
    const card = strip?.children[at];
    if (clear || !lastRead || !track || !card) return;
    const [seen, lies] = [track.getBoundingClientRect(), card.getBoundingClientRect()];
    if (lies.left < seen.left) track.scrollLeft += lies.left - seen.left;
    else if (lies.right > seen.right) track.scrollLeft += lies.right - seen.right;
  });

  let picking = $state(false);
  let input = $state<HTMLInputElement>();
  let empty = $state<HTMLButtonElement | null>(null);
  $effect(() => {
    if (picking) input?.focus({ preventScroll: true });
  });
  function stopPicking() {
    picking = false;
    void tick().then(() => empty?.focus({ preventScroll: true }));
  }
</script>

{#snippet emptyPlace()}
  {#if onPick}
    <li>
      {#if picking}
        <div class="place find" role="dialog" aria-label="Find something to read">
          <DeskFind
            bind:input
            onchoose={(save) => {
              picking = false;
              onPick(save);
            }}
            onclose={stopPicking}
          />
        </div>
      {:else}
        <button type="button" class="place" bind:this={empty} onclick={() => (picking = true)}>
          <Icon name="plus" size={22} />
          Pick something to read
        </button>
      {/if}
    </li>
  {/if}
{/snippet}

<section aria-label="Your Desk">
  <LaneTrack label="Your Desk" signature={pieces.map((p) => p.key).join('|')} resetOnChange={false}>
    {#if clear}
      <div class="group">
        <h2>Your Desk is clear</h2>
        <ul class="strip">{@render emptyPlace()}</ul>
      </div>
    {/if}
    <div class="group">
      {#if clear && pieces.length > 0}<h2 id="desk-half-read">Continue reading</h2>{/if}
      <ul
        class="strip"
        aria-labelledby={clear && pieces.length > 0 ? 'desk-half-read' : undefined}
        bind:this={strip}
      >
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
        {#if !clear}{@render emptyPlace()}{/if}
      </ul>
    </div>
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

  .group {
    flex: none;
  }

  /* As far apart as the pieces are. */
  .group + .group {
    margin-left: 0.5rem;
  }

  h2 {
    margin: 0.5rem 0 0.25rem;
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
  }

  .place {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    width: 100%;
    height: 24rem;
    padding: 0;
    overflow: hidden;
    border: 2px dashed var(--ground-rule);
    border-radius: 14px;
    background: none;
    color: var(--ground-dim);
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .place.find {
    display: flex;
    align-items: stretch;
    justify-content: flex-start;
    gap: 0;
    border: 0;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    color: var(--color-text);
    font-weight: inherit;
    cursor: auto;
  }

  button.place:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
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

    button.place:hover {
      border-color: var(--ground-dim);
    }
  }

  .off:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
