import { IMAGES_AHEAD_PAGES, loadImagesThrough } from './pagedImages';

/**
 * Kindle-style column pagination for a block of prose.
 *
 * The mechanic (CSS multicol horizontal-overflow): the content element is given a
 * fixed height (the viewport height) plus `column-width` + `column-gap`, so its
 * text flows into columns. With a fixed height and `column-fill: auto` (set by the
 * host CSS), the columns that don't fit in the element's width overflow
 * *horizontally* — `scrollWidth` then spans every column end to end. We show one
 * "page" (1 or 2 columns, whichever the width allows) at a time by translating the
 * content sideways. No scrolling involved.
 *
 * The host component supplies the viewport + content elements and owns the static
 * CSS (`overflow: hidden`, `column-fill: auto`, `break-inside` on media); this
 * controller owns every *measured* value (column width, gap, height, transform)
 * and the page bookkeeping.
 *
 * Plain DOM code: the web app's `usePagination` wraps it in Svelte state, and the
 * phone apps' reader page (mobile/reader/) drives it directly.
 */

// A comfortable single-column measure. Two columns kick in once the viewport is
// wide enough to hold two of these plus a gap (~roughly 950px+).
const IDEAL_COLUMN_PX = 420;

// A turn's slide: ease-out, decelerating to rest like a flicked page.
const TURN_MS = 340;
function easeOutQuint(t: number): number {
  return 1 - Math.pow(1 - t, 5);
}

// A vertical turn (the reader's up-and-down swipe setting). The pages still sit
// side by side in one column flow, so the flow can't be drawn as two pages
// stacked; instead the page being left slides up (or down) and fades, then the
// new one rises in from the same side and fades in. Shares of TURN_MS and of the
// page height:
const VERTICAL_OUT_SHARE = 0.4; // of the turn spent sending the old page off
const VERTICAL_OUT_DISTANCE = 0.3; // how much further it travels as it fades
const VERTICAL_IN_DISTANCE = 0.12; // how far below (or above) the new page starts
// How much a vertical drag fades the page by the time it's a full page along.
const VERTICAL_DRAG_FADE = 0.6;

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );
}

function computeGap(width: number): number {
  return Math.min(56, Math.max(24, Math.round(width * 0.05)));
}

/** Something with a place in the flow: an element, or a stand-in for a passage. */
export type PageTarget = Pick<Element, 'getBoundingClientRect' | 'isConnected'>;

export interface PaginatorParams {
  getViewportEl: () => HTMLElement | undefined;
  getContentEl: () => HTMLElement | undefined;
  // Fires whenever the page *or the page count* may have changed, including from
  // a plain re-measure (resize, images loading, marks being wrapped).
  onPageChange?: (page: number, total: number) => void;
  // Fires only for a deliberate page turn (buttons, keys, wheel, a committed
  // drag), with the signed number of pages turned. Re-measures never fire it, so
  // callers can react to "the reader turned the page" without being woken by
  // every reflow.
  onTurn?: (direction: number) => void;
  // Whether turns move up and down rather than sideways. Read as each turn or
  // drag starts, and held for that turn or drag.
  isVertical?: () => boolean;
}

export type Paginator = ReturnType<typeof createPaginator>;

export function createPaginator(params: PaginatorParams) {
  let currentPage = 0;
  let totalPages = 1;

  // Last measured layout — kept so pageOfElement() can map a DOM node to a page
  // without re-measuring.
  let colWidth = 0;
  let gap = 0;
  let cols = 1;
  let pageStride = 0; // horizontal distance between two consecutive pages (px)
  let pageHeight = 0; // the page window's height (px), for vertical turns

  // A target element to keep at the top of the page across reflows (jump-to /
  // restore). Late-loading images repaginate the flow, so a one-shot goToPage can
  // land short; we re-resolve this element's page on every measure until the user
  // turns a page.
  let pendingElement: PageTarget | null = null;

  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let imgCleanups: Array<() => void> = [];
  // The content's pictures in document order, and how many of them (from the
  // start) have been let load; see utils/pagedImages.ts.
  let images: HTMLImageElement[] = [];
  let imagesLoaded = 0;
  let recalcRaf: number | null = null;
  // Where the flow is drawn (px), and the slide moving it there, if one is
  // running. The slide is stepped here rather than left to a CSS transition: a
  // transform transition makes the flow an animating layer, which Chrome paints
  // whole (an animating transform gets an unbounded cull rect) and re-layerizes
  // as the turn starts and ends. In a long book that held every turn ~50-80ms
  // before it began to move. Set frame by frame, the transform stays an ordinary
  // one, and each frame paints only the page window.
  let shownX = 0;
  // A vertical turn's offset and fade; 0 and 1 at rest, and always in sideways mode.
  let shownY = 0;
  let shownOpacity = 1;
  let slideRaf: number | null = null;
  let slideFrom = 0;
  let slideFromY = 0;
  let slideFromOpacity = 1;
  // Pages a vertical turn moves (signed), or 0 for a sideways slide / spring-back.
  let slideDirection = 0;
  // Share of a vertical turn spent sending the old page off: none when the turn
  // cuts into one still in flight, so a run of quick turns (a held key) shows
  // each new page rising in rather than one faded page drifting off.
  let slideOutShare = VERTICAL_OUT_SHARE;
  // The axis the drag in progress was started on.
  let dragVertical = false;
  let slideStart = 0;
  const deferredTimers: Array<ReturnType<typeof setTimeout>> = [];

  // Load the pictures up to a couple of pages past the one being read. Called
  // whenever the page or the layout may have moved.
  function loadNearImages() {
    if (imagesLoaded >= images.length || pageStride <= 0) return;
    imagesLoaded = loadImagesThrough(
      images,
      imagesLoaded,
      currentPage + IMAGES_AHEAD_PAGES,
      pageOfElement
    );
  }

  function restingX() {
    return -currentPage * pageStride;
  }

  function drawAt(x: number, y = 0, opacity = 1) {
    const content = params.getContentEl();
    if (!content) return;
    shownX = x;
    shownY = y;
    shownOpacity = opacity;
    content.style.transform = y ? `translate(${x}px, ${y}px)` : `translateX(${x}px)`;
    content.style.opacity = opacity < 1 ? String(opacity) : '';
  }

  function stopSlide() {
    if (slideRaf != null) cancelAnimationFrame(slideRaf);
    slideRaf = null;
  }

  /** Put the flow at the current page at once. */
  function settle() {
    stopSlide();
    drawAt(restingX());
  }

  /**
   * Slide the flow from wherever it's drawn to the current page. The target is
   * read every frame, so a re-measure mid-slide (a picture arriving) retargets
   * it rather than cutting it short.
   *
   * `direction` is the signed number of pages just turned. In vertical mode a
   * turn leaves and arrives up/down instead of sliding sideways; with no
   * direction (a spring-back) it just eases home.
   */
  function slide(direction = 0, vertical = params.isVertical?.() ?? false) {
    if (prefersReducedMotion()) return settle();
    slideFrom = shownX;
    slideFromY = shownY;
    slideFromOpacity = shownOpacity;
    slideDirection = direction && vertical ? Math.sign(direction) : 0;
    slideOutShare = slideRaf == null ? VERTICAL_OUT_SHARE : 0;
    slideStart = performance.now();
    if (slideRaf == null) slideRaf = requestAnimationFrame(stepSlide);
  }

  function stepSlide(now: number) {
    slideRaf = null;
    const t = Math.max(0, Math.min(1, (now - slideStart) / TURN_MS));
    if (t >= 1) {
      drawAt(restingX());
    } else if (!slideDirection) {
      const e = easeOutQuint(t);
      drawAt(lerp(slideFrom, restingX(), e), lerp(slideFromY, 0, e), lerp(slideFromOpacity, 1, e));
    } else if (t < slideOutShare) {
      // The page being left keeps moving the way the finger sent it, and fades.
      const e = t / slideOutShare;
      const outY = slideFromY - slideDirection * pageHeight * VERTICAL_OUT_DISTANCE;
      drawAt(slideFrom, lerp(slideFromY, outY, e), lerp(slideFromOpacity, 0, e));
    } else {
      // The new page rises (or drops) into place from the side the old one left by.
      const e = easeOutQuint((t - slideOutShare) / (1 - slideOutShare));
      const inY = slideDirection * pageHeight * VERTICAL_IN_DISTANCE;
      drawAt(restingX(), lerp(inY, 0, e), e);
    }
    if (t < 1) slideRaf = requestAnimationFrame(stepSlide);
  }

  function measure() {
    const viewport = params.getViewportEl();
    const content = params.getContentEl();
    if (!viewport || !content) return;

    const W = viewport.clientWidth;
    const H = viewport.clientHeight;
    if (W <= 0 || H <= 0) return;
    pageHeight = H;

    gap = computeGap(W);
    cols = Math.max(1, Math.min(2, Math.floor((W + gap) / (IDEAL_COLUMN_PX + gap))));
    colWidth = (W - (cols - 1) * gap) / cols;

    // Force the frame width so exactly `cols` columns fill one page; the rest
    // overflow horizontally.
    content.style.width = `${W}px`;
    content.style.height = `${H}px`;
    content.style.columnGap = `${gap}px`;
    content.style.columnWidth = `${colWidth}px`;
    // The one real measure of "one column tall", for the host CSS to cap media
    // against: a percentage max-height can't do it (the column flow's containing
    // block height is indefinite, so it resolves to none and tall media overflows
    // its column and gets clipped).
    content.style.setProperty('--paged-col-height', `${H}px`);

    const colStride = colWidth + gap;
    const strideChanged = cols * colStride !== pageStride;
    pageStride = cols * colStride;

    // scrollWidth = C*colWidth + (C-1)*gap = C*colStride - gap, so total columns
    // C = round((scrollWidth + gap) / colStride). Pages = ceil(C / cols).
    const totalColumns = Math.max(1, Math.round((content.scrollWidth + gap) / colStride));
    totalPages = Math.max(1, Math.ceil(totalColumns / cols));

    if (currentPage > totalPages - 1) currentPage = totalPages - 1;
    if (currentPage < 0) currentPage = 0;

    // Keep a jumped-to / restored element pinned to the top of its page as the
    // flow reflows (images loading, fonts settling) — otherwise the turn lands
    // short of where the element ends up.
    if (pendingElement?.isConnected) {
      currentPage = Math.max(0, Math.min(totalPages - 1, pageOfElement(pendingElement)));
    }

    // A re-measure never slides: a reflow that moves the page (pictures
    // arriving ahead of a restored position, the font settling) lands at once,
    // rather than gliding through every page in between. A turn in progress
    // keeps sliding, toward the re-measured page.
    if (slideRaf == null || strideChanged) settle();
    loadNearImages();
    params.onPageChange?.(currentPage, totalPages);
  }

  function scheduleMeasure() {
    if (recalcRaf != null) return;
    recalcRaf = requestAnimationFrame(() => {
      recalcRaf = null;
      measure();
    });
  }

  function watchImages() {
    for (const cleanup of imgCleanups) cleanup();
    imgCleanups = [];
    const content = params.getContentEl();
    if (!content) return;
    images = Array.from(content.querySelectorAll('img'));
    imagesLoaded = 0;
    for (const img of images) {
      // `loading="lazy"` pictures translated off the current page would never
      // load here, leaving their columns measured at ~0 height. loadNearImages()
      // lets them load in reading order instead, a few pages ahead of the reader;
      // a picture arriving re-measures the flow.
      if (img.complete) continue;
      const onLoad = () => scheduleMeasure();
      img.addEventListener('load', onLoad);
      img.addEventListener('error', onLoad);
      imgCleanups.push(() => {
        img.removeEventListener('load', onLoad);
        img.removeEventListener('error', onLoad);
      });
    }
  }

  /**
   * Watch the page window and its content, and lay the pages out. Returns the
   * undo. Call it again (after the undo) when the content element's article or
   * type settings change.
   */
  function attach(): (() => void) | undefined {
    const viewport = params.getViewportEl();
    if (!viewport) return;

    resizeObserver = new ResizeObserver(() => scheduleMeasure());
    resizeObserver.observe(viewport);

    // Content can grow/shrink after first paint — embeds hydrate, and the
    // discussion rail expands when Atmosphere data loads or the user shares. Watch
    // the subtree so the page count stays correct. We observe childList/text only
    // (NOT attributes) so measure()'s own inline style writes don't re-trigger it.
    const content = params.getContentEl();
    if (content) {
      mutationObserver = new MutationObserver(() => scheduleMeasure());
      mutationObserver.observe(content, { childList: true, subtree: true, characterData: true });
    }

    watchImages();
    scheduleMeasure();
    // Late images / web fonts can change the flow after first paint; re-measure a
    // couple of times to settle without a visible reflow jump.
    for (const delay of [150, 500]) {
      deferredTimers.push(setTimeout(scheduleMeasure, delay));
    }

    return () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      mutationObserver?.disconnect();
      mutationObserver = null;
      for (const cleanup of imgCleanups) cleanup();
      imgCleanups = [];
      while (deferredTimers.length) clearTimeout(deferredTimers.pop());
    };
  }

  function goToPage(page: number, opts?: { instant?: boolean }) {
    pendingElement = null; // a deliberate page turn drops any pinned target
    const clamped = Math.max(0, Math.min(totalPages - 1, page));
    if (clamped === currentPage) return;
    const direction = clamped - currentPage;
    currentPage = clamped;
    if (opts?.instant) settle();
    else slide(direction);
    loadNearImages();
    params.onPageChange?.(currentPage, totalPages);
    params.onTurn?.(direction);
  }

  // Turn to the page an element sits on and keep it pinned there through any
  // reflow until the reader turns a page (see `pendingElement` in measure()).
  // `instant` lands without the turn's slide — for restoring a position on open,
  // where gliding in from page one would show the cover first.
  function goToElement(el: PageTarget, opts?: { instant?: boolean }) {
    pendingElement = el;
    const clamped = Math.max(0, Math.min(totalPages - 1, pageOfElement(el)));
    const direction = clamped - currentPage;
    if (direction) {
      currentPage = clamped;
      params.onPageChange?.(currentPage, totalPages);
    }
    if (opts?.instant) settle();
    else slide(direction);
    loadNearImages();
  }

  /**
   * Keep `el` on the page through any reflow (a resize, a new type size) without
   * turning to it now. A page turn lets go of it, as with `goToElement`.
   */
  function pin(el: PageTarget) {
    pendingElement = el;
  }

  /**
   * Resolves once the pictures let load so far have all arrived (or failed),
   * and the re-measure each one triggers has run — or after `maxMs`, whichever
   * comes first. A position restored deep in a book loads every picture before
   * it, and each arrival reflows the pages ahead of it; a host can wait this
   * out before showing the page, so the reader doesn't watch it jump.
   */
  function whenImagesSettled(maxMs: number): Promise<void> {
    const deadline = performance.now() + maxMs;
    return new Promise((resolve) => {
      const check = () => {
        const pending = images.slice(0, imagesLoaded).some((img) => !img.complete);
        if (pending && performance.now() < deadline) {
          deferredTimers.push(setTimeout(check, 50));
          return;
        }
        // Two frames: the measure an arrival scheduled runs in the first.
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      };
      check();
    });
  }

  function next() {
    goToPage(currentPage + 1);
  }

  function prev() {
    goToPage(currentPage - 1);
  }

  // --- Physical drag: the page follows the finger, then completes the turn or
  // springs back on release (distance past ~20% of a page, or a quick flick). ---

  // Fraction of a page you must drag to commit a turn on release.
  const DRAG_COMMIT_FRACTION = 0.2;
  // Flick velocity (px/ms) that commits a turn regardless of distance.
  const FLICK_VELOCITY = 0.4;
  // Rubber-band factor when dragging past the first/last page.
  const OVERSCROLL_DAMP = 0.35;

  function startDrag() {
    pendingElement = null; // the reader is turning by hand — stop pinning
    dragVertical = params.isVertical?.() ?? false;
    stopSlide(); // 1:1 with the finger — no easing lag while dragging
  }

  // `dx` is in page-stride px either way: a vertical drag arrives scaled so a
  // swipe the height of the page counts as one page width, and is drawn back
  // in viewport-height px here.
  function updateDrag(dx: number) {
    const content = params.getContentEl();
    if (!content || pageStride <= 0) return;
    const atStart = currentPage <= 0;
    const atEnd = currentPage >= totalPages - 1;
    // Rubber-band the edges so there's nowhere-to-go feedback rather than a dead stop.
    const overscroll = (atStart && dx > 0) || (atEnd && dx < 0);
    const offset = overscroll ? dx * OVERSCROLL_DAMP : dx;
    stopSlide();
    if (dragVertical) {
      const pages = offset / pageStride;
      // The page follows the finger up or down, fading as it goes if there's a
      // page to go to.
      const fade = overscroll ? 1 : 1 - Math.min(1, Math.abs(pages)) * VERTICAL_DRAG_FADE;
      drawAt(restingX(), pages * pageHeight, fade);
    } else {
      drawAt(restingX() + offset);
    }
  }

  function endDrag(dx: number, velocity: number) {
    if (pageStride <= 0) {
      settle();
      return;
    }
    const threshold = pageStride * DRAG_COMMIT_FRACTION;
    let target = currentPage;
    if (dx < -threshold || velocity < -FLICK_VELOCITY) target = currentPage + 1;
    else if (dx > threshold || velocity > FLICK_VELOCITY) target = currentPage - 1;
    target = Math.max(0, Math.min(totalPages - 1, target));
    if (target === currentPage) {
      slide(0, dragVertical); // spring back to the current page
    } else {
      const direction = target - currentPage;
      currentPage = target;
      slide(direction, dragVertical); // glide on to the committed page
      loadNearImages();
      params.onPageChange?.(currentPage, totalPages);
      params.onTurn?.(direction);
    }
  }

  /**
   * Which page a given element's start sits on. Used to restore reading position
   * (map a saved paragraph → its page) and to derive the "active" article in the
   * multi-article magazine. Accounts for the current translate so it's correct
   * from any page.
   */
  function pageOfElement(el: PageTarget): number {
    const content = params.getContentEl();
    if (!content || pageStride <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    // Both rects carry the same translateX, so their difference is the element's
    // offset within the untranslated column flow (no page term to add back).
    // Rects are drawn sizes: undo a scale the host put on the whole reader (the
    // phone's page, stepped back), so the result is in layout px like the stride.
    const scale = contentRect.width / (content as HTMLElement).offsetWidth || 1;
    const x = (rect.left - contentRect.left) / scale;
    // The column x falls in, then the page that column is on. A block starts at its
    // column's left edge; a link or a passage can start anywhere across it, so floor
    // rather than round, with half the gap to spare for anything a little outside.
    const colStride = pageStride / cols;
    const columnIndex = Math.max(0, Math.floor((x + gap / 2) / colStride));
    return Math.floor(columnIndex / cols);
  }

  function destroy() {
    if (recalcRaf != null) cancelAnimationFrame(recalcRaf);
    recalcRaf = null;
    stopSlide();
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    for (const cleanup of imgCleanups) cleanup();
    while (deferredTimers.length) clearTimeout(deferredTimers.pop());
  }

  return {
    get currentPage() {
      return currentPage;
    },
    get totalPages() {
      return totalPages;
    },
    // Horizontal distance between two pages, so a caller can reason about where
    // the flow will sit once a turn's slide settles.
    get pageStride() {
      return pageStride;
    },
    // How far a vertical turn has the flow drawn off its resting height (px);
    // 0 at rest and in sideways mode.
    get offsetY() {
      return shownY;
    },
    // Columns per page (1 or 2), so a caller can tell a spread's left column
    // from its right.
    get columns() {
      return cols;
    },
    next,
    prev,
    goToPage,
    goToElement,
    pin,
    startDrag,
    updateDrag,
    endDrag,
    pageOfElement,
    whenImagesSettled,
    recalc: scheduleMeasure,
    attach,
    destroy,
  };
}
