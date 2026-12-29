<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '$lib/components/Icon.svelte';
  import { usePagination } from '$lib/hooks/usePagination.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import {
    firstVisibleTextPoint,
    lastVisibleTextPoint,
    selectionFocusRect,
    settledViewportRect,
    takePlacedSelection,
  } from '$lib/utils/paginatedSelection';

  export interface PagedController {
    goToPage: (page: number) => void;
    goToElement: (el: HTMLElement, opts?: { instant?: boolean }) => void;
    next: () => void;
    prev: () => void;
    startDrag: () => void;
    updateDrag: (dx: number) => void;
    endDrag: (dx: number, velocity: number) => void;
    pageOfElement: (el: HTMLElement) => number;
    /** Resolves once the pictures loaded so far have arrived, or after `maxMs`. */
    whenImagesSettled: (maxMs: number) => Promise<void>;
    recalc: () => void;
    readonly currentPage: number;
    readonly totalPages: number;
    /** Horizontal distance between two consecutive pages (px). */
    readonly pageStride: number;
    /** How far a vertical turn has the flow drawn off its resting height (px). */
    readonly offsetY: number;
    /** Columns per page: 1, or 2 for a spread. */
    readonly columns: number;
  }

  let {
    children,
    // Extra bottom padding (px) so the paged column + nav clear any fixed chrome
    // the host floats over the bottom (e.g. the mobile reader bar).
    bottomInset = 0,
    // Raise the page buttons by this much (px) without reflowing the text, while
    // the host has something over the bottom edge for the moment.
    navLift = 0,
    // Read reactively by the paginator so it re-flows when the content changes.
    deps,
    currentPage = $bindable(0),
    totalPages = $bindable(1),
    oncontroller,
    onpagechange,
    overlay,
    sideRoom = $bindable(0),
    concealed = false,
  }: {
    children: Snippet;
    /**
     * Drawn over the page window, outside its clipping, so it can hang into
     * the space beside the spread (the reader's margin notes).
     */
    overlay?: Snippet;
    /** Room (px) between the page window and the nearer edge of the window. */
    sideRoom?: number;
    /**
     * Lay the pages out but don't show them — while the host is still turning
     * to a restored position, so the first page doesn't flash before it.
     */
    concealed?: boolean;
    bottomInset?: number;
    navLift?: number;
    deps?: () => unknown;
    currentPage?: number;
    totalPages?: number;
    oncontroller?: (controller: PagedController) => void;
    onpagechange?: (page: number, total: number) => void;
  } = $props();

  let viewportEl = $state<HTMLElement>();
  let contentEl = $state<HTMLElement>();

  const pagination = usePagination({
    getViewportEl: () => viewportEl,
    getContentEl: () => contentEl,
    deps: () => deps?.(),
    onPageChange: (page, total) => onpagechange?.(page, total),
    // Only a real turn bridges the selection; a re-measure (resize, images, the
    // highlight marks being wrapped) must not extend whatever the reader has
    // selected, nor cancel a pending edge dwell.
    onTurn: (direction) => bridgeSelection(direction),
    isVertical: () => vertical,
  });

  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let edgeArmed = true;
  let lastFocusNode: Node | null = null;
  let lastFocusOffset = -1;
  let lastFocusMoveAt = 0;
  let lastAutoTurnAt = 0;
  // Where the bridge just parked the focus, so the `selectionchange` our own
  // extend fires isn't read back as the reader dragging a handle.
  let bridgedFocus: { node: Node; offset: number } | null = null;

  function selectionInContent(): Selection | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !contentEl) return null;
    return contentEl.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection : null;
  }

  function clearDwell() {
    clearTimeout(dwellTimer);
    dwellTimer = undefined;
  }

  /**
   * The page window as it will be once a turn's slide settles,
   * in the current (possibly mid-animation) rect frame. Measuring the live
   * viewport instead would describe a page that is still sliding: one frame
   * into a 340ms turn the old page is barely 5% gone, so the bridge would
   * decide the focus is still on screen and never fire.
   */
  function settledViewport(): DOMRect | null {
    if (!viewportEl || !contentEl) return null;
    return settledViewportRect(
      viewportEl.getBoundingClientRect(),
      contentEl.getBoundingClientRect(),
      pagination.currentPage,
      pagination.pageStride,
      pagination.offsetY
    );
  }

  function bridgeSelection(direction: number) {
    clearDwell();
    if (!direction) return;
    requestAnimationFrame(() => {
      const selection = selectionInContent();
      const viewport = settledViewport();
      if (!selection || !viewport || !contentEl || !selection.extend) return;
      const focus = selectionFocusRect(selection);
      // Focus already lands on the page being turned to (e.g. a two-column page
      // stepped back by one): nothing to bridge.
      if (focus && focus.right > viewport.left && focus.left < viewport.right) return;
      const point =
        direction > 0
          ? firstVisibleTextPoint(contentEl, viewport)
          : lastVisibleTextPoint(contentEl, viewport);
      if (!point) return;
      // Recorded before the call: a browser that dispatches `selectionchange`
      // synchronously would otherwise see the extend as reader movement.
      bridgedFocus = { node: point.node, offset: point.offset };
      try {
        selection.extend(point.node, point.offset);
      } catch {
        // The point can go stale if the marks are re-wrapped between the walk
        // and the call. The turn still happened; only the extend is lost.
        bridgedFocus = null;
      }
    });
  }

  function handleSelectionChange() {
    const bridged = bridgedFocus ?? takePlacedSelection();
    bridgedFocus = null;
    const selection = selectionInContent();
    if (!selection || !viewportEl) {
      clearDwell();
      edgeArmed = true;
      lastFocusNode = null;
      lastFocusOffset = -1;
      return;
    }
    if (
      bridged &&
      selection.focusNode === bridged.node &&
      selection.focusOffset === bridged.offset
    ) {
      // Our own bridge put the focus here. Adopt it as the baseline without
      // counting it as reader movement, and make the focus leave the edge zone
      // before another auto-turn can arm (otherwise the leading-edge landing
      // spot would immediately dwell the page back).
      lastFocusNode = selection.focusNode;
      lastFocusOffset = selection.focusOffset;
      clearDwell();
      edgeArmed = false;
      return;
    }
    // Node identity, not a positional signature: two text nodes under different
    // parents share an index, and a collision would look like "the focus didn't
    // move" and suppress the dwell for a focus that really did.
    if (selection.focusNode !== lastFocusNode || selection.focusOffset !== lastFocusOffset) {
      lastFocusNode = selection.focusNode;
      lastFocusOffset = selection.focusOffset;
      lastFocusMoveAt = performance.now();
    }
    const rect = selectionFocusRect(selection);
    const viewport = settledViewport();
    if (!rect || !viewport) return;
    const edge = rect.right >= viewport.right - 32 ? 1 : rect.left <= viewport.left + 32 ? -1 : 0;
    if (!edge) {
      clearDwell();
      edgeArmed = true;
      return;
    }
    const now = performance.now();
    if (!edgeArmed || dwellTimer || now - lastFocusMoveAt > 300 || now - lastAutoTurnAt < 700)
      return;
    dwellTimer = setTimeout(() => {
      dwellTimer = undefined;
      if (!selectionInContent()) return;
      edgeArmed = false;
      lastAutoTurnAt = performance.now();
      if (edge > 0) pagination.next();
      else pagination.prev();
    }, 500);
  }

  // Mirror the paginator's state onto the bindable props so host chrome (the
  // reader header / magazine chrome) can show "Page X / N" too.
  $effect(() => {
    currentPage = pagination.currentPage;
    totalPages = pagination.totalPages;
  });

  // Hand the controller to the host once, so it can restore position / drive the
  // active article without re-implementing any of the paging math.
  $effect(() => {
    oncontroller?.(pagination satisfies PagedController);
  });

  let atStart = $derived(pagination.currentPage <= 0);
  let atEnd = $derived(pagination.currentPage >= pagination.totalPages - 1);

  // Touch swipe: a drag along the turning axis turns the page; cross-axis / small
  // drags are ignored so taps and text selection still work. The page follows the
  // finger (physical drag); on release the paginator commits the turn or springs
  // back. We decide the axis after a small movement, then drag until touchend/cancel.
  // The turning axis is the reader's choice: sideways (swipe left = next), or up
  // and down (swipe up = next). The pages still sit side by side, so a vertical
  // drag is handed to the paginator scaled so a swipe the height of the page counts
  // as one page width, as a full sideways one does; the paginator then draws the
  // turn moving up and down rather than sideways.
  // The choice lives in the mobile style sheet, so it only applies where that's
  // reachable (a wide tablet can't switch it back otherwise).
  const AXIS_DECIDE_PX = 8;
  let vertical = $derived(preferences.pageTurnSwipe === 'vertical' && mobileStore.isMobile);
  let touchStartX = 0;
  let touchStartY = 0;
  // The axis this gesture drags along, fixed at touchstart so flipping the setting
  // mid-gesture can't mix the two.
  let touchVertical = false;
  // Viewport px of finger travel → px of page travel, along the turning axis.
  let touchScale = 1;
  // Last position along the turning axis, for the flick velocity.
  let touchLast = 0;
  let touchLastT = 0;
  let touchVelocity = 0;
  let touchDecided = false;
  let dragging = false;

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length !== 1) {
      // A second finger ends a drag in progress: settle back rather than leave
      // the page drawn wherever (and however faded) the first finger left it.
      if (dragging) pagination.endDrag(0, 0);
      dragging = false;
      touchDecided = false;
      return;
    }
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchVertical = vertical;
    const height = viewportEl?.clientHeight ?? 0;
    touchScale = touchVertical && height > 0 ? pagination.pageStride / height : 1;
    touchLast = touchVertical ? touchStartY : touchStartX;
    touchLastT = performance.now();
    touchVelocity = 0;
    touchDecided = false;
    dragging = false;
  }

  function hasActiveSelection(): boolean {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    return !!sel && !sel.isCollapsed && sel.toString().trim().length > 0;
  }

  function onTouchMove(e: TouchEvent) {
    if (e.touches.length !== 1) return;
    const x = e.touches[0].clientX;
    const y = e.touches[0].clientY;
    const dx = x - touchStartX;
    const dy = y - touchStartY;
    // Distance along the turning axis, and across it.
    const along = (touchVertical ? dy : dx) * touchScale;
    const across = touchVertical ? dx : dy;
    if (!touchDecided) {
      if (Math.abs(dx) < AXIS_DECIDE_PX && Math.abs(dy) < AXIS_DECIDE_PX) return;
      touchDecided = true;
      // Intent along the turning axis → drive a physical page drag; across → leave
      // it be. But never hijack the gesture while text is selected (a long-press
      // selects a word on touch): let the native selection handles be dragged instead.
      if (Math.abs(along) > Math.abs(across) && !hasActiveSelection()) {
        dragging = true;
        pagination.startDrag();
      }
    }
    if (!dragging) return;
    // A selection appearing mid-drag (rare) hands the gesture back to the browser.
    if (hasActiveSelection()) {
      dragging = false;
      pagination.endDrag(0, 0); // settle back to the current page
      return;
    }
    if (e.cancelable) e.preventDefault(); // claim the gesture
    pagination.updateDrag(along);
    const pos = touchVertical ? y : x;
    const now = performance.now();
    const dt = now - touchLastT;
    if (dt > 0) touchVelocity = ((pos - touchLast) * touchScale) / dt;
    touchLast = pos;
    touchLastT = now;
  }

  // A touch that never became a page drag is left entirely alone: taps in the
  // reading area belong to the text (selection, links, highlights), not to paging.
  // Swiping and the bottom pager are the page-turn affordances.
  function onTouchEnd(e: TouchEvent) {
    const wasDragging = dragging;
    dragging = false;
    touchDecided = false;
    if (!wasDragging) return;
    const t = e.changedTouches && e.changedTouches[0];
    const end = t ? (touchVertical ? t.clientY : t.clientX) : touchLast;
    pagination.endDrag(
      (end - (touchVertical ? touchStartY : touchStartX)) * touchScale,
      touchVelocity
    );
  }

  // Scroll wheel / trackpad turns pages. One turn per gesture (a short lock keeps
  // a fast wheel or inertial trackpad from skipping several pages at once).
  let wheelLocked = false;
  function onWheel(e: WheelEvent) {
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(delta) < 8) return;
    e.preventDefault();
    if (wheelLocked) return;
    wheelLocked = true;
    if (delta > 0) pagination.next();
    else pagination.prev();
    setTimeout(() => (wheelLocked = false), 420);
  }

  function handleKeydown(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.isContentEditable ||
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT')
    ) {
      return;
    }
    // A menu over the page: its keys are its own.
    if (target?.closest('.share-menu, .style-options, .highlight-popover.share-view')) return;
    // The page is set aside (a phone's, stepped back): these are for what's up.
    if (contentEl?.closest('[inert]')) return;
    let handled = true;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') pagination.next();
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') pagination.prev();
    else if (e.key === ' ') {
      if (e.shiftKey) pagination.prev();
      else pagination.next();
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  $effect(() => {
    document.addEventListener('keydown', handleKeydown, true);
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      clearDwell();
      document.removeEventListener('keydown', handleKeydown, true);
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  });

  $effect(() => {
    const vp = viewportEl;
    if (!vp) return;
    const update = () => {
      const rect = vp.getBoundingClientRect();
      sideRoom = Math.max(0, Math.min(rect.left, window.innerWidth - rect.right));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(vp);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  });

  // Wheel + touch need non-passive listeners to preventDefault, so attach them
  // manually rather than via the (passive-by-default) on* attributes.
  $effect(() => {
    const vp = viewportEl;
    if (!vp) return;
    vp.addEventListener('wheel', onWheel, { passive: false });
    vp.addEventListener('touchstart', onTouchStart, { passive: true });
    vp.addEventListener('touchmove', onTouchMove, { passive: false });
    vp.addEventListener('touchend', onTouchEnd, { passive: true });
    vp.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      vp.removeEventListener('wheel', onWheel);
      vp.removeEventListener('touchstart', onTouchStart);
      vp.removeEventListener('touchmove', onTouchMove);
      vp.removeEventListener('touchend', onTouchEnd);
      vp.removeEventListener('touchcancel', onTouchEnd);
    };
  });
</script>

<div class="paged-root" style:padding-bottom={bottomInset ? `${bottomInset}px` : undefined}>
  <div class="paged-stage" style:visibility={concealed ? 'hidden' : undefined}>
    <div class="paged-viewport" class:swipe-vertical={vertical} bind:this={viewportEl}>
      <div class="paged-content" bind:this={contentEl}>
        {@render children()}
      </div>
    </div>
    {#if overlay}
      <div class="paged-overlay">{@render overlay()}</div>
    {/if}
  </div>

  <div class="paged-nav" style:transform={navLift ? `translateY(${-navLift}px)` : undefined}>
    <button
      class="page-btn"
      onclick={() => pagination.prev()}
      disabled={atStart}
      aria-label="Previous page"
      title="Previous page"
    >
      <Icon name="chevron-left" size={18} />
    </button>
    <span class="paged-count" aria-live="polite"
      >Page {pagination.currentPage + 1} of {pagination.totalPages}</span
    >
    <button
      class="page-btn"
      onclick={() => pagination.next()}
      disabled={atEnd}
      aria-label="Next page"
      title="Next page"
    >
      <Icon name="chevron-right" size={18} />
    </button>
  </div>
</div>

<style>
  .paged-root {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 0.5rem clamp(1rem, 4vw, 3rem) 0;
    box-sizing: border-box;
  }

  .paged-stage {
    position: relative;
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .paged-viewport {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    /* Let JS own horizontal swipes (no browser back-gesture hijack); vertical is
       free but nothing scrolls here. */
    touch-action: pan-y;
  }

  /* Vertical page turns: JS owns the up/down swipe instead, so the browser never
     claims it as a pan before the drag decides its axis. */
  .paged-viewport.swipe-vertical {
    touch-action: pan-x;
  }

  /* The paginated flow. Every measured value (width, height, column-width,
     column-gap, transform) is set imperatively by usePagination; the static
     multicol behavior lives here. `column-fill: auto` is load-bearing — it makes
     the overflow columns spill horizontally instead of balancing. */
  .paged-content {
    box-sizing: border-box;
    column-fill: auto;
    transform: translateX(0);
    /* No CSS transition: the paginator steps each turn's slide itself (and
       turns instantly under prefers-reduced-motion). A transform transition on
       this element made Chrome paint and layerize the whole book at the start
       and end of every turn — see usePagination.
       Deliberately NOT `will-change: transform` either. Promoting this element makes
       Chrome paint the whole column flow once, into a composited layer whose
       cull rect is only the viewport plus ~4000px — and because a composited
       transform never repaints, every column past that stayed blank forever.
       Long articles simply stopped mid-sentence a few pages in (the rest of the
       pages rendered empty) while the page count still counted them. */
  }

  /* Exactly over the page window, but not clipped by it. */
  .paged-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /* Keep media and unbreakable blocks whole within a column, and never let a tall
     image exceed the column height (which would clip the page). */
  .paged-content :global(img),
  .paged-content :global(svg),
  .paged-content :global(video),
  .paged-content :global(iframe),
  .paged-content :global(figure),
  .paged-content :global(pre),
  .paged-content :global(table),
  .paged-content :global(blockquote),
  .paged-content :global(button),
  /* Keep the share-to-linkblog control and each discussion row whole rather
     than split across a column break where it can. */
  .paged-content :global(.reader-share-cta),
  .paged-content :global(.reader-discussion li) {
    break-inside: avoid;
  }

  /* Cap media at one column. `100%` cannot do this: the column flow's containing
     block has an indefinite height, so a percentage max-height resolves to none
     and a portrait image just overflowed its column and got clipped by the
     viewport. `--paged-col-height` is the measured column height in px, written
     by the paginator, so the cap is real. The 2rem is the media's own margins. */
  .paged-content :global(img),
  .paged-content :global(svg),
  .paged-content :global(video),
  .paged-content :global(iframe) {
    max-height: calc(var(--paged-col-height, 100%) - 2rem);
  }

  .paged-content :global(img),
  .paged-content :global(svg),
  .paged-content :global(video) {
    object-fit: contain;
  }

  .paged-content :global(h1),
  .paged-content :global(h2),
  .paged-content :global(h3),
  .paged-content :global(h4) {
    break-after: avoid;
  }

  /* Bottom bar: ‹  Page X of N  › — the only page-turn affordance in the reading
     surface (plus wheel / swipe / keys). No floating overlay buttons. */
  .paged-nav {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    padding: 0.5rem 0 calc(0.5rem + env(safe-area-inset-bottom, 0px));
    /* Over the last lines while it's raised. */
    background: var(--reader-chrome-bg, var(--color-bg));
  }

  .page-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      color 0.15s ease;
  }

  .page-btn:hover:not(:disabled) {
    background: var(--color-bg-secondary, #f5f5f5);
    color: var(--color-text);
  }

  .page-btn:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .paged-count {
    min-width: 8ch;
    text-align: center;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    font-variant-numeric: tabular-nums;
    letter-spacing: var(--tracking-wide);
  }

  @media (prefers-color-scheme: dark) {
    .page-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.1);
    }
  }
</style>
