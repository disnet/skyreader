<script lang="ts">
  // The Desk at the top of Home (the new desktop design): the pieces the reader
  // has open, lying there as pages at the place each was left.
  import Icon from '$lib/components/Icon.svelte';
  import DeskSheet from '$lib/components/feed/DeskSheet.svelte';
  import DeskFind from '$lib/components/feed/DeskFind.svelte';
  import DeskSpine from '$lib/components/feed/DeskSpine.svelte';
  import DeskTile from '$lib/components/feed/DeskTile.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { deskStore } from '$lib/stores/desk.svelte';
  import type { SavedItem } from '$lib/types';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { tick } from 'svelte';
  import type { DeskEntry } from '$lib/utils/desk';
  import type { DeskHighlight } from '$lib/utils/deskPage';
  import { PIECE, SPINE, homeDeskLayout } from '$lib/utils/homeDesk';

  export interface DeskPiece extends DeskEntry {
    image: string | null;
    /** "6 min left", or how far through it is. */
    meta: string | null;
    /** Null when it was left on a page of an original PDF, which isn't drawn. */
    place: number | null;
    progress: number | null;
    highlights: DeskHighlight[];
    item: FeedDisplayItem | null;
  }

  interface Props {
    pieces: DeskPiece[];
    onOpen: (key: string) => void;
    /** Put something in the empty place and read it; without it, there isn't one. */
    onPick?: (save: SavedItem) => void;
  }

  let { pieces, onOpen, onPick }: Props = $props();

  let width = $state(0);
  // A phone's Desk is swiped across, every piece open.
  let swiped = $derived(mobileStore.isMobile);
  let layout = $derived(
    swiped
      ? { open: pieces.length, spine: SPINE, scroll: null }
      : homeDeskLayout(width, pieces.length, !!onPick)
  );
  let scroll = $derived(layout.scroll);
  let closed = $derived(pieces.slice(layout.open));

  let strip = $state<HTMLElement>();
  let finding = $state(false);
  let findWith = $state('');
  $effect(() => {
    if (!finding) findWith = '';
  });

  /** Open Find with this in its field. */
  export function find(text: string) {
    if (finding) return;
    findWith = text;
    finding = true;
    strip?.querySelector('.end')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** The button goes with its spine: the next piece has the focus, open by now or not. */
  function takeOff(n: number) {
    const next = closed[n + 1] ?? closed[n - 1];
    deskStore.remove(closed[n].key);
    void tick().then(() => {
      const there = next && strip?.querySelector(`[data-lies="${CSS.escape(next.key)}"]`);
      const button = there ? there.closest('li')?.querySelector<HTMLElement>('.off') : null;
      (button ?? strip?.querySelector<HTMLElement>('.end button'))?.focus();
    });
  }

  function clear() {
    deskStore.clear(closed.map((p) => p.key));
    void tick().then(() => strip?.querySelector<HTMLElement>('.end button')?.focus());
  }
</script>

<section aria-label="Your Desk">
  <!-- Pages lying there say it by themselves. -->
  {#if !swiped}
    <h2 class:sr-only={pieces.length > 0}>The Desk</h2>
  {/if}
  <ul class="strip" class:swiped bind:clientWidth={width} bind:this={strip}>
    {#each pieces.slice(0, layout.open) as piece (piece.key)}
      <li class:loose={piece.loose}>
        <DeskSheet
          pieceKey={piece.key}
          title={piece.title}
          source={piece.source}
          image={piece.image}
          place={piece.place}
          progress={piece.progress}
          highlights={piece.highlights}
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
              {[piece.source, piece.meta].filter(Boolean).join(' · ')}
            </span>
          </div>
          {#if piece.loose}
            <button
              type="button"
              class="quiet"
              aria-label={`Pin “${piece.title}” to the Desk`}
              title="Pin it to your Desk, or the next piece you open takes its place"
              onclick={(e) => {
                // The button goes, and the focus with it.
                e.currentTarget.closest('li')?.querySelector<HTMLElement>('.off')?.focus();
                deskStore.keep(piece);
              }}
            >
              <Icon name="pin" size={14} />
              Pin
            </button>
          {/if}
        </div>
      </li>
    {/each}
    {#if closed.length > 0}
      <li class="closed">
        <ul
          class="shelf"
          class:scrolls={scroll !== null}
          aria-label="Closed on your Desk"
          style:width={scroll === null ? undefined : `${scroll}px`}
        >
          {#each closed as piece, n (piece.key)}
            <li data-lies={piece.key}>
              <DeskSpine
                {piece}
                width={layout.spine}
                onopen={() => onOpen(piece.key)}
                onremove={() => takeOff(n)}
              />
            </li>
          {/each}
        </ul>
        {#if scroll !== null}
          <!-- Beside the captions, so nothing moves as it comes and goes. -->
          <button
            type="button"
            class="quiet clear"
            title="Take the closed ones off your Desk"
            onclick={clear}
          >
            Clear the closed ones
          </button>
        {/if}
      </li>
    {/if}
    {#if onPick}
      <li class="end" class:only={pieces.length === 0} class:finding>
        <DeskTile
          label="Find something to read"
          dialog="Find something to read"
          shift={pieces.length > 0 && !swiped ? SPINE - PIECE : 0}
          dashed
          bind:open={finding}
        >
          <Icon name="plus" size={22} />
          {#if pieces.length === 0 || swiped}<span>Find something to read</span>{/if}
          {#snippet panel(close)}
            <DeskFind
              initial={findWith}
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

  /* One page in the middle, and the edge of the next beside it. As big as the iPhone app's. */
  .swiped {
    --page: min(62vw, 320px);
    --page-height: 20.5rem;
    gap: 14px;
    /* Out to the screen's edges, past Home's own padding. */
    margin-inline: -0.75rem;
    padding: 0.75rem calc((100vw - var(--page)) / 2) 1rem;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
  }

  /* On a tablet the first starts where the page does. */
  @media (min-width: 40rem) {
    .swiped {
      padding-inline: 3rem;
    }
  }

  .swiped > li {
    width: var(--page);
    scroll-snap-align: center;
  }

  .strip.swiped > .end {
    width: var(--page);
    height: var(--page-height);
  }

  /* The search needs more room than a page. By itself, the place is as tall before it opens:
     what's below would move under the tap that closes it. */
  .strip.swiped > .end.only {
    height: 24rem;
  }

  .strip.swiped > .end.finding {
    width: min(100vw - 1.5rem, 320px);
    height: 24rem;
  }

  /* A wheel only goes down: a mouse needs the bar. */
  @media (pointer: fine) {
    .swiped {
      scrollbar-width: thin;
    }
  }

  .swiped > .end :global(.panel) {
    width: 100%;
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
    line-height: 2rem;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .closed {
    width: auto;
  }

  .shelf {
    display: flex;
    /* As homeDeskLayout counts. */
    gap: 6px;
    height: 24rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .shelf li {
    width: auto;
  }

  .shelf.scrolls {
    position: relative;
    box-sizing: content-box;
    /* Room for one to rise, and for what's under them, which would be cut off. */
    margin-block: -8px -20px;
    padding-block: 8px 20px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: thin;
  }

  .end {
    width: 46px;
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

  .quiet {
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

  /* Below the spines' scrollbar, and on under the empty place when there are few. */
  .clear {
    position: absolute;
    top: 25.5rem;
    left: -0.375rem;
    white-space: nowrap;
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

    .quiet:hover {
      background: var(--ground-rule);
      color: var(--color-text);
    }
  }

  :is(.off, .quiet):focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }
</style>
