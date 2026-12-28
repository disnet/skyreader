<script lang="ts">
  /**
   * The article folded down to its highlights, or to its headings, in the
   * article's own column and type (`hooks/useReaderFold.svelte.ts` folds and
   * unfolds it). Between highlights a crease says what's folded away there and
   * opens it in place. Notes sit beside their highlight as they do beside the
   * text, or under it on a phone.
   */
  import { untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { SvelteSet } from 'svelte/reactivity';
  import Icon from '$lib/components/Icon.svelte';
  import MarginNote from './MarginNote.svelte';
  import { inkVariant } from '$lib/utils/marginaliaInk';
  import {
    countWithin,
    countWords,
    creaseContent,
    laterEnd,
    rangeBetween,
    readCrease,
    type FoldCrease,
  } from '$lib/utils/readerFold';
  import type { TocEntry } from '$lib/utils/readerToc';
  import type { ReaderFold } from '$lib/hooks/useReaderFold.svelte';
  import type { Highlight } from '$lib/types';
  import type { Snippet } from 'svelte';

  interface Props {
    fold: ReaderFold;
    /** The article's text, folded away behind this. */
    text: HTMLElement | undefined;
    /** Goes up whenever the marks in the text are redrawn. */
    version: number;
    /** In reading order; the ones that aren't in the text come last. */
    highlights: readonly Highlight[];
    found: ReadonlySet<string>;
    marksOf: (id: string) => HTMLElement[];
    toc: readonly TocEntry[];
    quoteOf: (hl: Highlight) => string;
    isPublic: (hl: Highlight) => boolean;
    /** When a highlight was made, if that was in an earlier reading. */
    datedFor: (id: string) => string | null;
    /** Notes go beside the page, or under their highlight. */
    beside: boolean;
    /** Where notes go when they're on the ground (as Marginalia's). */
    ground?: { inset: number; end: number };
    /** The row of actions over the highlights; a phone has it on the strip. */
    tools?: Snippet;
    /** Where the bar over the page ends, for the tools to stick under. */
    toolsTop: number;
    onSaveNote: (id: string, note: string) => void;
    onRemove: (id: string) => void;
    onPublish?: (id: string) => void;
    onUnpublish?: (id: string) => void;
    /** A click in a crease's copy of the text, which its links act on as there. */
    onTextClick: (e: MouseEvent) => void;
  }

  let {
    fold,
    text,
    version,
    highlights,
    found,
    marksOf,
    toc,
    quoteOf,
    isPublic,
    datedFor,
    beside,
    ground,
    tools,
    toolsTop,
    onSaveNote,
    onRemove,
    onPublish,
    onUnpublish,
    onTextClick,
  }: Props = $props();

  interface Gap extends FoldCrease {
    key: string;
    range: () => Range;
  }

  let inText = $derived(highlights.filter((h) => found.has(h.id)));
  let missing = $derived(highlights.filter((h) => !found.has(h.id)));

  // What's folded before each highlight, and (under '') after the last one.
  let gaps = $derived.by(() => {
    void version;
    const byNext = new Map<string, Gap>();
    const root = text;
    if (!root || fold.shown !== 'highlights') return byNext;
    let after: HTMLElement | null = null;
    let previous = '';
    const add = (next: string, from: HTMLElement | null, before: HTMLElement | null) => {
      const range = () => rangeBetween(root, from, before);
      const crease = readCrease(root, range());
      if (crease.words || crease.pictures)
        byNext.set(next, { ...crease, key: `${previous}>${next}`, range });
    };
    for (const h of inText) {
      const marks = marksOf(h.id);
      if (!marks.length) continue;
      add(h.id, after, marks[0]);
      after = laterEnd(after, marks[marks.length - 1]);
      previous = h.id;
    }
    add('', after, null);
    return byNext;
  });
  // The crease the reader left: before the first highlight that was still ahead.
  let hereAt = $derived(inText.find((h) => fold.ahead.has(h.id))?.id ?? '');

  const opened = new SvelteSet<string>();
  const toggleGap = (key: string) => opened.delete(key) || opened.add(key);

  let sections = $derived.by(() => {
    void version;
    const root = text;
    if (!root || fold.shown !== 'contents') return [];
    const marks = inText.flatMap((h) => marksOf(h.id)[0] ?? []);
    return toc.map((entry, i) => {
      const next = toc[i + 1]?.el ?? null;
      const range = rangeBetween(root, null, next);
      range.setStartBefore(entry.el);
      return {
        title: entry.title,
        level: entry.level,
        highlights: countWithin(marks, entry.el, next),
        minutes: Math.max(1, Math.round(countWords(range.toString()) / 200)),
      };
    });
  });

  const many = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? '' : 's'}`;

  function fill(node: HTMLElement, range: () => Range) {
    node.append(creaseContent(untrack(range)));
  }

  function onQuote(e: MouseEvent, id: string) {
    if (fold.selecting || e.shiftKey || e.metaKey || e.ctrlKey) {
      window.getSelection()?.removeAllRanges();
      fold.pick(id, e.shiftKey);
    } else if (found.has(id) && window.getSelection()?.isCollapsed !== false) {
      fold.unfold({ highlight: id });
    }
  }

  function onCheck(e: MouseEvent, id: string) {
    fold.pick(id, e.shiftKey);
    // The click ticked it, or not, on its own.
    (e.currentTarget as HTMLInputElement).checked = fold.selected.has(id);
  }

  function closeNote(id: string) {
    if (fold.editing !== id) return;
    fold.edit(null);
    rows[id]?.focus({ preventScroll: true });
  }

  let rows = $state<Record<string, HTMLElement | null>>({});
  // Under a highlight on a phone, a note opens where the keyboard comes up.
  $effect(() => {
    const id = fold.editing;
    if (!id || beside) return;
    const timer = setTimeout(
      () => rows[id]?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
      320
    );
    return () => clearTimeout(timer);
  });

  // As wide as the margin beside the text writes (Marginalia).
  let el = $state<HTMLElement>();
  let windowWidth = $state(0);
  let gap = $derived(ground?.inset ?? 40);
  let noteWidth = $derived.by(() => {
    if (!el || !beside) return 0;
    return Math.min(
      240,
      (ground?.end ?? windowWidth) - el.getBoundingClientRect().right - gap - 24
    );
  });
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
</script>

<svelte:window bind:innerWidth={windowWidth} />

{#snippet crease(gap: Gap | undefined, here: boolean)}
  {#if gap}
    {@const open = opened.has(gap.key)}
    <div class="crease" data-fades>
      <button
        type="button"
        class="crease-line"
        aria-expanded={open}
        onclick={() => toggleGap(gap.key)}
      >
        <span class="crease-what"
          >{gap.words ? many(gap.words, 'word') : many(gap.pictures, 'picture')}{gap.heading
            ? ` · ${gap.heading}`
            : ''}</span
        >
        {#if here}<span class="here">You are here</span>{/if}
      </button>
      {#if open}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div
          class="crease-text"
          transition:slide={{ duration: calm() ? 0 : 240 }}
          use:fill={gap.range}
          onclick={onTextClick}
        ></div>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet row(hl: Highlight, label: string)}
  {@const chosen = fold.selected.has(hl.id)}
  {@const quote = quoteOf(hl)}
  {@const here = found.has(hl.id)}
  <!-- Focusable as a whole: the arrow keys, N and X work on the one that has focus. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    class="row"
    class:chosen
    class:found={here}
    role="group"
    aria-label={label}
    tabindex="0"
    data-item={`highlight:${hl.id}`}
    data-found={here || undefined}
    bind:this={rows[hl.id]}
  >
    <label class="check" data-fades>
      <input
        type="checkbox"
        tabindex="-1"
        checked={chosen}
        onclick={(e) => onCheck(e, hl.id)}
        aria-label={`Select “${quote.slice(0, 60)}”`}
      />
    </label>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="quote"
      data-travels={`highlight:${hl.id}`}
      title={here && !fold.selecting ? 'Show in the text' : undefined}
      onclick={(e) => onQuote(e, hl.id)}
    >
      <mark class="highlight" data-ink={inkVariant(hl.id)}>{quote}</mark>
    </div>
    {#if here}
      <button
        type="button"
        class="visually-hidden"
        tabindex="-1"
        onclick={() => fold.unfold({ highlight: hl.id })}>Show in the text</button
      >
    {/if}
    <div class="note" data-travels={`note:${hl.id}`}>
      {#if hl.note?.trim() || fold.editing === hl.id}
        <MarginNote
          variant="margin"
          highlight={hl}
          editing={fold.editing === hl.id}
          onEdit={() => fold.edit(hl.id)}
          onSave={(note) => onSaveNote(hl.id, note)}
          onClose={() => closeNote(hl.id)}
          onRemove={() => onRemove(hl.id)}
          onPublish={onPublish && (() => onPublish(hl.id))}
          onUnpublish={onUnpublish && (() => onUnpublish(hl.id))}
          dated={datedFor(hl.id)}
        />
      {:else}
        <button type="button" class="add" onclick={() => fold.edit(hl.id)}>Add a note</button>
        {#if isPublic(hl)}
          <span class="public"><Icon name="globe" size={12} /> Public on Margin</span>
        {/if}
      {/if}
    </div>
  </div>
{/snippet}

<section
  class="reader-fold marginalia-ink"
  class:beside
  class:on-ground={!!ground}
  class:leaving={!fold.view}
  class:picking={fold.selecting || fold.selected.size > 0}
  class:selecting={fold.selecting}
  aria-label={fold.shown === 'contents' ? 'Contents' : 'Highlights in this article'}
  inert={!fold.view}
  style:--note={`${noteWidth}px`}
  style:--note-gap={`${gap}px`}
  bind:this={el}
  use:fold.page
>
  {#if tools}
    <div class="tools" data-fades style:top={`${toolsTop}px`}>{@render tools()}</div>
  {/if}

  {#if fold.shown === 'highlights'}
    {#each inText as hl, i (hl.id)}
      {@render crease(gaps.get(hl.id), hereAt === hl.id)}
      {@render row(hl, `Highlight ${i + 1} of ${highlights.length}`)}
    {/each}
    {#if inText.length}
      {@render crease(gaps.get(''), hereAt === '')}
    {/if}
    {#if missing.length}
      <h2 class="missing" data-fades>Not in this version of the text</h2>
      {#each missing as hl, i (hl.id)}
        {@render row(hl, `Highlight ${inText.length + i + 1} of ${highlights.length}`)}
      {/each}
    {/if}
    {#if beside}
      <p class="keys" data-fades>
        <kbd>↑</kbd><kbd>↓</kbd> move <kbd>Enter</kbd> show in the text <kbd>N</kbd> note
        <kbd>X</kbd> select <kbd>Esc</kbd> back to where you were
      </p>
    {/if}
  {:else if fold.shown === 'contents'}
    <ol class="sections">
      {#each sections as section, i (i)}
        <li>
          <button
            type="button"
            class="section"
            data-item={`heading:${i}`}
            style:--level={section.level - 1}
            aria-current={i === fold.section ? 'location' : undefined}
            onclick={() => fold.unfold({ heading: i })}
          >
            <span class="section-title" data-travels={`heading:${i}`}>{section.title}</span>
            <span class="section-facts" data-fades>
              {#if i === fold.section}<span class="here">You are here</span>{/if}
              {#if section.highlights}<span>{many(section.highlights, 'highlight')}</span>{/if}
              <span>{section.minutes} min</span>
            </span>
          </button>
        </li>
      {/each}
    </ol>
  {/if}
</section>

<style>
  .reader-fold {
    /* Always room to scroll, so the scrollbar (and the column) stays put. */
    min-height: 100vh;
    padding-bottom: 40vh;
    font-family: var(--article-font, Georgia, 'Times New Roman', serif);
    font-size: var(--article-font-size, 1.0625rem);
    line-height: 1.8;
    color: var(--color-text);
    overflow-wrap: break-word;
  }

  .leaving {
    position: absolute;
    right: 0;
    left: 0;
    pointer-events: none;
  }

  .tools {
    position: sticky;
    z-index: 5;
    margin: 0 -1rem 0.75rem -2.5rem;
    padding: 0.35rem 1rem 0.35rem 2.5rem;
    background: var(--color-bg, #ffffff);
    font-family: var(--font-sans-serif);
    font-size: var(--text-sm, 0.875rem);
    line-height: 1.4;
  }

  /* Notes go up behind it too. */
  .beside .tools {
    margin-right: calc(-1 * var(--note-gap) - var(--note));
    padding-right: calc(var(--note-gap) + var(--note));
  }

  /* The notes are on the ground, off the page it covers. */
  .on-ground .tools {
    margin-right: -1rem;
    padding-right: 1rem;
  }

  .row {
    position: relative;
    padding: 0.55rem 0;
    outline: none;
  }

  /* Beside: the note hangs in the page's margin, and the row is as tall as it. */
  .beside .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--note);
    column-gap: var(--note-gap);
    margin-right: calc(-1 * var(--note-gap) - var(--note));
  }

  .row::before {
    content: '';
    position: absolute;
    inset: 0 -1rem;
    border-radius: 8px;
    background: var(--color-bg-secondary, #f5f5f5);
    opacity: 0;
    transition: opacity 0.12s;
  }

  .beside .row::before {
    right: calc(var(--note-gap) - 16px + var(--note));
  }

  .row:focus-visible::before,
  .row.chosen::before {
    opacity: 1;
  }

  .row.chosen::before {
    background: color-mix(in srgb, var(--color-primary) 10%, var(--color-bg, #ffffff));
  }

  .quote {
    position: relative;
    white-space: pre-line;
  }

  .found .quote,
  .selecting .quote {
    cursor: pointer;
  }

  .quote mark {
    cursor: inherit;
  }

  .note {
    position: relative;
    min-width: 0;
    line-height: 1.4;
  }

  .beside .note {
    padding-top: 0.2rem;
  }

  .row:not(.found) .quote mark {
    background-image: none;
    color: var(--color-text-secondary);
  }

  .add {
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink-note-soft);
    font-family: var(--font-hand);
    font-size: 0.9em;
    cursor: text;
  }

  .public {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    color: var(--color-text-secondary);
    font-family: var(--font-sans-serif);
    font-size: var(--text-xs, 0.75rem);
  }

  .check {
    position: absolute;
    top: 0.55rem;
    left: -2.25rem;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 2rem;
    height: 1.8em;
    cursor: pointer;
  }

  .check input {
    width: 1rem;
    height: 1rem;
    margin: 0;
    accent-color: var(--color-primary);
    cursor: pointer;
  }

  /* There when you reach for them. A finger has no hover, so there they stay. */
  @media (hover: hover) {
    .beside .check input,
    .beside .add {
      opacity: 0;
      transition: opacity 0.12s;
    }

    .beside.picking .check input,
    .beside .row:hover :is(.check input, .add),
    .beside .row:focus-within :is(.check input, .add) {
      opacity: 1;
    }
  }

  /* On a phone ticking is a mode, and the page makes room for it. */
  .reader-fold:not(.beside) .check {
    display: none;
  }

  .selecting:not(.beside) .check {
    left: -0.4rem;
    display: grid;
  }

  .selecting:not(.beside) .row {
    padding-left: 2rem;
  }

  .crease {
    font-family: var(--font-sans-serif);
  }

  .crease-line {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    min-height: 2rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-xs, 0.8125rem);
    text-align: left;
    cursor: pointer;
  }

  .crease-line::after {
    content: '';
    flex: 1;
    min-width: 1rem;
    border-top: 1px dashed var(--color-border);
  }

  .crease-line:hover {
    color: var(--color-text);
  }

  .crease-line:hover::after {
    border-color: var(--color-text-secondary);
  }

  .crease-what {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .here {
    flex: none;
    color: var(--color-primary);
  }

  .crease-text {
    overflow: hidden;
    color: var(--color-text-secondary);
    font-family: var(--article-font, Georgia, 'Times New Roman', serif);
  }

  .crease-text :global(:is(p, ul, ol, blockquote, pre, figure)) {
    margin: 0 0 1rem;
  }

  .crease-text :global(:is(h1, h2, h3, h4, h5, h6)) {
    margin: 1.25rem 0 0.75rem;
    line-height: var(--leading-tight);
  }

  .crease-text :global(blockquote) {
    padding-left: 1rem;
    border-left: 3px solid var(--color-border);
  }

  .crease-text :global(:is(ul, ol)) {
    padding-left: 2rem;
  }

  .crease-text :global(:is(img, svg)) {
    max-width: 100%;
    height: auto;
  }

  .crease-text :global(:is(pre, table)) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
  }

  .crease-text :global(a) {
    color: var(--color-primary);
  }

  .missing {
    margin: 2rem 0 0.25rem;
    color: var(--color-text-secondary);
    font-family: var(--font-sans-serif);
    font-size: var(--text-sm, 0.875rem);
    font-weight: var(--weight-regular);
  }

  .keys {
    margin: 2rem 0 0;
    color: var(--color-text-secondary);
    font-family: var(--font-sans-serif);
    font-size: var(--text-xs, 0.8125rem);
  }

  kbd {
    margin: 0 0.2rem 0 0.5rem;
    padding: 0.05rem 0.3rem;
    border: 1px solid var(--color-border);
    border-radius: 4px;
    color: var(--color-text);
    font: inherit;
  }

  kbd:first-child {
    margin-left: 0;
  }

  kbd + kbd {
    margin-left: 0;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .sections {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .section {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0 1rem;
    width: calc(100% + 2rem);
    margin: 0 -1rem;
    padding: 0.5rem 1rem 0.5rem calc(1rem + var(--level) * 1.5rem);
    border: 0;
    border-radius: 8px;
    background: none;
    color: inherit;
    font: inherit;
    line-height: var(--leading-tight);
    text-align: left;
    cursor: pointer;
  }

  @media (hover: hover) {
    .section:hover {
      background: var(--color-bg-secondary, #f5f5f5);
    }
  }

  .section:focus-visible,
  .crease-line:focus-visible,
  .add:focus-visible,
  .check input:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
    border-radius: 4px;
  }

  .section-title {
    font-size: calc(1.25em - var(--level) * 0.12em);
    font-weight: var(--weight-semibold);
  }

  .section-facts {
    display: flex;
    gap: 0.75rem;
    margin-left: auto;
    color: var(--color-text-secondary);
    font-family: var(--font-sans-serif);
    font-size: var(--text-xs, 0.8125rem);
    white-space: nowrap;
  }

  @media (--shell-mobile) {
    .crease-line {
      min-height: 2.75rem;
    }

    .section {
      min-height: 3rem;
    }

    .section-facts {
      flex-basis: 100%;
      margin: 0.2rem 0 0;
    }

    .add {
      min-height: 2.25rem;
    }
  }
</style>
