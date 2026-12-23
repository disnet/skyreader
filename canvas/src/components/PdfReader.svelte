<script lang="ts">
  import { bitmapWidth, cardOffset, closeReader, drawPage, drawText, exitPdf, openPdf, READER_MARGIN, reader, type Pdf } from '../lib/pdf/pdf.svelte';
  import { flushSync } from 'svelte';
  import { view, wheelZoomFactor } from '../lib/canvas/view.svelte';
  import { pinch } from '../lib/pinch';
  import Icon from './Icon.svelte';
  import { findNode } from '../lib/canvas/store.svelte';
  import { isRef } from '../lib/canvas/model';
  import { resolved } from '../lib/canvas/resolve.svelte';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { articleHighlights, type ArticleHighlight } from '../lib/sources/articleHighlights';
  import { findPassage, textLayerSelector } from '../lib/sources/passage';
  import { clearMarks, highlightOnCanvas, popOut, setMarks } from '../lib/canvas/popout';
  import HighlightNote from './HighlightNote.svelte';
  import SelectionActions from './SelectionActions.svelte';
  import { setPlace } from '../lib/places.svelte';

  /**
   * A PDF's pages in a column over the canvas, opened from a page on its card
   * at the size the camera flew in to. Scroll to read on; Esc, a click beside
   * the pages or pinching out at the starting size goes back to the card.
   * The zoom buttons, + and −, or pinching zoom the pages in the reader.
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

  /** Zoom in the reader, from the size the pages opened at (1) up to MAX_SCALE. */
  const MAX_SCALE = 4;
  let scale = $state(1);
  /** The pages' width now. They're redrawn sharp for it a beat after the zoom settles. */
  const pageWidth = $derived(Math.round(width * scale));
  const pageHeight = $derived(pdf ? pageWidth * pdf.aspect : 0);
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

  /** The save this PDF is, for its highlights, making new ones and keeping your place. */
  const saveUri = $derived.by(() => {
    const n = findNode(nodeId);
    return n && isRef(n.content) ? n.content.uri : null;
  });
  const save = $derived.by(() => {
    const r = saveUri ? resolved(saveUri) : null;
    return r?.state === 'ok' && r.view.type === 'save' ? r.view.save : null;
  });

  // Your Skyreader and Margin highlights on this save, drawn on the pages' text as each page's text is laid out.
  const highlights = $derived.by(() => {
    if (!save) return [];
    return articleHighlights(
      save.url,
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
        CSS.highlights.set('canvas-passage', new Highlight(range));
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
  /** A note being written in the open control: scrolling leaves it open. */
  let noteOpen = false;
  const popPlaced = $derived(pop ? !!highlightOnCanvas(pop.h) : false);

  function onPagesClick(e: MouseEvent) {
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    const hit = found.find((f) => [...f.range.getClientRects()].some((b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom));
    const box = wrap?.getBoundingClientRect();
    pop = hit && box ? { ...hit, x: e.clientX - box.left, y: e.clientY - box.top } : null;
  }

  /** Put the highlight on the canvas beside the card, level with its page on the card, and keep reading. */
  function popOutHere(p: NonNullable<typeof pop>) {
    const pageEl = p.range.startContainer.parentElement?.closest('.page');
    const pb = pageEl?.getBoundingClientRect();
    const at = pb ? (p.range.getBoundingClientRect().top - pb.top) / pb.height : 0;
    popOut(nodeId, p.h, cardOffset(nodeId, p.page, at));
  }

  /** It's on the canvas already: go back out there and to it. */
  async function showOnCanvas(p: NonNullable<typeof pop>) {
    pop = null;
    closing = true;
    await exitPdf();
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
    // The camera takes over from the page at the size it opened at.
    zoomTo(1);
    closing = true;
    void closeReader(current());
  }

  let column: HTMLDivElement | undefined = $state();
  let lastZoom = 0;

  /**
   * Zoom the pages about a point on screen (the middle by default), keeping
   * what's under it in place.
   */
  function zoomTo(next: number, at?: { x: number; y: number }) {
    next = Math.min(MAX_SCALE, Math.max(1, next));
    if (!scroller || !column || Math.abs(next - scale) < 1e-3) return;
    lastZoom = performance.now();
    pop = null;
    const box = scroller.getBoundingClientRect();
    const sx = (at?.x ?? box.left + box.width / 2) - box.left;
    const sy = (at?.y ?? box.top + box.height / 2) - box.top;
    const fx = (scroller.scrollLeft + sx - column.offsetLeft) / column.offsetWidth;
    const fy = (scroller.scrollTop + sy - column.offsetTop) / column.offsetHeight;
    scale = next;
    // Laid out at the new size now, so the next wheel event starts from where this one left things.
    flushSync();
    scroller.scrollLeft = column.offsetLeft + fx * column.offsetWidth - sx;
    scroller.scrollTop = column.offsetTop + fy * column.offsetHeight - sy;
  }
  const STEP = 1.25;

  function onKey(e: KeyboardEvent) {
    // The canvas's keys would act on cards out of sight.
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '=' || e.key === '+') zoomTo(scale * STEP);
    else if (e.key === '-') zoomTo(scale / STEP);
    else if (e.key === '0') zoomTo(1);
    else return;
    e.preventDefault();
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
      // A note being written takes its own Esc.
      if (e.key !== 'Escape' || (e.target as Element | null)?.closest?.('textarea, input')) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  /**
   * The wheel stays here: it scrolls the pages, and pinching or ⌘/Ctrl-scrolling
   * zooms them. Pinching out at the starting size goes back to the card, unless
   * it's the tail of a pinch that just zoomed down to it.
   */
  function wheel(el: HTMLElement) {
    const onWheel = (e: WheelEvent) => {
      e.stopPropagation();
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (scale <= 1 && e.deltaY > 0) {
        if (e.deltaY > 4 && performance.now() - lastZoom > 300) close();
        return;
      }
      zoomTo(scale * wheelZoomFactor(e), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }

  /** Two fingers zoom the pages as the wheel does. Pinched in from the starting size, they go back to the card. */
  let pinched = { from: 1, to: 1 };
  const followPinch = pinch({
    start: () => (pinched = { from: scale, to: scale }),
    move: (s) => {
      if (closing || !scroller) return;
      pinched.to *= s.factor;
      if (pinched.from <= 1 && pinched.to < 0.8) return close();
      // Not held at the limits, so fingers that go past one and come back pick up where they left it.
      zoomTo(pinched.to, { x: s.x, y: s.y });
      scroller.scrollLeft -= s.dx;
      scroller.scrollTop -= s.dy;
    },
  });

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
      const dpr = devicePixelRatio || 1;
      let cancel: (() => void) | null = null;
      let near = false;
      let drawnAt = 0;
      let wait = 0;
      let stopPage = () => {};
      /** The text as pdf.js laid it out, at page width `w`: zooming scales these rather than laying it out again. */
      let laid: { w: number; scale: number; left: number; top: number } | null = null;
      const fitText = (w: number) => {
        if (!laid) return;
        const k = w / laid.w;
        text.style.setProperty('--total-scale-factor', String(laid.scale * k));
        text.style.left = `${laid.left * k}px`;
        text.style.top = `${laid.top * k}px`;
      };
      const paint = () => {
        stopPage();
        drawnAt = bitmapWidth(pageWidth, dpr, p.aspect);
        stopPage = drawPage(p, n, canvas, pageWidth, dpr);
      };
      const start = () => {
        paint();
        const w = pageWidth;
        const stopText = drawText(p, n, text, w, w * p.aspect, () => {
          laid = {
            w,
            scale: Number(text.style.getPropertyValue('--total-scale-factor')) || 1,
            left: parseFloat(text.style.left) || 0,
            top: parseFloat(text.style.top) || 0,
          };
          fitText(pageWidth);
          textDrawn(n, text);
        });
        cancel = () => {
          stopPage();
          stopText();
          laid = null;
          textGone(n);
        };
      };
      const io = new IntersectionObserver(
        (entries) => {
          near = entries.some((e) => e.isIntersecting);
          if (near && !cancel) start();
          else if (!near && cancel) {
            clearTimeout(wait);
            cancel();
            cancel = null;
            drawnAt = 0;
            canvas.width = canvas.height = 0;
          }
        },
        { root: scroller, rootMargin: '150% 0px' },
      );
      io.observe(el);
      // Zooming moves the text at once and stretches the picture, which is redrawn sharp once the zoom settles.
      const stop = $effect.root(() => {
        $effect(() => {
          const w = pageWidth;
          fitText(w);
          clearTimeout(wait);
          if (!near || !cancel || bitmapWidth(w, dpr, p.aspect) === drawnAt) return;
          wait = window.setTimeout(paint, 200);
        });
      });
      return () => {
        stop();
        clearTimeout(wait);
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
  $effect(() => () => CSS.highlights?.delete('canvas-passage'));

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
  {@attach followPinch}
  onpointerdown={(e) => e.stopPropagation()}
  onkeydown={onKey}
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
    onscroll={() => {
      if (!noteOpen) pop = null;
      if (saveUri && pdf) setPlace(saveUri, { page: current() });
    }}
    onpointerdown={(e) => (e.target as Element).closest?.('.textLayer')?.classList.add('selecting')}
    onclick={onBackdropClick}
  >
    {#if pdf}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="column" bind:this={column} style:width="{pageWidth}px" style:gap="{GAP}px" data-node={nodeId} onclick={onPagesClick}>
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
    {@const now = highlights.find((h) => h.uri === p.h.uri) ?? p.h}
    <div class="mark-pop" role="dialog" aria-label="Highlight" style:left="{p.x}px" style:top="{p.y + 14}px">
      <div class="pop-note"><HighlightNote uri={now.uri} comment={now.comment} onediting={(on) => (noteOpen = on)} /></div>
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
  <SelectionActions container={column} url={save?.url} title={save?.title} selectorFor={textLayerSelector} ondone={() => scroller?.focus({ preventScroll: true })} />
  <button class="close" onclick={close}>Done</button>
  <!-- Clicks here leave the keys with the pages, so they still scroll, and + and − stay the reader's. -->
  <div class="island zoom-bar" role="toolbar" tabindex="-1" aria-label="Zoom" onmousedown={(e) => e.preventDefault()}>
    <button class="icon-btn" onclick={() => zoomTo(scale / STEP)} disabled={scale <= 1} aria-label="Zoom out" title="Zoom out (−)"><Icon name="minus" size={16} /></button>
    <button class="icon-btn pct" onclick={() => zoomTo(1)} title="Back to the page's size (0)">{Math.round(scale * 100)}%</button>
    <button class="icon-btn" onclick={() => zoomTo(scale * STEP)} disabled={scale >= MAX_SCALE} aria-label="Zoom in" title="Zoom in (+)"><Icon name="plus" size={16} /></button>
  </div>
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
    overflow: auto;
    overscroll-behavior: contain;
    touch-action: pan-x pan-y;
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
    background: rgb(0 102 204 / 0.28);
    color: transparent;
  }
  .page :global(.textLayer span::highlight(canvas-mark)),
  .page :global(.textLayer span::highlight(canvas-mark-note)) {
    background: rgba(255, 220, 80, 0.45);
    color: transparent;
  }
  .page :global(.textLayer span::highlight(canvas-mark-note)) {
    text-decoration: underline dotted rgba(180, 130, 0, 0.9);
    text-underline-offset: 3px;
  }
  .page :global(.textLayer span::highlight(canvas-passage)) {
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
  .pop-note {
    font-size: 13px;
    color: var(--ink);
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
  .zoom-bar {
    position: absolute;
    right: calc(var(--inset-right) + 12px);
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 4px;
  }
  .zoom-bar .icon-btn {
    min-width: 30px;
    height: 30px;
    padding: 0 6px;
  }
  .pct {
    min-width: 52px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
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
