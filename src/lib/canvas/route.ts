/**
 * How a connection is drawn between two cards.
 *
 * Curved (the default): the ends sit on the facing sides of the two cards,
 * chosen afresh from where the cards are (side by side → right to left,
 * stacked → bottom to top), and the line leaves and arrives square to those
 * sides. Picking the sides from the layout is what keeps the curve from
 * doubling back on itself when cards are stacked. A bend, saved on the
 * connection, pulls the middle of the curve to a point (kept relative to the
 * two cards, so it rides along as they move), and the ends turn to face it.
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
  /** Whether it can be bent (straight lines can't). */
  curved: boolean;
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

/** The space left between a line's ends and the cards they join. */
export const END_GAP = 6;

/** Move `p` toward `to` by END_GAP, or by a quarter of the way when that's closer, so the two ends of a short line never cross. */
function standOff(p: Pt, to: Pt, dir: Pt = { x: to.x - p.x, y: to.y - p.y }): Pt {
  const len = Math.hypot(dir.x, dir.y);
  const g = Math.min(END_GAP, Math.max(0, Math.hypot(to.x - p.x, to.y - p.y)) / 4);
  return len ? { x: p.x + (dir.x / len) * g, y: p.y + (dir.y / len) * g } : p;
}

/** The middle of a card's side, stood off (square to the side) toward `to`. */
function endOn(r: Rect, side: Side, to: Pt): Pt {
  return standOff(sidePoint(r, side), to, NORMALS[side]);
}

/** Where a straight line from `r`'s centre toward `to` leaves it, stood off along the line. */
export function endToward(r: Rect, to: Pt, other?: Pt): Pt {
  return standOff(edgeAnchor(r, to), other ?? to);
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

/** A bend, as stored on the connection: where the middle of the line is pulled to, from the middle of the line between the card centres. */
export interface Bend {
  /** Along the centre line, toward `b`. */
  along: number;
  /** Square to it, to the right of the way from `a` to `b` on screen (y down), as bends from PR 74 were. */
  across: number;
}

function chord(a: Rect, b: Rect) {
  const ca = centre(a);
  const cb = centre(b);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const len = Math.hypot(dx, dy);
  const u = len ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
  return { mid: { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 }, u, v: { x: -u.y, y: u.x } };
}

/** The point a bend pulls the line's middle to. */
export function bendPoint(a: Rect, b: Rect, bend: Bend): Pt {
  const c = chord(a, b);
  return { x: c.mid.x + c.u.x * bend.along + c.v.x * bend.across, y: c.mid.y + c.u.y * bend.along + c.v.y * bend.across };
}

/** The bend that pulls the line's middle to `p`. */
export function bendTo(a: Rect, b: Rect, p: Pt): Bend {
  const c = chord(a, b);
  const dx = p.x - c.mid.x;
  const dy = p.y - c.mid.y;
  return { along: dx * c.u.x + dy * c.u.y, across: dx * c.v.x + dy * c.v.y };
}

export const inside = (r: Rect, p: Pt) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
const dist = (p: Pt, q: Pt) => Math.hypot(q.x - p.x, q.y - p.y);
/** How far a line runs square to its side before turning toward `to`. */
const reach = (from: Pt, to: Pt) => Math.max(10, Math.min(dist(from, to) * 0.3, 100));

/** The line for a connection from card `a` to card `b`. */
export function route(a: Rect, b: Rect, opts: { straight?: boolean; bend?: Bend } = {}): Route {
  // Overlapping cards (or a card inside a frame) have no facing sides: aim centre to centre.
  if (opts.straight || overlap(a, b)) {
    const q1 = edgeAnchor(a, centre(b));
    const q2 = edgeAnchor(b, centre(a));
    const p1 = endToward(a, centre(b), q2);
    const p2 = endToward(b, centre(a), q1);
    return { d: `M ${f(p1.x)} ${f(p1.y)} L ${f(p2.x)} ${f(p2.y)}`, p1, p2, mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, curved: false };
  }
  const h = opts.bend ? bendPoint(a, b, opts.bend) : null;
  if (h && !inside(a, h) && !inside(b, h)) {
    // Bent: the line passes through the point it was pulled to, leaving each
    // card from the side that faces that point, and crossing it heading from
    // one end toward the other.
    const at = { x: h.x, y: h.y, w: 0, h: 0 };
    const sa = facingSides(a, at)[0];
    const sb = facingSides(b, at)[0];
    const p1 = endOn(a, sa, h);
    const p2 = endOn(b, sb, h);
    const n1 = NORMALS[sa];
    const n2 = NORMALS[sb];
    const k1 = reach(p1, h);
    const k2 = reach(p2, h);
    const c1 = { x: p1.x + n1.x * k1, y: p1.y + n1.y * k1 };
    const c4 = { x: p2.x + n2.x * k2, y: p2.y + n2.y * k2 };
    // Through the point heading from where the line has turned to where it will turn, so it doesn't wiggle.
    const tl = dist(c1, c4) || 1;
    const t = { x: (c4.x - c1.x) / tl, y: (c4.y - c1.y) / tl };
    const m1 = dist(p1, h) * 0.35;
    const m2 = dist(h, p2) * 0.35;
    const c2 = { x: h.x - t.x * m1, y: h.y - t.y * m1 };
    const c3 = { x: h.x + t.x * m2, y: h.y + t.y * m2 };
    return {
      d: `M ${f(p1.x)} ${f(p1.y)} C ${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(h.x)} ${f(h.y)} C ${f(c3.x)} ${f(c3.y)} ${f(c4.x)} ${f(c4.y)} ${f(p2.x)} ${f(p2.y)}`,
      p1,
      p2,
      mid: h,
      curved: true,
    };
  }
  const [sa, sb] = facingSides(a, b);
  const p1 = endOn(a, sa, sidePoint(b, sb));
  const p2 = endOn(b, sb, sidePoint(a, sa));
  const n1 = NORMALS[sa];
  const n2 = NORMALS[sb];
  // How far the line runs square to each side before turning: half the distance
  // across the gap, so it never overshoots the other card.
  const across = sa === 'left' || sa === 'right' ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y);
  const k = Math.max(12, Math.min(across / 2, 160));
  const c1 = { x: p1.x + n1.x * k, y: p1.y + n1.y * k };
  const c2 = { x: p2.x + n2.x * k, y: p2.y + n2.y * k };
  return {
    d: `M ${f(p1.x)} ${f(p1.y)} C ${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`,
    p1,
    p2,
    mid: bezierAt(p1, c1, c2, p2, 0.5),
    curved: true,
  };
}
