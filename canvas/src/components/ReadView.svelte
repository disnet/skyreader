<script lang="ts">
  import Icon from './Icon.svelte';
  import ReadingSettings from './ReadingSettings.svelte';
  import SelectionActions from './SelectionActions.svelte';
  import HighlightNote from './HighlightNote.svelte';
  import { canEditNote } from '../lib/highlighting.svelte';
  import { findNode } from '../lib/canvas/store.svelte';
  import { isRef } from '../lib/canvas/model';
  import { resolved, saveText } from '../lib/canvas/resolve.svelte';
  import { readerFragment } from '../lib/sources/readerHtml';
  import { articleHighlights, highlightAt, locateHighlights, type ArticleHighlight, type FoundHighlight } from '../lib/sources/articleHighlights';
  import { clearMarks, setMarks } from '../lib/canvas/popout';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { closeRead, readView } from '../lib/readView.svelte';
  import { reading } from '../lib/reading.svelte';
  import { getPlace, movedPlace, setPlace } from '../lib/places.svelte';
  import { createPaginator } from '../../../shared/reader/paginator';
  import { firstVisibleTextPoint, settledViewportRect } from '../../../shared/reader/paginatedSelection';

  /**
   * A save's text over the whole window, a page at a time, in the reading font
   * and size. Turn with the arrow keys, Page Up/Down or Space, the buttons at
   * the sides, a swipe or a scroll; Esc or × goes back to the canvas. Select
   * text to highlight it or add a note, as on the card.
   */
  const nodeId = $derived(readView.current?.nodeId ?? '');
  const node = $derived(findNode(nodeId));
  const uri = $derived(node && isRef(node.content) ? node.content.uri : null);
  const r = $derived(uri ? resolved(uri) : null);
  const save = $derived(r?.state === 'ok' && r.view.type === 'save' ? r.view.save : null);
  const t = $derived(uri && save ? saveText(uri) : null);

  // The card went away (undo, a shared canvas's change): nothing left to read.
  $effect(() => {
    if (!node) closeRead();
  });

  let root: HTMLDivElement | undefined = $state();
  let flow: HTMLDivElement | undefined = $state();
  let pageEl: HTMLDivElement | undefined = $state();
  let page = $state(0);
  let pages = $state(1);
  let settingsOpen = $state(false);

  $effect(() => {
    root?.focus({ preventScroll: true });
  });

  // Until you turn a page, the view stays where it opened: where you were in this save (this browser only).
  let turned = false;

  const pager = createPaginator({
    getViewportEl: () => pageEl,
    getContentEl: () => flow,
    onPageChange(p, n) {
      page = p;
      pages = n;
      if (!turned && uri) pager.goToPage(Math.round((getPlace(uri)?.at ?? 0) * (n - 1)), { instant: true });
    },
  });
  const go = (n: number) => {
    // Still loading: nothing to turn, and your place is yet to be restored.
    if (!pager.pageStride) return;
    turned = true;
    pager.goToPage(n);
    holdPage();
  };

  $effect(() => {
    if (!pageEl || !flow) return;
    const detach = pager.attach();
    // A web font (Literata) arrives after the first count and reflows the text.
    document.fonts?.addEventListener('loadingdone', pager.recalc);
    return () => {
      detach?.();
      pager.destroy();
      document.fonts?.removeEventListener('loadingdone', pager.recalc);
    };
  });
  $effect(() => {
    void reading.font;
    void reading.size;
    pager.recalc();
  });

  /** Keep the page's first words on the page when the window or the type changes. */
  function holdPage() {
    if (!pageEl || !flow) return;
    const shown = settledViewportRect(pageEl.getBoundingClientRect(), flow.getBoundingClientRect(), pager.currentPage, pager.pageStride);
    const first = firstVisibleTextPoint(flow, shown);
    if (!first) return;
    const { node, offset } = first;
    const letter = document.createRange();
    letter.setStart(node, offset - 1);
    letter.setEnd(node, offset);
    const words = {
      get isConnected() {
        return node.isConnected;
      },
      getBoundingClientRect: () => letter.getBoundingClientRect(),
    };
    if (pager.pageOfElement(words) === pager.currentPage) pager.pin(words);
  }

  function onPageScroll() {
    const el = pageEl;
    if (!el || !el.scrollLeft) return;
    // A focused link: the page it's on. Otherwise (a find match), what the browser brought to the middle.
    const focused = document.activeElement;
    const to =
      flow && focused && flow.contains(focused)
        ? pager.pageOfElement(focused)
        : Math.floor((pager.currentPage * pager.pageStride + el.scrollLeft + el.clientWidth / 2) / pager.pageStride);
    el.scrollLeft = 0;
    go(to);
  }

  // Keep your place as you turn, and hand it to the card when you close.
  $effect(() => {
    const p = page;
    const n = pages;
    if (!turned || !uri) return;
    setPlace(uri, { at: n > 1 ? p / (n - 1) : 0 });
  });
  $effect(() => {
    const u = uri;
    return () => {
      if (u) movedPlace(u);
    };
  });

  // Your Skyreader and Margin highlights on this save, drawn in the text.
  const marks = $derived(
    t?.state === 'ok' && save ? articleHighlights(save.url, library.highlights.map((h) => ({ uri: h.uri, note: h.value })), library.margin) : [],
  );
  $effect(() => {
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });
  let found = $state.raw<FoundHighlight[]>([]);
  const MARK_KEY = 'read-view';
  $effect(() => {
    const el = flow;
    const list = marks;
    if (!el || !list.length || t?.state !== 'ok') {
      found = [];
      clearMarks(MARK_KEY);
      return;
    }
    const frame = requestAnimationFrame(() => {
      found = locateHighlights(el, list);
      setMarks(
        MARK_KEY,
        found.filter((f) => !f.h.comment).map((f) => f.range),
        found.filter((f) => f.h.comment).map((f) => f.range),
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      clearMarks(MARK_KEY);
    };
  });

  // A highlight's note, shown when you click the highlight, with a way to add or change your own.
  let shown = $state<{ h: ArticleHighlight; left: number; top: number } | null>(null);
  function onTextClick(e: MouseEvent) {
    if ((e.target as Element).closest?.('a')) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    const hit = highlightAt(found, e.clientX, e.clientY);
    shown = hit && (hit.h.comment || canEditNote(hit.h.uri)) ? { h: hit.h, left: Math.min(e.clientX, innerWidth - 300), top: e.clientY + 14 } : null;
  }

  // Turning the page puts away what pointed into the old one, unless a note is being written there.
  let noteOpen = false;
  $effect(() => {
    void page;
    if (!noteOpen) shown = null;
  });

  function onKey(e: KeyboardEvent) {
    const typing = (e.target as HTMLElement).closest?.('textarea, input');
    if (e.key === 'Escape') {
      e.preventDefault();
      if (settingsOpen) settingsOpen = false;
      else if (shown) shown = null;
      else closeRead();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    // Space and Enter press a focused button rather than turn the page.
    if (e.key === ' ' && (e.target as HTMLElement).closest?.('button, a')) return;
    if (['ArrowRight', 'PageDown', 'ArrowDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) go(page + 1);
    else if (['ArrowLeft', 'PageUp', 'ArrowUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) go(page - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(pages - 1);
    else return;
    e.preventDefault();
  }

  // A scroll turns one page per gesture, however long the gesture's momentum runs.
  let wheelSum = 0;
  let wheelTurned = false;
  let wheelIdle: ReturnType<typeof setTimeout> | undefined;
  function onWheel(e: WheelEvent) {
    if ((e.target as Element).closest?.('.read-settings')) return;
    e.preventDefault();
    clearTimeout(wheelIdle);
    wheelIdle = setTimeout(() => {
      wheelSum = 0;
      wheelTurned = false;
    }, 200);
    if (wheelTurned) return;
    wheelSum += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(wheelSum) < 40) return;
    go(page + Math.sign(wheelSum));
    wheelTurned = true;
  }

  // On a touch screen the page follows a sideways finger, and turns or springs back when it lifts.
  let swipe: { x: number; y: number; lastX: number; lastAt: number; speed: number; dragging: boolean } | null = null;
  function onPointerDown(e: PointerEvent) {
    // A second finger ends a turn in progress.
    endSwipe(0, 0);
    if (e.pointerType !== 'touch' || !e.isPrimary || !pager.pageStride) return;
    swipe = { x: e.clientX, y: e.clientY, lastX: e.clientX, lastAt: e.timeStamp, speed: 0, dragging: false };
  }
  function onPointerMove(e: PointerEvent) {
    if (!swipe || !e.isPrimary) return;
    const dx = e.clientX - swipe.x;
    if (!swipe.dragging) {
      const dy = e.clientY - swipe.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      // Up or down, or with text selected: not a turn.
      if (Math.abs(dx) <= Math.abs(dy) || getSelection()?.isCollapsed === false) {
        swipe = null;
        return;
      }
      swipe.dragging = true;
      turned = true;
      pager.startDrag();
    }
    pager.updateDrag(dx);
    if (e.timeStamp > swipe.lastAt) swipe.speed = (e.clientX - swipe.lastX) / (e.timeStamp - swipe.lastAt);
    swipe.lastX = e.clientX;
    swipe.lastAt = e.timeStamp;
  }
  function onPointerUp(e: PointerEvent) {
    if (!swipe || !e.isPrimary) return;
    // A finger that stopped before it lifted wasn't flicking.
    endSwipe(e.clientX - swipe.x, e.timeStamp - swipe.lastAt > 100 ? 0 : swipe.speed);
  }
  function endSwipe(dx: number, speed: number) {
    const dragging = swipe?.dragging;
    swipe = null;
    if (!dragging) return;
    pager.endDrag(dx, speed);
    holdPage();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="read" bind:this={root} role="dialog" aria-modal="true" aria-label={save?.title || 'Read'} tabindex="-1" onkeydown={onKey}>
  <header class="bar">
    <div class="title">
      {#if save?.url}
        <a href={save.url} target="_blank" rel="noreferrer">{save.title || save.url}</a>
      {:else}
        <span>{save?.title || 'Untitled'}</span>
      {/if}
    </div>
    <div class="tools">
      <div class="settings-host">
        <button class="icon-btn" class:on={settingsOpen} aria-expanded={settingsOpen} aria-label="Text settings" onclick={() => (settingsOpen = !settingsOpen)}>
          <span class="aa">Aa</span>
        </button>
        {#if settingsOpen}
          <div class="read-settings island"><ReadingSettings /></div>
        {/if}
      </div>
      <button class="icon-btn" aria-label="Close" onclick={closeRead}><Icon name="close" /></button>
    </div>
  </header>

  <div class="body">
    <button class="turn prev" aria-label="Previous page" disabled={page === 0} onclick={() => go(page - 1)}>‹</button>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="pager"
      onwheel={onWheel}
      onpointerdown={onPointerDown}
      onpointermove={onPointerMove}
      onpointerup={onPointerUp}
      onpointercancel={() => endSwipe(0, 0)}
      onclick={onTextClick}
      role="document"
    >
      {#if t?.state === 'ok'}
        <!-- Only this page shows: the flow's other pages run on past its edges. A browser that
             scrolls it to show a focused link or a find match turns to that page instead. -->
        <div class="page" bind:this={pageEl} onscroll={onPageScroll}>
        <div class="flow" bind:this={flow}>
          <div class="head">
            <h1>{save?.title || 'Untitled'}</h1>
            {#if save?.author || save?.domain}<p class="byline">{[save.author, save.domain].filter(Boolean).join(' · ')}</p>{/if}
          </div>
          <div class="text" {@attach (el) => el.replaceChildren(readerFragment(t.html))}></div>
        </div>
        </div>
      {:else if t?.state === 'error'}
        <p class="note">Couldn’t load the text ({t.message})</p>
      {:else}
        <p class="note">Loading text…</p>
      {/if}
    </div>
    <button class="turn next" aria-label="Next page" disabled={page >= pages - 1} onclick={() => go(page + 1)}>›</button>
  </div>

  <footer class="foot" aria-live="polite">Page {page + 1} of {pages}</footer>

  {#if shown}
    {@const now = marks.find((m) => m.uri === shown!.h.uri) ?? shown.h}
    <div class="mark-note island" style:left={`${shown.left}px`} style:top={`${shown.top}px`} role="note">
      <HighlightNote uri={now.uri} comment={now.comment} onediting={(on) => (noteOpen = on)} />
      <span class="muted">{now.from === 'margin' ? 'Margin' : 'Skyreader'} highlight</span>
    </div>
  {/if}

  <SelectionActions container={flow} view={pageEl} url={save?.url} title={save?.title} ondone={() => root?.focus({ preventScroll: true })} />
</div>

<style>
  .read {
    position: fixed;
    inset: 0;
    z-index: 900;
    display: grid;
    grid-template-rows: auto 1fr auto;
    background: var(--paper);
    color: var(--ink);
    outline: none;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 12px 8px 20px;
    border-bottom: 1px solid var(--line);
  }
  .title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 14px;
    color: var(--ink-soft);
  }
  .title a {
    color: inherit;
    text-decoration: none;
  }
  .title a:hover {
    text-decoration: underline;
  }
  .tools {
    display: flex;
    gap: 4px;
  }
  .settings-host {
    position: relative;
  }
  .aa {
    font-family: var(--reading-font);
    font-size: 16px;
  }
  .read-settings {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    z-index: 2;
    background: var(--paper);
  }
  .body {
    display: grid;
    grid-template-columns: 56px 1fr 56px;
    min-height: 0;
  }
  .turn.next {
    grid-column: 3;
  }
  .turn {
    border: 0;
    background: none;
    color: var(--muted);
    font-size: 32px;
    cursor: pointer;
  }
  .turn:hover:not(:disabled) {
    color: var(--ink);
    background: var(--hover);
  }
  .turn:disabled {
    opacity: 0.25;
    cursor: default;
  }
  .pager {
    grid-column: 2;
    position: relative;
    overflow: hidden;
    display: flex;
    justify-content: center;
    padding: 32px 0;
    min-width: 0;
    container-type: inline-size;
    /* Sideways swipes are the page's to turn, not the browser's. */
    touch-action: pan-y;
  }
  /* One comfortable column, or a spread of two where both fit. */
  .page {
    width: 100%;
    max-width: 640px;
    overflow: hidden;
  }
  @container (min-width: 900px) {
    .page {
      max-width: 1336px;
    }
  }
  /* The paginator sets the columns. No transition and no `will-change`: see shared/reader/paginator.ts. */
  .flow {
    column-fill: auto;
    font-family: var(--reading-font);
    font-size: var(--reading-size);
    line-height: 1.6;
    overflow-wrap: break-word;
  }
  .head h1 {
    font-size: 1.6em;
    line-height: 1.2;
    margin: 0 0 0.3em;
  }
  .byline {
    margin: 0 0 1.4em;
    color: var(--muted);
    font-family: ui-sans-serif, system-ui, sans-serif;
    font-size: 0.75em;
  }
  .text :global(:is(p, ul, ol, blockquote, pre, figure, table, dl)) {
    margin: 0 0 1em;
  }
  .text :global(:is(h1, h2, h3, h4, h5, h6)) {
    line-height: 1.25;
    margin: 1.2em 0 0.5em;
    break-after: avoid;
  }
  .text :global(h1) {
    font-size: 1.4em;
  }
  .text :global(h2) {
    font-size: 1.25em;
  }
  .text :global(:is(h3, h4, h5, h6)) {
    font-size: 1.1em;
  }
  .text :global(blockquote) {
    padding-left: 1em;
    border-left: 3px solid var(--line-strong);
    color: var(--ink-soft);
  }
  .text :global(pre) {
    white-space: pre-wrap;
    font-size: 0.85em;
  }
  .text :global(a) {
    color: var(--accent);
  }
  .text :global(table) {
    border-collapse: collapse;
    font-size: 0.85em;
  }
  .text :global(:is(td, th)) {
    border: 1px solid var(--line);
    padding: 4px 6px;
  }
  .flow::highlight(canvas-mark),
  .flow::highlight(canvas-mark-note) {
    background: rgba(255, 220, 80, 0.38);
    color: inherit;
  }
  .flow::highlight(canvas-mark-note) {
    text-decoration: underline dotted rgba(180, 130, 0, 0.9);
    text-underline-offset: 3px;
  }
  .note {
    align-self: center;
    color: var(--muted);
  }
  .foot {
    padding: 8px;
    text-align: center;
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .mark-note {
    position: fixed;
    z-index: 3;
    max-width: 300px;
    padding: 10px 12px;
    font-size: 14px;
    background: var(--paper);
  }
  .mark-note :global(.hn-link) {
    margin-right: 8px;
  }
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  @media (max-width: 640px) {
    .body {
      grid-template-columns: 0 1fr 0;
    }
    .turn {
      display: none;
    }
    .pager {
      padding: 20px 16px;
    }
  }
</style>
