import { expandRange } from '../../shared/reader/selectionUnits';

type Side = 'start' | 'end';

interface HandlesParams {
  /** The window the article is seen through: the page, in pages. */
  viewport: HTMLElement;
  content: HTMLElement;
  /** The marks of the highlight wearing the handles, in order. */
  marks: () => HTMLElement[];
  /** New bounds, once a handle is let go. */
  onAdjust: (range: Range) => void;
}

/** The text position under a point. Older WebKit only has `caretRangeFromPoint`. */
function caretAt(x: number, y: number): [Node, number] | null {
  if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    return position && [position.offsetNode, position.offset];
  }
  const range = document.caretRangeFromPoint(x, y);
  return range && [range.startContainer, range.startOffset];
}

/**
 * Grab handles on a tapped highlight, to move its ends: the web app's
 * `HighlightHandles.svelte`, for touch. The article isn't changed during a drag; the
 * marks are dimmed and the new bounds drawn over the page.
 */
export function createHandles({ viewport, content, marks, onAdjust }: HandlesParams) {
  const layer = document.createElement('div');
  layer.className = 'handles';
  const preview = document.createElement('div');
  layer.append(preview);
  const knobs = { start: knob('start'), end: knob('end') };
  document.body.append(layer);

  let frame = 0;
  let drag: { side: Side; pivot: [Node, number]; dx: number; dy: number } | null = null;
  let range: Range | null = null;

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

  function markRange(): Range | null {
    const list = marks();
    if (!list.length) return null;
    const bounds = document.createRange();
    bounds.setStartBefore(list[0].firstChild ?? list[0]);
    bounds.setEndAfter(list.at(-1)!.lastChild ?? list.at(-1)!);
    return bounds;
  }

  function rects(): DOMRect[] {
    const all = range
      ? Array.from(range.getClientRects())
      : marks().flatMap((mark) => Array.from(mark.getClientRects()));
    return all.filter((rect) => rect.width > 0);
  }

  const onScreen = (rect: DOMRect) =>
    rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;

  // Every frame while they're up: the text moves for reasons that send no event (a
  // page turning, the type changing size).
  function draw() {
    frame = requestAnimationFrame(draw);
    const boxes = rects();
    place(knobs.start, boxes[0], 'left');
    place(knobs.end, boxes.at(-1), 'right');
    preview.replaceChildren(
      ...(drag ? boxes.filter(onScreen) : []).map((rect) => {
        const box = document.createElement('div');
        box.className = 'handle-preview';
        box.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;
        return box;
      })
    );
  }

  function place(el: HTMLElement, rect: DOMRect | undefined, edge: 'left' | 'right') {
    const shown = !!rect && onScreen(rect);
    el.style.visibility = shown ? 'visible' : 'hidden';
    if (!shown) return;
    el.style.transform = `translate(${rect[edge]}px, ${rect.top}px)`;
    el.style.height = `${rect.height}px`;
  }

  function begin(e: PointerEvent, side: Side) {
    const bounds = markRange();
    const box = side === 'start' ? rects()[0] : rects().at(-1);
    if (!bounds || !box) return;
    e.preventDefault();
    knobs[side].setPointerCapture(e.pointerId);
    window.getSelection()?.removeAllRanges();
    drag = {
      side,
      pivot:
        side === 'start'
          ? [bounds.endContainer, bounds.endOffset]
          : [bounds.startContainer, bounds.startOffset],
      // Where the finger is against the text's edge, so the edge doesn't jump to it.
      dx: e.clientX - (side === 'start' ? box.left : box.right),
      dy: e.clientY - (box.top + box.height / 2),
    };
    range = bounds;
    layer.classList.add('dragging');
    for (const mark of marks()) mark.classList.add('dimmed');
  }

  function rangeTo(point: [Node, number]): Range | null {
    if (!drag || point[0].nodeType !== Node.TEXT_NODE || !content.contains(point[0])) return null;
    const next = document.createRange();
    next.setStart(...drag.pivot);
    // Which side of the end that stays put: dragging past it is ignored.
    const relation = next.comparePoint(...point);
    if (relation !== (drag.side === 'start' ? -1 : 1)) return null;
    if (drag.side === 'start') {
      next.setStart(...point);
      next.setEnd(...drag.pivot);
    } else {
      next.setEnd(...point);
    }
    return next.toString().trim() ? next : null;
  }

  function move(e: PointerEvent) {
    if (!drag) return;
    // Kept on the page: past its edge, the nearest text is the next page's.
    const page = viewport.getBoundingClientRect();
    const x = Math.max(page.left + 1, Math.min(page.right - 1, e.clientX - drag.dx));
    const y = Math.max(page.top + 1, Math.min(page.bottom - 1, e.clientY - drag.dy));
    const point = caretAt(x, y);
    const next = point && rangeTo(point);
    if (!next) return;
    // A fingertip can't land between two letters: the moved end takes whole words.
    const words = expandRange(next, 'word', content);
    const snapped =
      words &&
      rangeTo(
        drag.side === 'start'
          ? [words.startContainer, words.startOffset]
          : [words.endContainer, words.endOffset]
      );
    range = snapped ?? next;
  }

  function finish(keep: boolean) {
    if (!drag) return;
    const adjusted = range;
    drag = range = null;
    layer.classList.remove('dragging');
    for (const mark of marks()) mark.classList.remove('dimmed');
    if (keep && adjusted) onAdjust(adjusted);
  }

  function show() {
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
