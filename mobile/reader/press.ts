import { caretAt } from '../../shared/reader/endDrag';
import {
  firstVisibleTextPoint,
  lastVisibleTextPoint,
} from '../../shared/reader/paginatedSelection';
import { expandRange } from '../../shared/reader/selectionUnits';
import { MARGINALIA_ATTR } from '../../shared/reader/textSelector';
import { drawBoxes } from './handles';

const HOLD_MS = 400;
/** A finger that has gone this far isn't being held still. As far as decides a swipe. */
const STILL_PX = 8;
/** How far from a word's letters a finger still means that word. */
const REACH_PX = 12;
// Held this close to the edge of the page, for this long, the finger turns it...
const EDGE_PX = 32;
const DWELL_MS = 500;
// ...at the page's last lines (or its first, to turn back), this deep.
const EDGE_DEPTH_PX = 110;
// Scrolling, it starts this far from the top or bottom, and is fastest at the very edge.
const SCROLL_EDGE_PX = 72;
const SCROLL_STEP_PX = 12;

interface PressParams {
  /** The window the article is seen through: the page, in pages. */
  viewport: HTMLElement;
  content: HTMLElement;
  /**
   * The page being read, where it will be once a turn has settled. Null when the text
   * scrolls.
   */
  page: () => DOMRect | null;
  /** False if there's no page that way. */
  turn: (direction: 1 | -1) => boolean;
  /** A word has been held, in `target`. False if it's not to be chosen from. */
  onHold: (target: Element) => boolean;
  /** What was chosen, once the finger lifts. */
  onChosen: (range: Range | null) => void;
}

/**
 * Choosing a passage: hold a word, drag to take in more, and let go. The app turns the
 * system's own selection off, for it brings handles and a menu, and this needs neither.
 * The article isn't changed meanwhile: what's chosen is drawn over it.
 */
export function createPress({ viewport, content, page, turn, onHold, onChosen }: PressParams) {
  const layer = document.createElement('div');
  layer.className = 'handles';
  document.body.append(layer);

  let holding: ReturnType<typeof setTimeout> | undefined;
  let word: Range | null = null;
  let chosen: Range | null = null;
  let frame = 0;
  let startX = 0;
  let startY = 0;
  let x = 0;
  let y = 0;
  let hasMoved = false;
  let edgeSince = 0;
  // Just turned a page: the finger has to leave the edge before it can turn another, and
  // until it moves the passage ends with the new page's first word.
  let isEdgeSpent = false;

  /** The word at a point of the text. */
  function wordAt(node: Node, offset: number): Range | null {
    if (node.nodeType !== Node.TEXT_NODE || !content.contains(node)) return null;
    if (node.parentElement?.closest(`[${MARGINALIA_ATTR}]`)) return null;
    const { data } = node as Text;
    // Past the middle of a word's last letter, the caret is after the word.
    let at = /\S/.test(data[offset] ?? '') ? offset : offset - 1;
    if (!/\S/.test(data[at] ?? '')) return null;
    // Never half an emoji.
    if (/[\uDC00-\uDFFF]/.test(data[at]) && at > 0) at--;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + String.fromCodePoint(data.codePointAt(at)!).length);
    return expandRange(range, 'word', content);
  }

  function wordUnder(): Range | null {
    // Past the edge of a page, the nearest text is the next page's.
    const within = page() && viewport.getBoundingClientRect();
    const caret = within
      ? caretAt(
          Math.max(within.left + 1, Math.min(within.right - 1, x)),
          Math.max(within.top + 1, Math.min(within.bottom - 1, y))
        )
      : caretAt(x, y);
    return caret && wordAt(...caret);
  }

  const isNear = (range: Range) =>
    Array.from(range.getClientRects()).some(
      (box) =>
        x > box.left - REACH_PX &&
        x < box.right + REACH_PX &&
        y > box.top - REACH_PX &&
        y < box.bottom + REACH_PX
    );

  /** From the word held to `other`, both whole, whichever comes first. */
  function reach(other: Range | null) {
    if (!word || !other) return;
    const range = word.cloneRange();
    if (other.compareBoundaryPoints(Range.START_TO_START, word) < 0) {
      range.setStart(other.startContainer, other.startOffset);
    }
    if (other.compareBoundaryPoints(Range.END_TO_END, word) > 0) {
      range.setEnd(other.endContainer, other.endOffset);
    }
    chosen = range;
  }

  function begin(target: Element) {
    holding = undefined;
    const held = wordUnder();
    if (!held || !isNear(held) || !onHold(target)) return;
    word = chosen = held;
    hasMoved = false;
    isEdgeSpent = false;
    edgeSince = 0;
    layer.classList.add('shown');
    follow();
  }

  function follow() {
    frame = requestAnimationFrame(follow);
    if (hasMoved) {
      if (page()) dwell(viewport.getBoundingClientRect());
      else scroll();
    }
    drawBoxes(layer, chosen ? Array.from(chosen.getClientRects()) : []);
  }

  function dwell(window: DOMRect) {
    const forward = x > window.right - EDGE_PX && y > window.bottom - EDGE_DEPTH_PX;
    const back = x < window.left + EDGE_PX && y < window.top + EDGE_DEPTH_PX;
    if (!forward && !back) {
      isEdgeSpent = false;
      edgeSince = 0;
      return;
    }
    const now = performance.now();
    edgeSince ||= now;
    if (isEdgeSpent || now - edgeSince < DWELL_MS) return;
    isEdgeSpent = true;
    if (!turn(forward ? 1 : -1)) return;
    const next = page();
    const point = next && (forward ? firstVisibleTextPoint : lastVisibleTextPoint)(content, next);
    // Its offset is the one after the letter.
    if (point) reach(wordAt(point.node, point.offset - 1));
  }

  function scroll() {
    const over = Math.max(0, y - (innerHeight - SCROLL_EDGE_PX)) - Math.max(0, SCROLL_EDGE_PX - y);
    if (!over) return;
    scrollBy(0, Math.max(-1, Math.min(1, over / SCROLL_EDGE_PX)) * SCROLL_STEP_PX);
    reach(wordUnder());
  }

  function finish(range: Range | null) {
    clearTimeout(holding);
    holding = undefined;
    if (!word) return;
    word = chosen = null;
    cancelAnimationFrame(frame);
    layer.classList.remove('shown');
    layer.replaceChildren();
    onChosen(range);
  }

  content.addEventListener(
    'touchstart',
    (e) => {
      // A second finger lets go of it all.
      if (e.touches.length !== 1) return finish(null);
      startX = x = e.touches[0].clientX;
      startY = y = e.touches[0].clientY;
      clearTimeout(holding);
      const target = e.target as Element;
      holding = setTimeout(() => begin(target), HOLD_MS);
    },
    { passive: true }
  );
  content.addEventListener(
    'touchmove',
    (e) => {
      if (!word && !holding) return;
      const { clientX, clientY } = e.touches[0];
      const isStill = Math.hypot(clientX - startX, clientY - startY) < STILL_PX;
      if (!word) {
        if (!isStill) finish(null);
        return;
      }
      if (e.cancelable) e.preventDefault();
      if (isStill && !hasMoved) return;
      // A hair's movement isn't the finger moving on from the edge it turned the page at.
      if (isEdgeSpent && Math.hypot(clientX - x, clientY - y) < STILL_PX) return;
      hasMoved = true;
      x = clientX;
      y = clientY;
      reach(wordUnder());
    },
    { passive: false }
  );
  content.addEventListener('touchend', (e) => {
    // No click follows: it would let go of the highlight just made.
    if (word && e.cancelable) e.preventDefault();
    finish(chosen);
  });
  content.addEventListener('touchcancel', () => finish(null));
  // Where a web view would choose text itself all the same (Android's), it asks first.
  document.addEventListener('selectstart', (e) => e.preventDefault());
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  /** `cancel`: the text is about to be another. */
  return { isPressing: () => !!word, cancel: () => finish(null) };
}
