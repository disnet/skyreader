<script lang="ts" module>
  // One page is made at a time, each in a pause of its own, so Home stays quick
  // under the reader while they come in.
  let line: Promise<unknown> = Promise.resolve();
  const pause = () =>
    new Promise<void>((done) =>
      'requestIdleCallback' in window
        ? requestIdleCallback(() => done(), { timeout: 1000 })
        : setTimeout(done, 50)
    );
  function inLine<T>(work: () => Promise<T>): Promise<T> {
    const turn = line.then(pause).then(work);
    line = turn.catch(() => {});
    return turn;
  }

  // Kept for the session, so coming back to Home finds the pages lying there.
  const made = new Map<string, SheetPage>();
  const MADE_LIMIT = 24;
</script>

<script lang="ts">
  // One piece lying open on the Desk at the top of Home: its page, at the place
  // it was left, drawn as the reader draws it and at half the size. Until its
  // text is there (or when it can't be had) the page is its title, over
  // its picture if it has one. Down its edge are the highlights in the whole piece.
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { onMount, untrack } from 'svelte';
  import { deskPageText, type SheetPage } from '$lib/services/deskPageText';
  import type { Highlight } from '$lib/types';
  import { installMarginaliaInk } from '$lib/utils/marginaliaInk';

  interface Props {
    pieceKey: string;
    title: string;
    source: string;
    image: string | null;
    /** Which paragraph it was left at; null draws its cover. */
    place: number | null;
    progress: number | null;
    highlights: Highlight[];
    /** The piece itself, once there's time to draw its page. */
    item: FeedDisplayItem | null;
    onOpen: () => void;
  }

  let { pieceKey, title, source, image, place, progress, highlights, item, onOpen }: Props =
    $props();

  onMount(installMarginaliaInk);

  let madeKey = $derived(
    JSON.stringify([pieceKey, place, ...highlights.flatMap((h) => [h.id, h.selector.exact])])
  );
  // svelte-ignore state_referenced_locally -- the first frame's; the effect keeps up
  let page = $state.raw<SheetPage | null>(made.get(madeKey) ?? null);
  let missing = $state(false);
  let imageFailed = $state(false);

  let itemKey = $derived(item?.key);
  $effect(() => {
    const key = madeKey;
    const kept = made.get(key);
    if (kept) {
      page = kept;
      return;
    }
    const at = place;
    const marked = untrack(() => highlights);
    if (!itemKey) return;
    if (at === null) {
      page = null;
      missing = true;
      return;
    }
    let gone = false;
    void inLine(async () => {
      const text = gone || !item ? null : await deskPageText(item, at, marked);
      if (gone) return;
      page = text;
      missing = text === null;
      if (text === null) return;
      made.set(key, text);
      if (made.size > MADE_LIMIT) made.delete(made.keys().next().value!);
    }).catch(() => (missing = true));
    return () => (gone = true);
  });
</script>

<button
  type="button"
  class="sheet"
  data-lies={pieceKey}
  data-step={pieceKey}
  aria-label={`Read “${title}”`}
  onclick={onOpen}
>
  {#if page === null && missing && image && !imageFailed}
    <img class="picture" src={image} alt="" onerror={() => (imageFailed = true)} />
  {/if}
  <span class="paper" class:cover={page === null} inert>
    {#if page === null || place === 0}
      <span class="title">{title}</span>
      <span class="source">{source}</span>
    {/if}
    {#if page !== null}
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized in deskPageText -->
      <span class="text marginalia-ink">{@html page.html}</span>
    {/if}
  </span>
  {#if page?.marks.length}
    <span class="marks" aria-hidden="true">
      {#each page.marks as at, i (i)}<i style:top={`${at * 100}%`}></i>{/each}
    </span>
  {/if}
  {#if progress !== null}
    <span class="rail"><i style:transform={`scaleX(${progress})`}></i></span>
  {/if}
</button>

<style>
  .sheet {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: var(--page-height, 24rem);
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
    color: var(--color-text);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: translate 0.25s cubic-bezier(0.22, 1, 0.36, 1);
  }

  @media (hover: hover) {
    .sheet:hover {
      translate: 0 -4px;
    }
  }

  .sheet:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
  }

  .picture {
    flex: none;
    width: 100%;
    height: 50%;
    object-fit: cover;
  }

  /* The page at twice the sheet's width, halved: the reader's own type and measure. */
  .paper {
    display: block;
    flex: none;
    width: 200%;
    padding: 3rem 3rem 0;
    transform: scale(0.5);
    transform-origin: 0 0;
    pointer-events: none;
  }

  .title {
    display: block;
    margin-bottom: 0.75rem;
    font-size: var(--text-4xl);
    font-weight: var(--weight-bold);
    line-height: var(--leading-tight);
    overflow-wrap: break-word;
  }

  .source {
    display: block;
    margin-bottom: 2rem;
    color: var(--color-text-secondary);
  }

  /* As SavedReader's .reader-body. */
  .text {
    display: block;
    font-family: var(--article-font, Georgia, 'Times New Roman', serif);
    font-size: var(--article-font-size, 1.0625rem);
    line-height: 1.8;
    overflow-wrap: break-word;
    animation: come-in 0.3s ease-out;
  }

  @keyframes come-in {
    from {
      opacity: 0;
    }
  }

  .text :global(:is(img, svg)) {
    max-width: 100%;
    height: auto;
    margin: 1rem 0;
    border-radius: 4px;
  }

  .text :global(a) {
    color: var(--color-primary);
  }

  .text :global(:is(p, ul, ol, blockquote)) {
    margin: 1rem 0;
  }

  .text :global(:is(ul, ol)) {
    padding-left: 2rem;
  }

  .text :global(:is(h1, h2, h3, h4)) {
    margin: 1.5rem 0 0.75rem;
    line-height: var(--leading-tight);
  }

  .text > :global(:first-child) {
    margin-top: 0;
  }

  .text :global(blockquote) {
    padding-left: 1rem;
    border-left: 3px solid var(--color-border);
    color: var(--color-text-secondary);
  }

  .text :global(pre) {
    overflow: hidden;
    padding: 1rem;
    border-radius: 6px;
    background: var(--color-bg-secondary);
    font-size: var(--text-md);
  }

  /* Clear of the corners, and of how far through it is. */
  .marks {
    position: absolute;
    top: 10px;
    right: 0;
    bottom: 20px;
  }

  .marks i {
    position: absolute;
    right: 0;
    width: 8px;
    height: 5px;
    border-radius: 3px 0 0 3px;
    background: var(--ink-note);
  }

  .rail {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 4px;
    background: var(--color-bg-secondary);
  }

  .rail i {
    display: block;
    height: 100%;
    background: var(--color-primary);
    transform-origin: left;
  }

  @media (prefers-reduced-motion: reduce) {
    .sheet {
      transition: none;
    }

    .sheet:hover {
      translate: none;
    }

    .text {
      animation: none;
    }
  }
</style>
