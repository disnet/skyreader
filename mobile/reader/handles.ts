import { createEndDrag, type EndDrag, type Side } from '../../shared/reader/endDrag';

interface HandlesParams {
  /** The window the article is seen through: the page, in pages. */
  viewport: HTMLElement;
  content: HTMLElement;
  /** The marks of the highlight wearing the handles, in order. */
  marks: () => HTMLElement[];
  /** New bounds, once a handle is let go. */
  onAdjust: (range: Range) => void;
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
  let drag: EndDrag | null = null;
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
    const box = side === 'start' ? rects()[0] : rects().at(-1);
    drag = box ? createEndDrag(marks(), side, content) : null;
    if (!drag || !box) return;
    e.preventDefault();
    knobs[side].setPointerCapture(e.pointerId);
    window.getSelection()?.removeAllRanges();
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
    if (keep) onAdjust(adjusted);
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
