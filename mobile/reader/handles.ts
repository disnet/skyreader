import { createEndDrag, type EndDrag, type Side } from '../../shared/reader/endDrag';
import type { ReaderBox } from './messages';

/** Still for this long, a highlight has come to rest. */
const REST_MS = 80;

interface HandlesParams {
  /** The window the article is seen through: the page, in pages. */
  viewport: HTMLElement;
  content: HTMLElement;
  /** The marks of the highlight wearing the handles, in order. */
  marks: () => HTMLElement[];
  /** New bounds, once a handle is let go. */
  onAdjust: (range: Range) => void;
  /** Where the highlight is on the screen once it's still, and null when it moves. */
  onPlace: (box: ReaderBox | null) => void;
  /** It has gone off the screen: the reader has moved on. */
  onLeave: () => void;
}

const onScreen = (rect: DOMRect) =>
  rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;

/** Draw a passage over the page, line by line. */
export function drawBoxes(layer: HTMLElement, rects: DOMRect[]) {
  layer.replaceChildren(
    ...rects.filter(onScreen).map((rect) => {
      const box = document.createElement('div');
      box.className = 'handle-preview';
      box.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      return box;
    })
  );
}

function around(rects: DOMRect[]): ReaderBox | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((rect) => rect.left));
  const y = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Grab handles on a tapped highlight, to move its ends: the web app's
 * `HighlightHandles.svelte`, for touch. The article isn't changed during a drag; the
 * marks are dimmed and the new bounds drawn over the page.
 */
export function createHandles({
  viewport,
  content,
  marks,
  onAdjust,
  onPlace,
  onLeave,
}: HandlesParams) {
  const layer = document.createElement('div');
  layer.className = 'handles';
  const preview = document.createElement('div');
  layer.append(preview);
  const knobs = { start: knob('start'), end: knob('end') };
  document.body.append(layer);

  let frame = 0;
  let drag: EndDrag | null = null;
  let before = '';
  let grabDx = 0;
  let grabDy = 0;

  function knob(side: Side): HTMLElement {
    const el = document.createElement('div');
    el.className = `handle ${side}`;
    el.addEventListener('pointerdown', (e) => begin(e, side));
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => finish(true));
    el.addEventListener('pointercancel', () => finish(false));
    layer.append(el);
    return el;
  }

  function rects(): DOMRect[] {
    const all = drag
      ? Array.from(drag.range.getClientRects())
      : marks().flatMap((mark) => Array.from(mark.getClientRects()));
    return all.filter((rect) => rect.width > 0);
  }

  // Every frame while they're up: the text moves for reasons that send no event (a
  // page turning, the type changing size).
  function draw() {
    frame = requestAnimationFrame(draw);
    const boxes = rects();
    place(knobs.start, boxes[0], 'left');
    place(knobs.end, boxes.at(-1), 'right');
    drawBoxes(preview, drag ? boxes : []);
    if (drag) moving();
    else watch(around(boxes.filter(onScreen)));
  }

  // What was last seen of it (undefined: nothing yet), since when, and whether it's been told.
  let seen: string | undefined;
  let seenAt = 0;
  let isTold = false;

  function moving() {
    seen = '';
    seenAt = performance.now();
    if (isTold) onPlace(null);
    isTold = false;
  }

  function watch(box: ReaderBox | null) {
    const now = performance.now();
    const next = JSON.stringify(box);
    const isNew = seen === undefined;
    if (next !== seen) {
      moving();
      seen = next;
    }
    if (isTold || (!isNew && now - seenAt < REST_MS)) return;
    isTold = true;
    if (box) onPlace(box);
    else onLeave();
  }

  function place(el: HTMLElement, rect: DOMRect | undefined, edge: 'left' | 'right') {
    const shown = !!rect && onScreen(rect);
    el.style.visibility = shown ? 'visible' : 'hidden';
    if (!shown) return;
    el.style.transform = `translate(${rect[edge]}px, ${rect.top}px)`;
    el.style.height = `${rect.height}px`;
  }

  function begin(e: PointerEvent, side: Side) {
    const box = side === 'start' ? rects()[0] : rects().at(-1);
    drag = box ? createEndDrag(marks(), side, content) : null;
    if (!drag || !box) return;
    before = drag.range.toString();
    e.preventDefault();
    knobs[side].setPointerCapture(e.pointerId);
    // Where the finger is against the text's edge, so the edge doesn't jump to it.
    grabDx = e.clientX - (side === 'start' ? box.left : box.right);
    grabDy = e.clientY - (box.top + box.height / 2);
    layer.classList.add('dragging');
    for (const mark of marks()) mark.classList.add('dimmed');
  }

  function move(e: PointerEvent) {
    drag?.moveTo(e.clientX - grabDx, e.clientY - grabDy, viewport.getBoundingClientRect());
  }

  function finish(keep: boolean) {
    if (!drag) return;
    const adjusted = drag.range;
    drag = null;
    layer.classList.remove('dragging');
    for (const mark of marks()) mark.classList.remove('dimmed');
    if (keep && adjusted.toString() !== before) onAdjust(adjusted);
  }

  /** Again when the highlight is another, or was drawn anew: where it is is told at once. */
  function show() {
    seen = undefined;
    isTold = false;
    if (!frame) draw();
    layer.classList.add('shown');
  }

  function hide() {
    finish(false);
    cancelAnimationFrame(frame);
    frame = 0;
    layer.classList.remove('shown');
  }

  return { show, hide };
}
