<script lang="ts">
  /**
   * The highlights and comments on a save's article, or a standard.site article (your Skyreader
   * highlights and Margin notes), listed beside the card on its right, or
   * folded into a tab on its right edge. Each can be popped out onto the
   * canvas as its own card; clicking one shows its passage in the card.
   */
  import Icon from './Icon.svelte';
  import HighlightNote from './HighlightNote.svelte';
  import { canEditNote } from '../lib/highlighting.svelte';
  import { isRef, type CanvasNode } from '../lib/canvas/model';
  import { resolved } from '../lib/canvas/resolve.svelte';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { articleHighlights, type ArticleHighlight } from '../lib/sources/articleHighlights';
  import { commentFocus, commentsOpen, highlightOnCanvas, popOut, popOutAll, textOrder } from '../lib/canvas/popout';
  import { revealInSave } from '../lib/canvas/reveal.svelte';
  import { openPdf, pageOfPassage, pdfAsText, pdfCards, revealInPdf } from '../lib/pdf/pdf.svelte';
  import { reducedMotion } from '../lib/canvas/view.svelte';
  import { backOut, cubicIn, cubicOut } from 'svelte/easing';
  import { tick, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';

  /**
   * Move keyboard focus from a More or Less button that's about to go to its
   * counterpart in the same entry, once the DOM has updated (the first of
   * `selectors` there wins).
   */
  function refocus(from: HTMLElement, ...selectors: string[]) {
    const entry = from.closest<HTMLElement>('.cm');
    void tick().then(() => {
      for (const sel of selectors) {
        const el = entry?.querySelector<HTMLElement>(sel);
        if (el) return el.focus();
      }
    });
  }

  let { node }: { node: CanvasNode } = $props();

  const r = $derived(isRef(node.content) ? resolved(node.content.uri) : null);
  // A save's page, or a standard.site article's.
  const url = $derived(
    r?.state !== 'ok' ? undefined : r.view.type === 'save' ? r.view.save.url : r.view.type === 'article' ? r.view.article.url : undefined,
  );

  $effect(() => {
    if (!url) return;
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });

  const all = $derived(
    url
      ? articleHighlights(
          url,
          library.highlights.map((h) => ({ uri: h.uri, note: h.value })),
          library.margin,
        )
      : [],
  );

  const open = $derived(commentsOpen.has(node.id) && all.length > 0);
  const large = $derived((node.preset ?? 'large') === 'large');
  /** The PDF the card shows as pages, if it does: comments then go to the reader, in page order. */
  const pdfUrl = $derived(large && !pdfAsText.has(node.id) ? (pdfCards.get(node.id) ?? null) : null);

  /** Which page each comment's passage is on, worked out once the panel opens on a PDF. */
  let pages = $state.raw(new Map<string, number | null>());
  $effect(() => {
    const u = pdfUrl;
    const list = all;
    if (!open || !u) return;
    let live = true;
    (async () => {
      const pdf = await openPdf(u);
      const next = new Map<string, number | null>();
      for (const h of list) {
        // One page that won't read costs only that comment its page number.
        next.set(h.uri, await pageOfPassage(pdf, h.passage).catch(() => null));
        if (!live) return;
      }
      pages = next;
    })().catch(() => {});
    return () => {
      live = false;
    };
  });

  const created = (h: ArticleHighlight) => h.note.createdAt ?? '';
  /** In the order the text has them; ones not found there (yet) after, oldest first. */
  const comments = $derived.by(() => {
    const order = pdfUrl ? null : textOrder.get(node.id);
    const at = (h: ArticleHighlight) => {
      if (pdfUrl) return pages.get(h.uri) ?? Infinity;
      const i = order?.indexOf(h.uri) ?? -1;
      return i < 0 ? Infinity : i;
    };
    return [...all].sort((a, b) => at(a) - at(b) || created(a).localeCompare(created(b)));
  });
  const unplaced = $derived(comments.filter((h) => !highlightOnCanvas(h)));

  let panel: HTMLDivElement | undefined = $state();

  /**
   * Long passages and comments are cut to a few lines, so one long one can't
   * stretch the list down the canvas. A cut one fades out at the bottom, with
   * "More" on the fade to show it whole.
   * cut: where the last cut part ends, in px from the entry's top, for placing "More".
   */
  const cut = new SvelteMap<string, number>();
  const whole = new SvelteSet<string>();
  /** Each entry's measuring, to run again on Less: text that changed while open may fit now, and its boxes won't resize. */
  const remeasure = new Map<string, () => void>();
  /** The text is passed in only so the measuring starts over when it changes (a clamped box keeps its size). */
  function measureCut(uri: string, ..._text: unknown[]) {
    return (el: HTMLElement) => {
      const check = () => {
        if (whole.has(uri)) return;
        let end = 0;
        for (const c of el.children as HTMLCollectionOf<HTMLElement>) {
          const over = c.scrollHeight > c.clientHeight + 1;
          c.classList.toggle('faded', over);
          if (over) end = c.offsetTop + c.offsetHeight;
        }
        if (end) {
          if (cut.get(uri) !== end) cut.set(uri, end);
        } else cut.delete(uri);
      };
      const ro = new ResizeObserver(check);
      for (const c of el.children) ro.observe(c);
      // Untracked: toggling another entry's More shouldn't re-measure this one.
      untrack(check);
      remeasure.set(uri, check);
      return () => {
        ro.disconnect();
        if (remeasure.get(uri) === check) remeasure.delete(uri);
      };
    };
  }

  /** A highlight clicked in the text points out its comment here for a moment. */
  let flash = $state<string | null>(null);
  /** Only asks made since this card was drawn: coming back to the canvas doesn't replay an old one. */
  let seenFocus = untrack(() => commentFocus.get(node.id)?.n ?? 0);
  $effect(() => {
    const f = commentFocus.get(node.id);
    if (!f || f.n === seenFocus) return;
    seenFocus = f.n;
    flash = f.uri;
    const t = setTimeout(() => (flash = null), 1400);
    return () => clearTimeout(t);
  });

  /** Level with the comment, so the popped-out card lands beside it. */
  function popOne(h: ArticleHighlight, el: HTMLElement | null) {
    const item = el?.closest<HTMLElement>('.cm');
    popOut(node.id, h, item ? item.offsetTop + item.offsetHeight / 2 : 0);
    // The new card is selected: keys (Delete, Escape) should reach the canvas, not this button.
    el?.blur();
  }

  /** In the PDF's reader; a passage the PDF's text doesn't have is shown in the article text instead, as "Show in article" does. */
  function show(h: ArticleHighlight) {
    if (!pdfUrl) return revealInSave(node.id, h.passage);
    const id = node.id;
    const toText = () => {
      pdfAsText.add(id);
      revealInSave(id, h.passage);
    };
    revealInPdf(id, pdfUrl, h.passage).then((shown) => shown || toText(), toText);
  }

  const stop = (e: Event) => e.stopPropagation();
  /** A press of the main button stays here; others go on to the card (its menu, panning). */
  const keepPress = (e: PointerEvent) => {
    if (e.button === 0) e.stopPropagation();
  };
  const keepKeys = (e: KeyboardEvent) => e.stopPropagation();

  /** Showing: the list unfolds out of the tab, from the card's top-right corner. */
  function unfold(_el: Element, { out = false } = {}) {
    if (reducedMotion()) return { duration: 0 };
    return {
      duration: out ? 160 : 260,
      easing: out ? cubicIn : backOut,
      css: (t: number) =>
        `opacity: ${Math.min(1, t * 2.5)}; transform-origin: 0 0; transform: translate(${(t - 1) * 18}px, ${(1 - t) * 8}px) scale(${0.55 + 0.45 * t});`,
    };
  }
  function slideTab(_el: Element) {
    if (reducedMotion()) return { duration: 0 };
    return {
      delay: 90,
      duration: 200,
      easing: cubicOut,
      css: (t: number) => `transform: translateX(${(t - 1) * 14}px) rotate(2deg);`,
    };
  }
</script>

{#if all.length}
  {#if !open}
    <button
      class="cm-tab"
      in:slideTab
      title="Show highlights and comments"
      aria-label={`Show ${all.length} highlight${all.length === 1 ? '' : 's'} and comments`}
      onpointerdown={keepPress}
      onkeydown={keepKeys}
      ondblclick={stop}
      onclick={(e) => {
        e.stopPropagation();
        commentsOpen.add(node.id);
      }}
    >
      <Icon name="highlight" size={13} /><span class="count">{all.length}</span>
    </button>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="cm-panel"
      in:unfold
      out:unfold={{ out: true }}
      bind:this={panel}
      onpointerdown={keepPress}
      onkeydown={keepKeys}
      ondblclick={stop}
      role="list"
      aria-label="Highlights and comments"
    >
      <button class="cm-hide" onclick={() => commentsOpen.delete(node.id)} title="Hide comments" aria-label="Hide highlights and comments"
        ><Icon name="hide" size={12} /></button
      >
      {#each comments as h (h.uri)}
        {@const placed = !!highlightOnCanvas(h)}
        {@const page = pdfUrl ? pages.get(h.uri) : undefined}
        <div class="cm" class:flash={flash === h.uri} class:whole={whole.has(h.uri)} role="listitem">
          <button
            class="cm-show"
            disabled={!large}
            title={large ? (pdfUrl ? 'Show it in the PDF' : 'Show it in the text') : undefined}
            onclick={() => show(h)}
            {@attach measureCut(h.uri, h.passage, h.comment)}
          >
            <span class="cm-passage">{h.passage}</span>
            {#if h.comment}<span class="cm-comment">{h.comment}</span>{/if}
          </button>
          {#if cut.has(h.uri) && !whole.has(h.uri)}
            <button
              class="cm-more"
              style:top="{cut.get(h.uri)}px"
              aria-label="Show the whole highlight"
              onclick={(e) => {
                whole.add(h.uri);
                // This button goes away: from the keyboard, carry on from Less instead.
                if (e.detail === 0) return refocus(e.currentTarget, '.cm-less');
                // Keys (Delete, Escape) should go on to the canvas, as after Pop out.
                e.currentTarget.blur();
              }}>More</button
            >
          {/if}
          <div class="cm-row">
            <span class="cm-from"
              >{h.from === 'margin' ? 'Margin' : 'Skyreader'}{page ? ` · p. ${page}` : ''}{#if whole.has(h.uri)}
                ·
                <button
                  class="cm-less"
                  aria-label="Show less of the highlight"
                  onclick={(e) => {
                    whole.delete(h.uri);
                    const keyboard = e.detail === 0;
                    const from = e.currentTarget;
                    if (!keyboard) from.blur();
                    tick().then(() => {
                      remeasure.get(h.uri)?.();
                      if (keyboard) refocus(from, '.cm-more', '.cm-show');
                    });
                  }}>Less</button
                >{/if}</span
            >
            <button
              class="cm-pop"
              class:placed
              title={placed ? 'Go to its card on the canvas' : 'Put it on the canvas as its own card'}
              onclick={(e) => popOne(h, e.currentTarget)}
              ><Icon name={placed ? 'pointer' : 'front'} size={12} /> {placed ? 'On canvas' : 'Pop out'}</button
            >
          </div>
          {#if canEditNote(h.uri)}
            <div class="cm-note"><HighlightNote uri={h.uri} comment={h.comment} compact /></div>
          {/if}
        </div>
      {/each}
      {#if unplaced.length > 1}
        <div class="cm-foot">
          <button
            class="cm-all"
            disabled={library.marginLoading || library.skyLoading}
            title={library.marginLoading || library.skyLoading ? 'Still loading your highlights' : 'Put each one on the canvas as its own card'}
            onclick={(e) => {
              popOutAll(node.id, unplaced);
              e.currentTarget.blur();
            }}><Icon name="front" size={12} /> Pop out all {unplaced.length}</button
          >
        </div>
      {/if}
    </div>
  {/if}
{/if}

<style>
  .cm-note {
    margin-top: -4px;
    padding: 0 8px 6px 12px;
  }
  /*
   * A paper flag tucked behind the card's right edge, near the top, like the
   * attached notes' flag on the left: only its outer part shows.
   */
  .cm-tab {
    position: absolute;
    z-index: -1;
    --tuck: 12px;
    left: calc(100% - var(--tuck));
    top: 14px;
    --edge: var(--tuck);
    display: flex;
    align-items: center;
    gap: 3px;
    height: 24px;
    padding: 0 6px 0 calc(var(--tuck) + 4px);
    box-sizing: border-box;
    border: 0;
    border-radius: 0 4px 4px 0;
    background:
      linear-gradient(to right, rgb(20 24 40 / 0.08) var(--edge), transparent calc(var(--edge) + 5px)),
      linear-gradient(to left, #ffffff, #f3f4f7);
    box-shadow:
      1px 0 0 rgb(20 24 40 / 0.1),
      2px 0 6px rgb(20 24 40 / 0.08);
    color: #8a6400;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    line-height: 14px;
    cursor: pointer;
    transform: rotate(2deg);
    transform-origin: 0 50%;
    transition: transform 0.15s ease-out;
  }
  .cm-tab:hover,
  .cm-tab:focus-visible {
    transform: translateX(3px) rotate(2deg);
    --edge: calc(var(--tuck) + 3px);
  }
  @media (prefers-reduced-motion: reduce) {
    .cm-tab {
      transition: none;
    }
  }
  :global(.viewport.diving) .cm-tab {
    opacity: 0;
  }
  .count {
    font-variant-numeric: tabular-nums;
    color: var(--ink-soft);
  }
  .cm-panel {
    position: absolute;
    left: calc(100% + 14px);
    top: 0;
    width: 240px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    cursor: default;
  }
  /* Hide floats on the list's top corner, next to the card. */
  .cm-hide {
    position: absolute;
    z-index: 2;
    top: -7px;
    left: -7px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 1px solid rgb(20 24 40 / 0.12);
    border-radius: 50%;
    background: var(--paper);
    color: var(--ink-soft);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .cm-panel:hover > .cm-hide,
  .cm-hide:focus-visible {
    opacity: 1;
  }
  .cm-hide:hover {
    color: var(--accent);
  }
  .cm {
    position: relative;
    background: var(--paper);
    border: 1px solid rgb(20 24 40 / 0.08);
    border-radius: 10px;
    box-shadow: var(--shadow-sm), 0 4px 12px rgb(20 24 40 / 0.06);
    transition: box-shadow 0.3s;
  }
  /* Pointed out from the text. */
  .cm.flash {
    box-shadow:
      0 0 0 2px rgb(255 200 40 / 0.9),
      0 4px 14px rgb(20 24 40 / 0.1);
  }
  .cm-show {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    padding: 10px 12px 4px;
    border: 0;
    background: transparent;
    font: inherit;
    text-align: left;
    color: var(--ink);
    cursor: pointer;
    border-radius: 10px 10px 0 0;
    outline-offset: -2px;
  }
  .cm-show:disabled {
    cursor: default;
  }
  /* The passage, marked as in the text, cut to a few lines. */
  .cm-passage {
    max-height: calc(4 * 1.4em);
    overflow: hidden;
    padding-left: 8px;
    border-left: 3px solid rgba(255, 200, 40, 0.85);
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--ink-soft);
  }
  /* A long comment is cut too, a little later than its passage. */
  .cm-comment {
    max-height: calc(6 * 1.35em);
    overflow: hidden;
    font-size: 13.5px;
    line-height: 1.35;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .cm.whole .cm-passage,
  .cm.whole .cm-comment {
    max-height: none;
  }
  /* Cut text fades out at the bottom, so it's plain there's more. */
  .cm:not(.whole) .cm-show > :global(.faded) {
    mask-image: linear-gradient(to bottom, #000 calc(100% - 2.4em), transparent calc(100% - 0.2em));
  }
  /* Sits on the fade, at the bottom of the cut text. */
  .cm-more {
    position: absolute;
    right: 10px;
    transform: translateY(-100%);
    height: 20px;
    padding: 0 9px;
    border: 1px solid rgb(20 24 40 / 0.12);
    border-radius: 999px;
    background: var(--paper);
    box-shadow: var(--shadow-sm);
    color: var(--ink-soft);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .cm-more:hover {
    color: var(--accent-ink);
    background: var(--accent-soft);
  }
  .cm-less {
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink-soft);
    font: inherit;
    cursor: pointer;
  }
  .cm-less:hover {
    color: var(--accent-ink);
    text-decoration: underline;
  }
  .cm-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 2px 6px 6px 12px;
  }
  .cm-from {
    font-size: 11px;
    color: var(--muted);
  }
  .cm-pop,
  .cm-all {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 7px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-soft);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .cm-pop:hover,
  .cm-all:hover:not(:disabled) {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .cm-pop.placed {
    color: var(--muted);
  }
  .cm-all {
    border: 1px dashed rgb(20 24 40 / 0.2);
    border-radius: 999px;
    background: rgb(255 255 255 / 0.7);
  }
  .cm-all:disabled {
    color: var(--muted);
    cursor: default;
  }
</style>
