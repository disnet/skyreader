<script lang="ts">
  import { closeReader, drawPage, drawText, openPdf, pageCell, READER_MARGIN, reader, worldRect, type Pdf } from '../lib/pdf/pdf.svelte';
  import { view } from '../lib/canvas/view.svelte';
  import { findNode } from '../lib/canvas/store.svelte';
  import { isRef } from '../lib/canvas/model';
  import { resolved } from '../lib/canvas/resolve.svelte';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { articleHighlights, type ArticleHighlight } from '../lib/sources/articleHighlights';
  import { findPassage } from '../lib/sources/passage';
  import { clearMarks, highlightOnCanvas, popOut, setMarks } from '../lib/canvas/popout';

  /**
   * A PDF's pages in a column over the canvas, opened from a page on its card
   * at the size the camera flew in to. Scroll to read on; Esc, a click beside
   * the pages or pinching out goes back to the card.
   */
  let { nodeId, url, page, width, passage }: { nodeId: string; url: string; page: number; width: number; passage?: string } = $props();

  const GAP = 16;

  let pdf = $state.raw<Pdf | null>(null);
  let scroller: HTMLDivElement | undefined = $state();
  let closing = false;

  $effect(() => {
    let live = true;
    openPdf(url).then(
      (p) => live && (pdf = p),
      // It opened on the card a moment ago, so this is rare (the tab went offline); don't leave an invisible cover.
      () => live && (reader.current = null),
    );
    return () => {
      live = false;
    };
  });

  const pageHeight = $derived(pdf ? width * pdf.aspect : 0);
  /** Top and bottom room, so the first and last pages can sit where a page sat when the camera flew in. */
  const padY = $derived(Math.max(READER_MARGIN, (view.height - pageHeight) / 2));

  // Start on the page that was clicked, where the camera left it.
  let placed = false;
  $effect(() => {
    if (placed || !scroller || !pdf) return;
    placed = true;
    scroller.scrollTop = (page - 1) * (pageHeight + GAP);
    scroller.focus({ preventScroll: true });
  });

  // Starts above the reader, which shows only once it's laid out on the right page.
  let shown = $state(false);
  $effect(() => {
    if (!pdf) return;
    const f = requestAnimationFrame(() => (shown = true));
    return () => cancelAnimationFrame(f);
  });

  // Your Skyreader and Margin highlights on this save, drawn on the pages' text as each page's text is laid out.
  const highlights = $derived.by(() => {
    const n = findNode(nodeId);
    const r = n && isRef(n.content) ? resolved(n.content.uri) : null;
    if (r?.state !== 'ok' || r.view.type !== 'save') return [];
    return articleHighlights(
      r.view.save.url,
      library.highlights.map((h) => ({ uri: h.uri, note: h.value })),
      library.margin,
    );
  });
  $effect(() => {
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });
  /** The text layers drawn so far, by page. */
  let drawn = $state.raw(new Map<number, HTMLElement>());
  const found = $derived(
    [...drawn].flatMap(([n, el]) =>
      highlights.flatMap((h) => {
        const range = findPassage(el, h.passage, { textLayer: true });
        return range ? [{ h, range, page: n }] : [];
      }),
    ),
  );
  $effect(() => {
    const list = found;
    const key = `pdf-reader:${nodeId}`;
    setMarks(
      key,
      list.filter((f) => !f.h.comment).map((f) => f.range),
      list.filter((f) => f.h.comment).map((f) => f.range),
    );
    return () => clearMarks(key);
  });

  function textDrawn(n: number, el: HTMLElement) {
    drawn = new Map(drawn).set(n, el);
    // "Show in article" brought the reader here: scroll to the passage and mark it, once.
    if (passage && n === page && scroller) {
      const range = findPassage(el, passage, { textLayer: true });
      passage = undefined;
      if (!range) return;
      const top = range.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTo({ top: scroller.scrollTop + top - view.height / 3, behavior: 'smooth' });
      if (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined') {
        CSS.highlights.set('epsilon-passage', new Highlight(range));
      }
    }
  }
  function textGone(n: number) {
    if (!drawn.has(n)) return;
    const next = new Map(drawn);
    next.delete(n);
    drawn = next;
  }

  /** The open highlight's control: where it was clicked, in the reader's own pixels. */
  let pop = $state<{ h: ArticleHighlight; range: Range; page: number; x: number; y: number } | null>(null);
  let wrap: HTMLDivElement | undefined = $state();
  const popPlaced = $derived(pop ? !!highlightOnCanvas(pop.h) : false);

  function onPagesClick(e: MouseEvent) {
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    const hit = found.find((f) => [...f.range.getClientRects()].some((b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom));
    const box = wrap?.getBoundingClientRect();
    pop = hit && box ? { ...hit, x: e.clientX - box.left, y: e.clientY - box.top } : null;
  }

  /** Put the highlight on the canvas beside the card, level with its page in the grid, and keep reading. */
  function popOutHere(p: NonNullable<typeof pop>) {
    const n = findNode(nodeId);
    const cell = pageCell(nodeId, p.page);
    const r = cell && worldRect(nodeId, cell);
    const pageEl = p.range.startContainer.parentElement?.closest('.page');
    let dy = 0;
    if (n && r && pageEl) {
      const pb = pageEl.getBoundingClientRect();
      const at = (p.range.getBoundingClientRect().top - pb.top) / pb.height;
      dy = r.y - n.y + Math.max(0, Math.min(1, at)) * r.h;
    }
    popOut(nodeId, p.h, dy);
  }

  /** It's on the canvas already: go back there and to it. */
  async function showOnCanvas(p: NonNullable<typeof pop>) {
    pop = null;
    closing = true;
    await closeReader(current());
    popOut(nodeId, p.h);
  }

  /** The page nearest the middle of the screen. */
  function current() {
    if (!scroller || !pdf) return page;
    const mid = scroller.scrollTop + view.height / 2 - padY;
    return Math.max(1, Math.min(pdf.pages, Math.floor(mid / (pageHeight + GAP)) + 1));
  }

  function close() {
    if (closing) return;
    closing = true;
    void closeReader(current());
  }

  // A window resized under it would leave the pages out of step with the camera: go back to the grid.
  $effect(() => {
    const onResize = () => close();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  });

  // Esc anywhere closes it, even when the keys have wandered off to the canvas.
  $effect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  /** The wheel stays here: it scrolls the pages, and pinching or Ctrl-scrolling out goes back to the card. */
  function wheel(el: HTMLElement) {
    const onWheel = (e: WheelEvent) => {
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (e.deltaY > 4) close();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }

  /**
   * Draw a page, and lay its text over it to select, while it's near the screen;
   * let go of both once it's far off, so a long book doesn't eat memory.
   */
  function draw(n: number) {
    return (el: HTMLElement) => {
      const p = pdf;
      const canvas = el.querySelector('canvas');
      const text = el.querySelector<HTMLElement>('.textLayer');
      if (!p || !scroller || !canvas || !text) return;
      let cancel: (() => void) | null = null;
      const io = new IntersectionObserver(
        (entries) => {
          const near = entries.some((e) => e.isIntersecting);
          if (near && !cancel) {
            const stopPage = drawPage(p, n, canvas, width, devicePixelRatio || 1);
            const stopText = drawText(p, n, text, width, pageHeight, () => textDrawn(n, text));
            cancel = () => {
              stopPage();
              stopText();
              textGone(n);
            };
          } else if (!near && cancel) {
            cancel();
            cancel = null;
            canvas.width = canvas.height = 0;
          }
        },
        { root: scroller, rootMargin: '150% 0px' },
      );
      io.observe(el);
      return () => {
        io.disconnect();
        cancel?.();
      };
    };
  }

  $effect(() => {
    const done = () => scroller?.querySelectorAll('.textLayer.selecting').forEach((el) => el.classList.remove('selecting'));
    window.addEventListener('pointerup', done);
    return () => window.removeEventListener('pointerup', done);
  });

  // Leaving the reader clears the passage it was brought to.
  $effect(() => () => CSS.highlights?.delete('epsilon-passage'));

  /** A click beside the pages closes, but not the end of a drag that selected text. */
  function onBackdropClick(e: MouseEvent) {
    if (e.target !== e.currentTarget) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed && scroller?.contains(sel.anchorNode)) return;
    close();
  }
</script>

<div
  class="reader-wrap"
  bind:this={wrap}
  class:shown
  style:--inset-left="{view.insetLeft}px"
  style:--inset-right="{view.insetRight}px"
  role="presentation"
  {@attach wheel}
  onpointerdown={(e) => e.stopPropagation()}
  onkeydown={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
  <div
    class="reader"
    role="dialog"
    aria-label="PDF reader"
    tabindex="-1"
    bind:this={scroller}
    style:padding-top="{padY}px"
    style:padding-bottom="{padY}px"
    onscroll={() => (pop = null)}
    onpointerdown={(e) => (e.target as Element).closest?.('.textLayer')?.classList.add('selecting')}
    onclick={onBackdropClick}
  >
    {#if pdf}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="column" style:width="{width}px" style:gap="{GAP}px" data-node={nodeId} onclick={onPagesClick}>
        {#each { length: pdf.pages } as _, i (i)}
          <div class="page" style:height="{pageHeight}px" {@attach draw(i + 1)}>
            <canvas></canvas>
            <div class="textLayer"></div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
  {#if pop}
    {@const p = pop}
    <div class="mark-pop" role="dialog" aria-label="Highlight" style:left="{p.x}px" style:top="{p.y + 14}px">
      {#if p.h.comment}<p class="pop-comment">{p.h.comment}</p>{/if}
      <div class="pop-row">
        <span class="muted">{p.h.from === 'margin' ? 'Margin' : 'Skyreader'} highlight</span>
        {#if popPlaced}
          <button class="pop-btn" onclick={() => showOnCanvas(p)}>Show on canvas</button>
        {:else}
          <button class="pop-btn" onclick={() => popOutHere(p)}>Pop out</button>
        {/if}
        <button class="pop-close" aria-label="Close" onclick={() => (pop = null)}>×</button>
      </div>
    </div>
  {/if}
  <button class="close" onclick={close}>Done</button>
</div>

<style>
  .reader-wrap {
    position: absolute;
    inset: 0;
    z-index: 40;
    background: var(--canvas);
    opacity: 0;
  }
  .reader-wrap.shown {
    opacity: 1;
    transition: opacity 0.12s ease-out;
  }
  .reader {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    touch-action: pan-y;
    user-select: none;
    box-sizing: border-box;
    padding-left: var(--inset-left);
    padding-right: var(--inset-right);
    outline: none;
    cursor: zoom-out;
  }
  .column {
    display: flex;
    flex-direction: column;
    margin: 0 auto;
    cursor: auto;
  }
  .page {
    position: relative;
    flex: none;
    background: #fff;
    box-shadow:
      0 0 0 1px var(--line),
      0 2px 8px rgba(0, 0, 0, 0.08);
    border-radius: 2px;
    overflow: hidden;
  }
  /* pdf.js's own text layer rules (pdfjs-dist/web/pdf_viewer.css), trimmed to what selecting needs. */
  .page :global(.textLayer) {
    position: absolute;
    overflow: clip;
    line-height: 1;
    text-align: initial;
    letter-spacing: normal;
    word-spacing: normal;
    text-size-adjust: none;
    forced-color-adjust: none;
    transform-origin: 0 0;
    --min-font-size: 1;
    --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
    --min-font-size-inv: calc(1 / var(--min-font-size));
  }
  .page :global(.textLayer :is(span, br)) {
    color: transparent;
    position: absolute;
    white-space: pre;
    cursor: text;
    transform-origin: 0% 0%;
    user-select: text;
  }
  .page :global(.textLayer > :not(.markedContent)),
  .page :global(.textLayer .markedContent span:not(.markedContent)) {
    z-index: 1;
    --font-height: 0;
    --scale-x: 1;
    --rotate: 0deg;
    font-size: calc(var(--text-scale-factor) * var(--font-height));
    transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
  }
  .page :global(.textLayer[data-main-rotation='90']) {
    transform: rotate(90deg) translateY(-100%);
  }
  .page :global(.textLayer[data-main-rotation='180']) {
    transform: rotate(180deg) translate(-100%, -100%);
  }
  .page :global(.textLayer[data-main-rotation='270']) {
    transform: rotate(270deg) translateX(-100%);
  }
  .page :global(.textLayer .endOfContent) {
    display: block;
    position: absolute;
    inset: 100% 0 0;
    z-index: 0;
    user-select: none;
    cursor: default;
  }
  /* While selecting, the end stretches over the page, so a drag through the gaps between lines stays put. */
  .page :global(.textLayer.selecting .endOfContent) {
    top: 0;
  }
  .page :global(.textLayer .markedContent) {
    display: contents;
  }
  .page :global(.textLayer span[role='img']) {
    user-select: none;
    cursor: default;
  }
  .page :global(.textLayer ::selection) {
    background: rgb(74 99 245 / 0.28);
    color: transparent;
  }
  .page :global(.textLayer span::highlight(epsilon-mark)),
  .page :global(.textLayer span::highlight(epsilon-mark-note)) {
    background: rgba(255, 220, 80, 0.45);
    color: transparent;
  }
  .page :global(.textLayer span::highlight(epsilon-mark-note)) {
    text-decoration: underline dotted rgba(180, 130, 0, 0.9);
    text-underline-offset: 3px;
  }
  .page :global(.textLayer span::highlight(epsilon-passage)) {
    background: rgba(255, 190, 40, 0.6);
    color: transparent;
  }
  .page :global(.textLayer br::selection) {
    background: transparent;
  }
  .page canvas {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .mark-pop {
    position: absolute;
    transform: translateX(-50%);
    z-index: 2;
    max-width: 320px;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--paper);
    border: 1px solid var(--line);
    box-shadow: var(--shadow);
    font-size: 12px;
  }
  .pop-comment {
    margin: 0 0 6px;
    font-size: 13px;
    color: var(--ink);
    white-space: pre-wrap;
  }
  .pop-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .muted {
    color: var(--muted);
  }
  .pop-btn {
    font: inherit;
    padding: 3px 9px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--accent-soft);
    color: var(--accent-ink);
    cursor: pointer;
  }
  .pop-close {
    font: inherit;
    font-size: 15px;
    line-height: 1;
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .close {
    position: absolute;
    top: 16px;
    right: calc(var(--inset-right) + 16px);
    font: inherit;
    font-size: 13px;
    padding: 5px 12px;
    border-radius: 14px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink);
    cursor: pointer;
  }
</style>
