import { settledViewportRect } from '../../shared/reader/paginatedSelection';
import { createPaginator } from '../../shared/reader/paginator';

const AXIS_DECIDE_PX = 8;
// Where the system's own swipe begins, the one that goes back.
const BACK_EDGE_PX = 16;

interface PagesParams {
  viewport: HTMLElement;
  content: HTMLElement;
  /** The page or the page count may have changed. */
  onChange: () => void;
  isPressing: () => boolean;
  onTurn: () => void;
  /** A swipe fell short of turning the page, or was cut short. */
  onReturn: () => void;
}

/**
 * The paged layout: the shared paginator, driven by swipes. The web app's
 * `PagedView.svelte` does the same (and more: wheel, keys, up-and-down turns).
 */
export function createPages({
  viewport,
  content,
  isPressing,
  onChange,
  onTurn,
  onReturn,
}: PagesParams) {
  const pager = createPaginator({
    getViewportEl: () => viewport,
    getContentEl: () => content,
    onPageChange: onChange,
    onTurn,
  });
  let detach: (() => void) | undefined;

  /** The page window as it will be once a turn's slide has settled. */
  function settledWindow(): DOMRect {
    return settledViewportRect(
      viewport.getBoundingClientRect(),
      content.getBoundingClientRect(),
      pager.currentPage,
      pager.pageStride
    );
  }

  // --- Swiping ---

  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastAt = 0;
  let velocity = 0;
  let decided = false;
  let dragging = false;

  function release(dx: number, speed: number) {
    decided = true;
    if (!dragging) return;
    dragging = false;
    const page = pager.currentPage;
    pager.endDrag(dx, speed);
    if (pager.currentPage === page) onReturn();
  }

  function onTouchStart(e: TouchEvent) {
    // A drag on a highlight's handle or in a footnote isn't a swipe. Nor is one that goes back: it takes the
    // whole page along, so where it ends means nothing here, and could turn a page on the way.
    if (
      (e.target as Element).closest('.handles, .footnote') ||
      e.touches[0].clientX < BACK_EDGE_PX
    ) {
      decided = true;
      return;
    }
    // A second finger ends a turn in progress.
    if (e.touches.length !== 1) return release(0, 0);
    startX = lastX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    lastAt = performance.now();
    velocity = 0;
    decided = false;
    dragging = false;
  }

  function onTouchMove(e: TouchEvent) {
    // A finger choosing a passage isn't swiping.
    if (e.touches.length !== 1 || isPressing()) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!decided) {
      const dx = Math.abs(x - startX);
      const dy = Math.abs(y - startY);
      if (dx < AXIS_DECIDE_PX && dy < AXIS_DECIDE_PX) return;
      decided = true;
      if (dx > dy) {
        dragging = true;
        pager.startDrag();
      }
    }
    if (!dragging) return;
    if (e.cancelable) e.preventDefault();
    pager.updateDrag(x - startX);
    const now = performance.now();
    if (now > lastAt) velocity = (x - lastX) / (now - lastAt);
    lastX = x;
    lastAt = now;
  }

  function onTouchEnd(e: TouchEvent) {
    const x = e.changedTouches[0]?.clientX ?? lastX;
    // A finger that stopped before it lifted wasn't flicking.
    release(x - startX, performance.now() - lastAt > 100 ? 0 : velocity);
  }

  // The system took the touch (the swipe from the screen's edge that goes back): the
  // page stays where it was.
  const onTouchCancel = () => release(0, 0);

  function start() {
    if (detach) return;
    // The whole screen, not just the text: a thumb starts at the edge.
    document.body.addEventListener('touchstart', onTouchStart, { passive: true });
    document.body.addEventListener('touchmove', onTouchMove, { passive: false });
    document.body.addEventListener('touchend', onTouchEnd);
    document.body.addEventListener('touchcancel', onTouchCancel);
    detach = pager.attach();
  }

  function stop() {
    if (!detach) return;
    detach();
    detach = undefined;
    pager.destroy();
    document.body.removeEventListener('touchstart', onTouchStart);
    document.body.removeEventListener('touchmove', onTouchMove);
    document.body.removeEventListener('touchend', onTouchEnd);
    document.body.removeEventListener('touchcancel', onTouchCancel);
    for (const name of ['width', 'height', 'column-gap', 'column-width', 'transform', 'opacity']) {
      content.style.removeProperty(name);
    }
  }

  return { pager, start, stop, settledWindow };
}
