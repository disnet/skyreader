import {
  firstVisibleTextPoint,
  lastVisibleTextPoint,
  selectionFocusRect,
  settledViewportRect,
  takePlacedSelection,
} from '../../shared/reader/paginatedSelection';
import { createPaginator } from '../../shared/reader/paginator';

const AXIS_DECIDE_PX = 8;
// A selection handle held this close to the page's edge, for this long, turns it.
const EDGE_PX = 32;
const DWELL_MS = 500;

interface PagesParams {
  viewport: HTMLElement;
  content: HTMLElement;
  /** The page or the page count may have changed. */
  onChange: () => void;
  /** The reader let go: a page was turned, or a swipe fell short of turning it. */
  onRest: () => void;
}

/**
 * The paged layout: the shared paginator, driven by swipes, and a selection that
 * carries on over a page turn. The web app's `PagedView.svelte` does the same (and
 * more: wheel, keys, up-and-down turns).
 */
export function createPages({ viewport, content, onChange, onRest }: PagesParams) {
  const pager = createPaginator({
    getViewportEl: () => viewport,
    getContentEl: () => content,
    onPageChange: onChange,
    onTurn: (direction) => {
      bridgeSelection(direction);
      onRest();
    },
  });
  let detach: (() => void) | undefined;

  function selectionInContent(): Selection | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    return content.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection : null;
  }

  /** The page window as it will be once a turn's slide has settled. */
  function settledWindow(): DOMRect {
    return settledViewportRect(
      viewport.getBoundingClientRect(),
      content.getBoundingClientRect(),
      pager.currentPage,
      pager.pageStride
    );
  }

  // --- Selecting across pages ---

  let dwellTimer: ReturnType<typeof setTimeout> | undefined;
  let edgeArmed = true;
  let focusNode: Node | null = null;
  let focusOffset = -1;
  let focusMovedAt = 0;
  let autoTurnedAt = -Infinity;
  let bridged: { node: Node; offset: number } | null = null;

  function clearDwell() {
    clearTimeout(dwellTimer);
    dwellTimer = undefined;
  }

  /** After a turn, bring the selection's moving end along to the new page. */
  function bridgeSelection(direction: number) {
    clearDwell();
    requestAnimationFrame(() => {
      const selection = selectionInContent();
      if (!selection) return;
      const page = settledWindow();
      const focus = selectionFocusRect(selection);
      if (focus && focus.right > page.left && focus.left < page.right) return;
      const point =
        direction > 0 ? firstVisibleTextPoint(content, page) : lastVisibleTextPoint(content, page);
      if (!point) return;
      bridged = point;
      selection.extend(point.node, point.offset);
    });
  }

  function onSelectionChange() {
    const ours = bridged ?? takePlacedSelection();
    bridged = null;
    const selection = selectionInContent();
    if (!selection) {
      clearDwell();
      edgeArmed = true;
      focusNode = null;
      return;
    }
    const moved = selection.focusNode !== focusNode || selection.focusOffset !== focusOffset;
    focusNode = selection.focusNode;
    focusOffset = selection.focusOffset;
    if (ours && focusNode === ours.node && focusOffset === ours.offset) {
      // We put it here, not the reader: it has to leave the edge before it can turn
      // the page again.
      clearDwell();
      edgeArmed = false;
      return;
    }
    if (moved) focusMovedAt = performance.now();
    const rect = selectionFocusRect(selection);
    if (!rect) return;
    const page = settledWindow();
    const edge = rect.right >= page.right - EDGE_PX ? 1 : rect.left <= page.left + EDGE_PX ? -1 : 0;
    if (!edge) {
      clearDwell();
      edgeArmed = true;
      return;
    }
    const now = performance.now();
    if (!edgeArmed || dwellTimer || now - focusMovedAt > 300 || now - autoTurnedAt < 700) return;
    dwellTimer = setTimeout(() => {
      dwellTimer = undefined;
      if (!selectionInContent()) return;
      edgeArmed = false;
      autoTurnedAt = performance.now();
      if (edge > 0) pager.next();
      else pager.prev();
    }, DWELL_MS);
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
    if (pager.currentPage === page) onRest();
  }

  function onTouchStart(e: TouchEvent) {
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
    if (e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!decided) {
      const dx = Math.abs(x - startX);
      const dy = Math.abs(y - startY);
      if (dx < AXIS_DECIDE_PX && dy < AXIS_DECIDE_PX) return;
      decided = true;
      // With text selected, the drag is the reader's hold on a selection handle.
      if (dx > dy && !selectionInContent()) {
        dragging = true;
        pager.startDrag();
      }
    }
    if (!dragging) return;
    if (selectionInContent()) return release(0, 0);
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
    viewport.addEventListener('touchstart', onTouchStart, { passive: true });
    viewport.addEventListener('touchmove', onTouchMove, { passive: false });
    viewport.addEventListener('touchend', onTouchEnd);
    viewport.addEventListener('touchcancel', onTouchCancel);
    document.addEventListener('selectionchange', onSelectionChange);
    detach = pager.attach();
  }

  function stop() {
    if (!detach) return;
    detach();
    detach = undefined;
    pager.destroy();
    clearDwell();
    viewport.removeEventListener('touchstart', onTouchStart);
    viewport.removeEventListener('touchmove', onTouchMove);
    viewport.removeEventListener('touchend', onTouchEnd);
    viewport.removeEventListener('touchcancel', onTouchCancel);
    document.removeEventListener('selectionchange', onSelectionChange);
    for (const name of ['width', 'height', 'column-gap', 'column-width', 'transform', 'opacity']) {
      content.style.removeProperty(name);
    }
  }

  return { pager, start, stop, settledWindow };
}
