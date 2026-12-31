<script lang="ts" module>
  import type { HighlightEntry } from '$lib/utils/highlightReview';
  import type { HighlightSource } from '$lib/utils/highlightSource';

  export interface Passage {
    quote: string;
    /** The piece it's in, and when it was highlighted. */
    from: string;
    note?: string;
    /** Absent on a cold start's first paint, when there's nothing to act on yet. */
    live?: { entry: HighlightEntry; source: HighlightSource };
  }
</script>

<script lang="ts">
  // Old things, near the top of Home in the new desktop design: passages the
  // reader highlighted, and beside them a save they asked to come back to, once
  // its day has come (stores/resurface). Cards of a width to read, as many as fit.
  import Icon from '$lib/components/Icon.svelte';
  import HighlightPopover from '$lib/components/feed/HighlightPopover.svelte';
  import type { LaneCardVM } from '$lib/components/feed/homeLane';
  import { useOwnWords } from '$lib/hooks/useOwnWords.svelte';
  import { HOME_PASSAGES, highlightReviewStore } from '$lib/stores/highlightReview.svelte';

  interface Props {
    /** As many as are showing get a card each. */
    passages: Passage[];
    /** Saves whose day has come, the longest-waiting first. */
    due: LaneCardVM[];
    /** What's back again stands before the passages. */
    dueFirst?: boolean;
    /** When the reader asked for a save back: "October". */
    askedWhen: (key: string) => string | null;
    onOpenSource?: (source: HighlightSource) => void;
    /** The key of the piece `onOpenSource` is fetching. */
    openingSource?: string | null;
    onSaveNote?: (entry: HighlightEntry, source: HighlightSource, note: string) => void;
    onOpen: (vm: LaneCardVM) => void;
    onHover?: (vm: LaneCardVM) => void;
    onNotYet?: (vm: LaneCardVM) => void;
  }

  let {
    passages,
    due,
    dueFirst = false,
    askedWhen,
    onOpenSource,
    openingSource = null,
    onSaveNote,
    onOpen,
    onHover,
    onNotYet,
  }: Props = $props();

  // The passage the note is for, whatever stands there by the time it's saved.
  let writing = $state<{ on: NonNullable<Passage['live']>; anchor: DOMRect } | null>(null);

  // Which of several due saves is up; past the last, the first again.
  let turn = $state(0);
  let back = $derived(due.length > 0 ? due[turn % due.length] : null);
  let brokenPicture = $state<string | null>(null);
  let picture = $derived(back?.image && back.image !== brokenPicture ? back.image : null);
  const own = useOwnWords(() =>
    back && !picture && !back.opening && back.displayItem?.type === 'saved'
      ? { rkey: back.displayItem.item.rkey, title: back.title }
      : null
  );

  // Narrower than this a passage reads as a ribbon.
  const CARD_MIN = 304;
  const GAP = 24;
  let width = $state(0);
  let fits = $derived(Math.max(1, Math.floor((width + GAP) / (CARD_MIN + GAP))));
  let showing = $derived(
    passages.slice(0, Math.max(1, Math.min(fits, HOME_PASSAGES) - (back ? 1 : 0)))
  );
  let columns = $derived(Math.min(fits, showing.length + (back ? 1 : 0)));
</script>

{#snippet highlighted()}
  {#if showing.length > 0}
    <section aria-label="From your highlights" style:--span={Math.min(columns, showing.length)}>
      <header>
        <h2>From your highlights</h2>
        {#if highlightReviewStore.dueCount > 0}
          <a href="/highlights/review">Look back</a>
        {:else}
          <a href="/highlights" aria-label="See all highlights">See all</a>
        {/if}
      </header>
      <div class="passages">
        <!-- By place, not by passage, so Another keeps the focus it was pressed with. -->
        {#each showing as { quote, from, note, live }}
          {@const opens = !live || !!live.source.displayItem || !!live.source.url}
          <div class="paper" role="group" aria-label={from}>
            <div class="words">
              <!-- One from a page that's gone from here, with no address, opens nothing. -->
              <svelte:element
                this={opens ? 'button' : 'div'}
                class="passage"
                data-step={opens ? '' : undefined}
                role={null}
                onclick={() => live && onOpenSource?.(live.source)}
              >
                <span class="quote" class:short={quote.length <= 100}><mark>{quote}</mark></span>
                <span class="source"
                  >{live && openingSource === live.source.itemKey ? 'Opening…' : from}</span
                >
              </svelte:element>
              {#if note}<p class="note">{note}</p>{/if}
            </div>
            <!-- On a cold start's first paint there's nothing to act on yet. -->
            <footer inert={!live}>
              <button
                onclick={(e) =>
                  live && (writing = { on: live, anchor: e.currentTarget.getBoundingClientRect() })}
                >{note ? 'Edit note' : 'Write a note'}</button
              >
              {#if live && highlightReviewStore.passageCount > showing.length}
                <button onclick={() => highlightReviewStore.another(live.entry, showing.length)}
                  >Another</button
                >
              {/if}
            </footer>
          </div>
        {/each}
      </div>
    </section>
  {/if}
{/snippet}

{#snippet backAgain()}
  {#if back}
    {@const asked = askedWhen(back.key)}
    <section aria-label="Back again">
      <header><h2>Back again</h2></header>
      <div
        class="paper"
        role="group"
        aria-label={back.title}
        onpointerenter={() => onHover?.(back)}
        onfocusin={() => onHover?.(back)}
      >
        <button
          class="piece"
          data-lies={back.key}
          data-step={back.key}
          onclick={() => onOpen(back)}
        >
          {#if picture}
            <span class="top">
              <img src={picture} alt="" loading="lazy" onerror={() => (brokenPicture = picture)} />
            </span>
          {:else if back.opening ?? own.words}
            <span class="top" aria-hidden="true"
              ><span class="opening">{back.opening ?? own.words}</span></span
            >
          {/if}
          <span class="title">{back.title}</span>
          <span class="source">{[back.domain, back.metaLabel].filter(Boolean).join(' · ')}</span>
          <span class="asked">
            <Icon name="clock" size={14} />
            You asked to come back to this{asked ? ` in ${asked}` : ''}.
          </span>
        </button>
        <footer inert={!onNotYet}>
          <button onclick={() => onNotYet?.(back)}>Not yet</button>
          {#if due.length > 1}
            <button onclick={() => (turn = (turn % due.length) + 1)}>Another</button>
          {/if}
        </footer>
      </div>
    </section>
  {/if}
{/snippet}

<div class="look-back" style:--columns={columns} bind:clientWidth={width}>
  {#if dueFirst}{@render backAgain()}{/if}
  {@render highlighted()}
  {#if !dueFirst}{@render backAgain()}{/if}
</div>

{#if writing}
  {@const { on, anchor } = writing}
  <HighlightPopover
    mode="view"
    initialView="note"
    anchorRect={anchor}
    existingNote={on.entry.highlight.note ?? ''}
    onSaveNote={(note) => onSaveNote?.(on.entry, on.source, note)}
    onClose={() => (writing = null)}
  />
{/if}

<style>
  .look-back {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(0, 36rem));
    gap: 1.5rem;
    margin-bottom: 2.25rem;
  }

  /* In line with the lanes. */
  @media (--shell-mobile) {
    .look-back {
      margin-inline: 0.25rem;
    }
  }

  section {
    display: flex;
    flex-direction: column;
    grid-column: span var(--span, 1);
    min-width: 0;
  }

  .passages {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(var(--span), minmax(0, 1fr));
    gap: 1.5rem;
  }

  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.625rem;
    padding: 0 0.25rem;
  }

  h2 {
    margin: 0;
    font-size: var(--text-xl);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
  }

  header a {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }

  .paper {
    display: flex;
    flex: 1;
    flex-direction: column;
    overflow: hidden;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .words {
    flex: 1;
    padding: 1.5rem 1.75rem 0;
  }

  button {
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .passage,
  .piece {
    display: flex;
    flex-direction: column;
    width: 100%;
  }

  .quote {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 6;
    line-clamp: 6;
    font-family: var(--article-font);
    font-size: var(--text-xl);
    line-height: var(--leading-relaxed);
    overflow-wrap: anywhere;
    text-wrap: pretty;
  }

  /* A line or two would leave its card mostly blank at that size. */
  .quote.short {
    -webkit-line-clamp: none;
    line-clamp: none;
    font-size: var(--text-3xl);
    line-height: var(--leading-normal);
    text-wrap: balance;
  }

  .quote mark {
    padding: 0.1em 0;
    background: color-mix(in srgb, #f5c518 32%, transparent);
    color: inherit;
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
  }

  .source,
  .asked {
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: var(--leading-snug);
  }

  .passage .source {
    text-wrap: pretty;
    margin-top: 0.875rem;
  }

  .note {
    margin: 0.75rem 0 0;
    padding-left: 0.875rem;
    border-left: 1px solid var(--color-border);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  footer {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.875rem 1.75rem 1.125rem;
  }

  .piece + footer {
    padding: 0.625rem 1rem 0.875rem;
  }

  footer button {
    color: var(--color-primary);
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
  }

  .piece {
    flex: 1;
  }

  .piece > :not(.top) {
    padding: 0 1rem;
  }

  .piece > .title:first-child {
    padding-top: 1rem;
  }

  .top {
    display: block;
    position: relative;
    flex: 1;
    min-height: 7.5rem;
    overflow: hidden;
    mask-image: linear-gradient(#000 60%, transparent);
  }

  /* The card beside it sets the height; a tall picture is cut to it. */
  .top > * {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    object-fit: cover;
  }

  .opening {
    padding: 1rem 1rem 0;
    font-family: var(--article-font);
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
  }

  .title {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    overflow-wrap: anywhere;
  }

  .piece .source {
    margin-top: 0.25rem;
  }

  .asked {
    display: flex;
    align-items: flex-start;
    gap: 0.375rem;
    margin-top: 0.5rem;
  }

  .asked :global(svg) {
    flex: none;
    margin-top: 0.125rem;
  }

  button:focus-visible,
  a:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .piece:focus-visible {
    outline-offset: -2px;
    border-radius: 14px;
  }

  @media (hover: hover) {
    header a:hover {
      color: var(--color-primary);
    }

    footer button:hover {
      text-decoration: underline;
      text-underline-offset: 2px;
    }
  }
</style>
