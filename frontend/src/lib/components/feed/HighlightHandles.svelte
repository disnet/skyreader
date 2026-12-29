<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { createEndDrag, type EndDrag, type Side } from '$lib/utils/endDrag';

  /**
   * Grab handles on the highlight the reader has tapped: a knob at each end of
   * the passage that re-bounds it by direct manipulation.
   *
   * This replaces an "Adjust highlight" button that re-selected the passage and
   * handed the reader back to the browser's own selection handles. That mode was
   * invisible, easy to fall out of, and on desktop it had no handles at all —
   * the reader had to re-drag the whole passage from scratch. Handles are the
   * affordance people already know from every text field, and they belong to the
   * highlight rather than to a mode.
   *
   * Nothing in the article is mutated while a handle is being dragged: the
   * highlight's own marks are dimmed in place with an inline style and the new
   * bounds are painted as an overlay. That keeps every DOM position the drag
   * depends on — the pivot boundary, the caret hit-testing — valid for the whole
   * gesture. The real marks are only re-drawn once, from the committed range.
   */

  interface Props {
    /** The highlight wearing the handles. */
    highlightId: string;
    /** The article body the highlight lives in. */
    contentEl: () => HTMLElement | undefined;
    /** New bounds, on release. Called with a live range inside `contentEl`. */
    onAdjust: (range: Range) => void;
  }

  let { highlightId, contentEl, onAdjust }: Props = $props();

  /** A handle's vertical bar: the line box edge the boundary sits on. */
  interface Band {
    x: number;
    top: number;
    height: number;
  }
  interface Box {
    left: number;
    top: number;
    width: number;
    height: number;
  }

  let startBand = $state<Band | null>(null);
  let endBand = $state<Band | null>(null);
  // The dragged bounds, painted while a handle is held. Empty at rest, when the
  // marks in the article are showing the highlight themselves.
  let previewBoxes = $state<Box[]>([]);
  let adjusting = $state<Side | null>(null);

  let drag: EndDrag | null = null;
  // Where the finger sat relative to the boundary when it grabbed the knob, so
  // the boundary tracks the same spot under the finger instead of jumping to it.
  let grabDx = 0;
  let grabDy = 0;
  // A finger hides the words under it, so the end keeps that offset throughout. A
  // mouse or pen shows exactly where it points: once it has left the line it grabbed
  // the knob on, the end goes to the word under it. Until then the offset holds, or
  // sliding a knob sideways would jump to the line it hangs over.
  const AIM_AFTER = 8;
  let grabY = 0;
  let aiming = false;
  let viaPointer = false;
  let dimmed: HTMLElement[] = [];
  let frame: number | null = null;

  function marks(): HTMLElement[] {
    const el = contentEl();
    if (!el) return [];
    return Array.from(
      el.querySelectorAll<HTMLElement>(
        `mark.highlight[data-highlight-id="${CSS.escape(highlightId)}"]`
      )
    );
  }

  /** The page window in paged reading — nothing outside it is on screen. */
  function pageRect(): DOMRect | null {
    const viewport = contentEl()?.closest('.paged-viewport, .reader-overlay.grounded');
    return viewport ? viewport.getBoundingClientRect() : null;
  }

  function onPage(rect: DOMRect, page: DOMRect | null): boolean {
    if (!page) return true;
    return (
      rect.right > page.left &&
      rect.left < page.right &&
      rect.bottom > page.top &&
      rect.top < page.bottom
    );
  }

  /** Line boxes of what the handles currently bracket: the drag, or the marks. */
  function bracketedRects(): DOMRect[] {
    const rects: DOMRect[] = [];
    const source = drag
      ? drag.range.getClientRects()
      : marks().flatMap((mark) => Array.from(mark.getClientRects()));
    for (const rect of source) if (rect.width > 0 || rect.height > 0) rects.push(rect);
    return rects;
  }

  function sameBand(a: Band | null, b: Band | null): boolean {
    if (!a || !b) return a === b;
    return (
      Math.abs(a.x - b.x) < 0.5 &&
      Math.abs(a.top - b.top) < 0.5 &&
      Math.abs(a.height - b.height) < 0.5
    );
  }

  function sameBoxes(a: Box[], b: Box[]): boolean {
    if (a.length !== b.length) return false;
    return a.every(
      (box, i) =>
        Math.abs(box.left - b[i].left) < 0.5 &&
        Math.abs(box.top - b[i].top) < 0.5 &&
        Math.abs(box.width - b[i].width) < 0.5 &&
        Math.abs(box.height - b[i].height) < 0.5
    );
  }

  /**
   * Re-read the geometry. Runs every frame while the handles are up: the text
   * under them moves for reasons that emit no event we could listen for — a page
   * turn animates a transform, a font-size change reflows, a commit replaces the
   * marks outright — and a handle parked at a stale spot is worse than none.
   */
  function measure() {
    const rects = bracketedRects();
    const page = pageRect();
    if (!rects.length) {
      if (startBand) startBand = null;
      if (endBand) endBand = null;
      if (previewBoxes.length) previewBoxes = [];
      return;
    }
    const first = rects[0];
    const last = rects[rects.length - 1];
    // A handle is only drawn when its own end of the passage is on the page the
    // reader is looking at; the other end may be pages away.
    const nextStart = onPage(first, page)
      ? { x: first.left, top: first.top, height: first.height }
      : null;
    const nextEnd = onPage(last, page)
      ? { x: last.right, top: last.top, height: last.height }
      : null;
    if (!sameBand(startBand, nextStart)) startBand = nextStart;
    if (!sameBand(endBand, nextEnd)) endBand = nextEnd;

    const boxes = adjusting
      ? rects
          .filter((rect) => onPage(rect, page))
          .map((rect) => ({
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          }))
      : [];
    if (!sameBoxes(previewBoxes, boxes)) previewBoxes = boxes;
  }

  function tick() {
    measure();
    frame = requestAnimationFrame(tick);
  }

  // --- Adjusting ---

  function dimMarks() {
    dimmed = marks();
    // Inline, not a class: the marks' own background is set by each reader's
    // scoped stylesheet, and an inline value wins that without either side
    // having to know about the other.
    for (const mark of dimmed) mark.style.backgroundColor = 'transparent';
  }

  function restoreMarks() {
    for (const mark of dimmed) mark.style.backgroundColor = '';
    dimmed = [];
  }

  /** Take hold of one end, unless one is held already. */
  function begin(side: Side): EndDrag | null {
    const container = contentEl();
    if (!drag && container) {
      drag = createEndDrag(marks(), side, container);
      if (!drag) return null;
      adjusting = side;
      dimMarks();
    }
    return drag;
  }

  function handlePointerDown(e: PointerEvent, side: Side) {
    if (!begin(side)) return;
    e.preventDefault();
    e.stopPropagation();
    viaPointer = true;
    const band = side === 'start' ? startBand : endBand;
    grabDx = band ? e.clientX - band.x : 0;
    grabDy = band ? e.clientY - (band.top + band.height / 2) : 0;
    grabY = e.clientY;
    aiming = false;
    // A live text selection under the handles would both fight the drag and
    // leave the reader a "highlight this" toolbar for text they didn't select.
    window.getSelection()?.removeAllRanges();
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'grabbing';
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Capture is a nicety; the window listeners below carry the drag anyway.
    }
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', commit);
    window.addEventListener('pointercancel', cancel);
    measure();
  }

  function handlePointerMove(e: PointerEvent) {
    if (!drag) return;
    e.preventDefault();
    if (e.pointerType !== 'touch' && Math.abs(e.clientY - grabY) > AIM_AFTER) aiming = true;
    if (aiming) drag.moveTo(e.clientX, e.clientY);
    else drag.moveTo(e.clientX - grabDx, e.clientY - grabDy);
  }

  function handleKeydown(e: KeyboardEvent, side: Side) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const held = begin(side);
      if (!held) return;
      e.preventDefault();
      e.stopPropagation();
      held.step(e.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      if (!adjusting) return;
      e.preventDefault();
      e.stopPropagation();
      commit();
      return;
    }
    if (e.key === 'Escape' && adjusting) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }

  /** Keyboard adjustments are open-ended; leaving the handle settles them. */
  function handleBlur() {
    if (adjusting && !viaPointer) commit();
  }

  function stop() {
    adjusting = null;
    drag = null;
    viaPointer = false;
    restoreMarks();
    previewBoxes = [];
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    window.removeEventListener('pointermove', handlePointerMove);
    window.removeEventListener('pointerup', commit);
    window.removeEventListener('pointercancel', cancel);
  }

  function commit() {
    const adjusted = drag?.range;
    stop();
    // Hand back the marks before the new bounds land, so the article is never
    // showing a dimmed highlight and a fresh one at the same time.
    if (adjusted) onAdjust(adjusted);
  }

  function cancel() {
    stop();
  }

  // A different highlight means a different passage; drop anything half-dragged.
  $effect(() => {
    void highlightId;
    untrack(() => {
      if (adjusting) stop();
    });
  });

  // The handles render outside the reader overlay, which is where touches are
  // normally kept from bubbling to PullToRefresh (see SavedReader). Without
  // this, dragging the end knob down reads as a pull and refreshes the feed.
  // Native listeners, not ontouch* attributes: Svelte delegates those to the
  // root, after PullToRefresh's wrapper has already seen the event.
  let layerEl: HTMLDivElement | undefined;
  const stopTouch = (e: TouchEvent) => e.stopPropagation();
  const touchEvents = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;

  onMount(() => {
    measure();
    frame = requestAnimationFrame(tick);
    for (const type of touchEvents) {
      layerEl?.addEventListener(type, stopTouch, { passive: true });
    }
    return () => {
      for (const type of touchEvents) layerEl?.removeEventListener(type, stopTouch);
    };
  });

  onDestroy(() => {
    if (frame !== null) cancelAnimationFrame(frame);
    stop();
  });
</script>

<div class="highlight-handles" class:adjusting={!!adjusting} bind:this={layerEl}>
  {#each previewBoxes as box, i (i)}
    <div
      class="preview"
      style="left: {box.left}px; top: {box.top}px; width: {box.width}px; height: {box.height}px"
    ></div>
  {/each}

  {#if startBand}
    <div
      class="handle start"
      class:active={adjusting === 'start'}
      style="left: {startBand.x}px; top: {startBand.top}px; height: {startBand.height}px"
    >
      <span class="stem"></span>
      <button
        class="knob"
        type="button"
        aria-label="Adjust where the highlight starts"
        onpointerdown={(e) => handlePointerDown(e, 'start')}
        onkeydown={(e) => handleKeydown(e, 'start')}
        onblur={handleBlur}
      ></button>
    </div>
  {/if}

  {#if endBand}
    <div
      class="handle end"
      class:active={adjusting === 'end'}
      style="left: {endBand.x}px; top: {endBand.top}px; height: {endBand.height}px"
    >
      <span class="stem"></span>
      <button
        class="knob"
        type="button"
        aria-label="Adjust where the highlight ends"
        onpointerdown={(e) => handlePointerDown(e, 'end')}
        onkeydown={(e) => handleKeydown(e, 'end')}
        onblur={handleBlur}
      ></button>
    </div>
  {/if}
</div>

<style>
  /* A pass-through layer: only the knobs themselves take the pointer, so the
     article underneath stays readable, scrollable and hit-testable — the drag
     asks the document what character is under the finger, and a live overlay
     would answer for it. */
  .highlight-handles {
    position: fixed;
    inset: 0;
    z-index: 198;
    pointer-events: none;
  }

  .preview {
    position: fixed;
    background-color: color-mix(in srgb, #f5c518 32%, transparent);
    border-radius: 1px;
  }

  .handle {
    position: fixed;
    width: 2px;
  }

  .stem {
    position: absolute;
    inset: 0;
    border-radius: 1px;
    background: var(--color-primary);
  }

  .knob {
    position: absolute;
    left: 50%;
    /* Generous, invisible target around a small dot: the dot has to stay out of
       the way of the words it brackets, the target has to survive a fingertip.
       The height is what the highlight's toolbar has to clear (see the `gap` in
       HighlightPopover) — grow it and the toolbar starts eating the press. */
    width: 2.25rem;
    height: 1.875rem;
    margin-left: -1.125rem;
    padding: 0;
    border: 0;
    background: none;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: auto;
    /* The knob owns the whole gesture: no panning, no long-press selection or
       callout underneath it. */
    touch-action: none;
    user-select: none;
    -webkit-touch-callout: none;
    cursor: grab;
  }

  .knob::before {
    content: '';
    width: 0.8125rem;
    height: 0.8125rem;
    border-radius: 50%;
    background: var(--color-primary);
    /* Floating tier — the knob sits above the page it's dragging across. */
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    transition: transform 0.12s ease;
  }

  .knob:focus-visible {
    outline: none;
  }

  .knob:focus-visible::before {
    box-shadow:
      0 1px 3px rgba(0, 0, 0, 0.25),
      0 0 0 3px rgba(0, 102, 204, 0.28);
  }

  .active .knob::before,
  .knob:active::before {
    transform: scale(1.25);
  }

  /* Out of the way of the hit test while an end is dragged: a mouse points at the
     words themselves, and a knob over them would answer instead. */
  .adjusting .knob {
    pointer-events: none;
  }

  /* The knobs sit just off the ends of the passage — start above the first
     line, end below the last — so neither covers the words it brackets. Each
     target reaches 6px into the line and 24px away from it. */
  .start .knob {
    bottom: calc(100% - 6px);
  }

  .end .knob {
    top: calc(100% - 6px);
  }

  @media (prefers-reduced-motion: reduce) {
    .knob::before {
      transition: none;
    }
  }
</style>
