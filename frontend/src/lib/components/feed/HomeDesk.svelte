<script lang="ts">
  // The Desk at the top of Home (the new desktop design): the pieces the reader
  // has open, lying there as pages at the place each was left.
  import Icon from '$lib/components/Icon.svelte';
  import DeskSheet from '$lib/components/feed/DeskSheet.svelte';
  import DeskFind from '$lib/components/feed/DeskFind.svelte';
  import DeskRest from '$lib/components/feed/DeskRest.svelte';
  import DeskTile from '$lib/components/feed/DeskTile.svelte';
  import { deskStore } from '$lib/stores/desk.svelte';
  import type { SavedItem } from '$lib/types';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import type { DeskEntry } from '$lib/utils/desk';

  export interface DeskPiece extends DeskEntry {
    image: string | null;
    /** "6 min left", or how far through it is. */
    meta: string | null;
    /** Null when it was left on a page of an original PDF, which isn't drawn. */
    place: number | null;
    progress: number | null;
    item: FeedDisplayItem | null;
  }

  interface Props {
    pieces: DeskPiece[];
    onOpen: (key: string) => void;
    /** Put something in the empty place and read it; without it, there isn't one. */
    onPick?: (save: SavedItem) => void;
  }

  let { pieces, onOpen, onPick }: Props = $props();

  // A piece, the ends (the rest in one, and the empty place), and between them. Pixels.
  const PIECE = 320;
  const END = 112;
  const GAP = 24;

  let width = $state(0);
  let strip = $state<HTMLUListElement>();
  // As many as fit before the ends. The rest are in the last one, but for the piece
  // read last: that's in sight wherever it lies, to see its page land.
  let shown = $derived.by(() => {
    const room = width + GAP - (onPick ? END + GAP : 0);
    if (pieces.length * (PIECE + GAP) <= room) return pieces;
    const fit = Math.max(1, Math.floor((room - END - GAP) / (PIECE + GAP)));
    if (fit >= pieces.length) return pieces;
    const last = pieces.findIndex((p) => p.key === deskStore.latest?.key);
    return last < fit ? pieces.slice(0, fit) : [...pieces.slice(0, fit - 1), pieces[last]];
  });
  let rest = $derived(pieces.filter((p) => !shown.includes(p)));
</script>

<section aria-label="Your Desk">
  <h2>The Desk</h2>
  <ul class="strip" bind:clientWidth={width} bind:this={strip}>
    {#each shown as piece (piece.key)}
      <li class:loose={piece.loose}>
        <DeskSheet
          pieceKey={piece.key}
          title={piece.title}
          source={piece.source}
          image={piece.image}
          place={piece.place}
          progress={piece.progress}
          item={piece.item}
          onOpen={() => onOpen(piece.key)}
        />
        <button
          type="button"
          class="off"
          aria-label={`Take “${piece.title}” off the Desk`}
          title="Take off the Desk"
          onclick={() => deskStore.remove(piece.key)}
        >
          <Icon name="x" size={14} />
        </button>
        <div class="caption">
          <div>
            <span class="title">{piece.title}</span>
            <span class="meta">
              {[piece.loose && 'Loose', piece.source, piece.meta].filter(Boolean).join(' · ')}
            </span>
          </div>
          {#if piece.loose}
            <button
              type="button"
              class="keep"
              aria-label={`Keep “${piece.title}” on the Desk`}
              title="Keep it on your Desk, or the next piece you open takes its place"
              onclick={(e) => {
                // The button goes, and the focus with it.
                e.currentTarget.closest('li')?.querySelector<HTMLElement>('.off')?.focus();
                deskStore.keep(piece);
              }}
            >
              <Icon name="pin" size={14} />
              Keep
            </button>
          {/if}
        </div>
      </li>
    {/each}
    {#if rest.length > 0}
      <li class="end">
        <DeskTile
          label={`${rest.length} more on your Desk`}
          dialog="More on your Desk"
          shift={END - PIECE}
        >
          <span>{rest.length} more</span>
          {#snippet panel(close)}
            <DeskRest
              pieces={rest}
              ongone={() => strip?.querySelector<HTMLElement>('.end button')?.focus()}
              onopen={(key) => {
                close(false);
                onOpen(key);
              }}
            />
          {/snippet}
        </DeskTile>
      </li>
    {/if}
    {#if onPick}
      <li class="end" class:only={pieces.length === 0}>
        <DeskTile
          label="Pick something to read"
          dialog="Find something to read"
          shift={pieces.length > 0 ? END - PIECE : 0}
          dashed
        >
          <Icon name="plus" size={22} />
          <span>Pick something to read</span>
          {#snippet panel(close)}
            <DeskFind
              onchoose={(save) => {
                close(false);
                onPick(save);
              }}
              onclose={close}
            />
          {/snippet}
        </DeskTile>
      </li>
    {/if}
  </ul>
</section>

<style>
  .strip {
    display: flex;
    gap: 24px;
    margin: 0;
    padding: 0.5rem 0 1.5rem;
    list-style: none;
  }

  li {
    position: relative;
    flex: none;
    width: 320px;
  }

  h2 {
    margin: 0.5rem 0.25rem 0.25rem;
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
  }

  .end {
    width: 112px;
    height: 24rem;
  }

  .end.only {
    width: 320px;
  }

  .title,
  .meta {
    display: block;
    padding: 0 0.25rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Not set straight: the next piece opened takes its place. */
  .loose :global(.sheet) {
    rotate: -2deg;
    transition:
      translate 0.25s cubic-bezier(0.22, 1, 0.36, 1),
      rotate 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .caption {
    display: flex;
    align-items: flex-start;
    gap: 0.25rem;
    margin-top: 0.75rem;
  }

  .caption > div {
    flex: 1;
    min-width: 0;
  }

  .keep {
    flex: none;
    display: flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 2rem;
    padding: 0 0.625rem;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .title {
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

    .keep:hover {
      background: var(--ground-rule);
      color: var(--color-text);
    }
  }

  :is(.off, .keep):focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
