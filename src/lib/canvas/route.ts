/**
 * How a connection is drawn between two cards.
 *
 * Curved (the default): the ends sit on the facing sides of the two cards,
 * chosen afresh from where the cards are (side by side → right to left,
 * stacked → bottom to top), and the line leaves and arrives square to those
 * sides. Picking the sides from the layout is what keeps the curve from
 * doubling back on itself when cards are stacked. A bend, saved on the
 * connection, pushes the middle of the curve sideways by that many canvas
 * units.
 *
 * Straight (and always for overlapping cards): one segment aimed from card centre to card centre, cut where it
 * crosses each card's border.
 */

import { edgeAnchor, type Rect } from './model';

export interface Pt {
  x: number;
  y: number;
}
export type Side = 'top' | 'right' | 'bottom' | 'left';

export interface Route {
  /** SVG path data. */
  d: string;
  p1: Pt;
  p2: Pt;
  /** Halfway along the line: where its box and label sit. */
  mid: Pt;
  /** Unit vector a bend pushes the middle along (null for straight lines). */
  normal: Pt | null;
  /** The cubic's control points, for curved lines. */
  c1?: Pt;
  c2?: Pt;
}

const NORMALS: Record<Side, Pt> = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };

const centre = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function overlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The sides of `a` and `b` that face each other: across the wider of the horizontal and vertical gaps. */
export function facingSides(a: Rect, b: Rect): [Side, Side] {
  const ca = centre(a);
  const cb = centre(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const gapX = Math.abs(dx) - (a.w + b.w) / 2;
  const gapY = Math.abs(dy) - (a.h + b.h) / 2;
  if (gapX >= gapY) return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

export function sidePoint(r: Rect, side: Side): Pt {
  switch (side) {
    case 'top':
      return { x: r.x + r.w / 2, y: r.y };
    case 'bottom':
      return { x: r.x + r.w / 2, y: r.y + r.h };
    case 'left':
      return { x: r.x, y: r.y + r.h / 2 };
    case 'right':
      return { x: r.x + r.w, y: r.y + r.h / 2 };
  }
}

export function bezierAt(p1: Pt, c1: Pt, c2: Pt, p2: Pt, t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p1.x + b * c1.x + c * c2.x + d * p2.x, y: a * p1.y + b * c1.y + c * c2.y + d * p2.y };
}

const f = (n: number) => Math.round(n * 10) / 10;

/** The line for a connection from card `a` to card `b`. */
export function route(a: Rect, b: Rect, opts: { straight?: boolean; bend?: number } = {}): Route {
  // Overlapping cards (or a card inside a frame) have no facing sides: aim centre to centre.
  if (opts.straight || overlap(a, b)) {
    const p1 = edgeAnchor(a, centre(b));
    const p2 = edgeAnchor(b, centre(a));
    return { d: `M ${f(p1.x)} ${f(p1.y)} L ${f(p2.x)} ${f(p2.y)}`, p1, p2, mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, normal: null };
  }
  const [sa, sb] = facingSides(a, b);
  const p1 = sidePoint(a, sa);
  const p2 = sidePoint(b, sb);
  const n1 = NORMALS[sa];
  const n2 = NORMALS[sb];
  // How far the line runs square to each side before turning: half the distance
  // across the gap, so it never overshoots the other card.
  const across = sa === 'left' || sa === 'right' ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y);
  const k = Math.max(12, Math.min(across / 2, 160));
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const normal = { x: -dy / len, y: dx / len };
  // Moving both control points by v moves the curve's middle by ¾v.
  const push = ((opts.bend ?? 0) * 4) / 3;
  const c1 = { x: p1.x + n1.x * k + normal.x * push, y: p1.y + n1.y * k + normal.y * push };
  const c2 = { x: p2.x + n2.x * k + normal.x * push, y: p2.y + n2.y * k + normal.y * push };
  return {
    d: `M ${f(p1.x)} ${f(p1.y)} C ${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`,
    p1,
    p2,
    mid: bezierAt(p1, c1, c2, p2, 0.5),
    normal,
    c1,
    c2,
  };
}

/** Roughly where along a curved route (0–1) the point nearest `p` is. */
export function nearestT(r: Route, p: Pt): number {
  if (!r.c1 || !r.c2) return 0.5;
  let best = 0.5;
  let bestD = Infinity;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const q = bezierAt(r.p1, r.c1, r.c2, r.p2, t);
    const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return best;
}
