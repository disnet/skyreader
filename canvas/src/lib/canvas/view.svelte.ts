/** The camera: screen = world * zoom + offset. Not saved; each device keeps its own. */

import { ATTACHED_SPAN, openNotes, type CanvasNode, type Rect } from './model';

export const view = $state({
  x: 0,
  y: 0,
  zoom: 1,
  width: 800,
  height: 600,
  /** Screen pixels on the left covered by a floating panel; centring and fitting avoid them. */
  insetLeft: 0,
  /** The same on the right, for the outline panel. */
  insetRight: 0,
  /** Moving into or out of a canvas card: cards hide their handles, which would only flash past. */
  diving: false,
});

/** The width of the part of the screen that no panel covers. */
const visibleWidth = () => view.width - view.insetLeft - view.insetRight;

/** The middle of the part of the screen that no panel covers. */
function visibleCenter() {
  return { x: view.insetLeft + visibleWidth() / 2, y: view.height / 2 };
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 3;

export function toWorld(sx: number, sy: number) {
  return { x: (sx - view.x) / view.zoom, y: (sy - view.y) / view.zoom };
}

/**
 * Set by a view that borrows the camera (inside a PDF): called before the
 * canvas is looked at or moved to a card, so that happens on the canvas.
 */
export const cameraHooks: { leave: (() => void) | null } = { leave: null };

export function viewCenter() {
  cameraHooks.leave?.();
  const c = visibleCenter();
  return toWorld(c.x, c.y);
}

/** Pixels in one line or page of wheel scrolling, for events that report lines or pages. */
const LINE_PX = 16;
const PAGE_PX = 800;
/** The most one wheel event may zoom, in normalized pixels: a mouse notch (about 100px) counts as this. */
const MAX_WHEEL_STEP = 10;

/**
 * The zoom factor for a Ctrl/Cmd wheel event. Trackpad pinches send many small
 * deltas and keep their full value; a mouse notch sends one big one, so each
 * event is capped and a notch zooms about 10%.
 */
export function wheelZoomFactor(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number {
  const px = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1);
  const step = Math.max(-MAX_WHEEL_STEP, Math.min(MAX_WHEEL_STEP, px));
  return Math.exp(-step * 0.01);
}

export function zoomAt(sx: number, sy: number, factor: number) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const w = toWorld(sx, sy);
  stopFlight();
  view.zoom = next;
  view.x = sx - w.x * next;
  view.y = sy - w.y * next;
}

let flight = 0;

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

/**
 * Where the camera should start on a canvas about to open, and where it then
 * flies, instead of simply fitting it: going into a canvas card or back out
 * of one. Canvas.svelte takes it when the canvas changes.
 */
export const arrival: { next: { rkey: string; from: Camera; to: Camera } | null } = { next: null };

export const reducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Move the camera to a target, eased over a short animation (instant if
 * reduced motion is on). Settles when it arrives or is interrupted.
 */
let dive = 0;

/** Hide handles until the returned call, unless a newer dive has started by then. */
export function startDive(): () => void {
  const id = ++dive;
  view.diving = true;
  return () => {
    if (id === dive) view.diving = false;
  };
}

/** Show handles again whatever dive was in flight. */
export function endDives() {
  dive++;
  view.diving = false;
}

export function flyTo(target: Camera, ms = 280): Promise<void> {
  const id = ++flight;
  if (reducedMotion() || ms <= 0) {
    Object.assign(view, target);
    return Promise.resolve();
  }
  let done!: () => void;
  const settled = new Promise<void>((r) => (done = r));
  const from = { x: view.x, y: view.y, zoom: view.zoom };
  const start = performance.now();
  const step = (now: number) => {
    if (id !== flight) return done();
    const t = Math.min(1, (now - start) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    // Interpolate zoom geometrically so it feels even in and out.
    const zoom = from.zoom * Math.pow(target.zoom / from.zoom, e);
    // Keep the world point under the screen centre moving in a straight line.
    const { x: cx, y: cy } = visibleCenter();
    const wFrom = { x: (cx - from.x) / from.zoom, y: (cy - from.y) / from.zoom };
    const wTo = { x: (cx - target.x) / target.zoom, y: (cy - target.y) / target.zoom };
    const wx = wFrom.x + (wTo.x - wFrom.x) * e;
    const wy = wFrom.y + (wTo.y - wFrom.y) * e;
    view.zoom = zoom;
    view.x = cx - wx * zoom;
    view.y = cy - wy * zoom;
    if (t < 1) requestAnimationFrame(step);
    else done();
  };
  requestAnimationFrame(step);
  return settled;
}

/** The camera that makes a box fill the part of the screen no panel covers. */
export function fillView(r: { x: number; y: number; w: number; h: number }): Camera {
  const c = visibleCenter();
  const zoom = Math.min(visibleWidth() / r.w, view.height / r.h);
  return { zoom, x: c.x - (r.x + r.w / 2) * zoom, y: c.y - (r.y + r.h / 2) * zoom };
}

/** Stop any camera animation, e.g. when the user starts panning. */
export function stopFlight() {
  flight++;
}

/** Centre a box in the view, zooming so it fills at most `fill` of the screen. */
export function focusOn(r: { x: number; y: number; w: number; h: number }, fill = 0.6) {
  cameraHooks.leave?.();
  const c = visibleCenter();
  const zoom = Math.min(1.2, Math.max(MIN_ZOOM, Math.min((visibleWidth() * fill) / r.w, (view.height * fill) / r.h)));
  flyTo({ zoom, x: c.x - (r.x + r.w / 2) * zoom, y: c.y - (r.y + r.h / 2) * zoom });
}

export function zoomBy(factor: number) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const s = visibleCenter();
  const w = toWorld(s.x, s.y);
  flyTo({ zoom: next, x: s.x - w.x * next, y: s.y - w.y * next }, 160);
}

export function fitTo(nodes: CanvasNode[], { pad = 80, animate = false } = {}) {
  const t = fitView(nodes, pad);
  if (animate) void flyTo(t);
  else {
    stopFlight();
    Object.assign(view, t);
  }
}

/**
 * The room a card takes with its open attached notes, which stand out to its
 * left: their width exactly, their height roughly (a short note each, and the
 * add button), since it depends on their text.
 */
function withNotes<T extends Rect & Pick<CanvasNode, 'notes' | 'notesOpen'>>(n: T): Rect {
  const count = n.notesOpen ? openNotes(n).length : 0;
  if (!count) return n;
  return { x: n.x - ATTACHED_SPAN, y: n.y, w: n.w + ATTACHED_SPAN, h: Math.max(n.h, count * 64 + 36) };
}

/** The camera that shows all of these nodes, without moving there. */
export function fitView(shown: (Rect & Pick<CanvasNode, 'notes' | 'notesOpen'>)[], pad = 80): Camera {
  if (shown.length === 0) return { ...visibleCenter(), zoom: 1 };
  const nodes = shown.map(withNotes);
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.w));
  const maxY = Math.max(...nodes.map((n) => n.y + n.h));
  // A narrow screen has no width to spare at the sides.
  const side = Math.min(pad, visibleWidth() / 16);
  const zoom = Math.min(
    1.2,
    Math.max(MIN_ZOOM, Math.min((visibleWidth() - side * 2) / (maxX - minX), (view.height - pad * 2) / (maxY - minY))),
  );
  return {
    zoom,
    x: view.insetLeft + (visibleWidth() - (maxX - minX) * zoom) / 2 - minX * zoom,
    y: (view.height - (maxY - minY) * zoom) / 2 - minY * zoom,
  };
}
