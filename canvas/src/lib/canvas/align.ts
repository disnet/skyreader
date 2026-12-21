/**
 * Alignment while dragging: which edges or centres of the cards around it a
 * dragged box lines up with, and the lines that show it. Pure functions, so
 * they can be tested without a browser.
 */

import type { Rect } from './model';

/** How near, in screen pixels, a card's edge or centre has to come to another's to snap to it. */
export const SNAP_PX = 6;

/** A line to draw: at `at` across its axis (x for a vertical one), running `from`–`to` along it. */
export interface Guide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

/** A box along one axis: where it starts, its size, and its extent across the other. */
interface Span {
  start: number;
  size: number;
  from: number;
  to: number;
}

const alongX = (r: Rect): Span => ({ start: r.x, size: r.w, from: r.y, to: r.y + r.h });
const alongY = (r: Rect): Span => ({ start: r.y, size: r.h, from: r.x, to: r.x + r.w });
const edges = (s: Span) => [s.start, s.start + s.size];
const middle = (s: Span) => s.start + s.size / 2;

/** Every line of `box` that could meet one of `other`'s: edges with edges, middle with middle. */
function* pairs(box: Span, other: Span): Generator<{ mine: number; theirs: number; centre: boolean }> {
  for (const mine of edges(box)) for (const theirs of edges(other)) yield { mine, theirs, centre: false };
  yield { mine: middle(box), theirs: middle(other), centre: true };
}

/** The smallest shift, within `reach`, that lines `box` up with one of `others`; 0 when none does. */
function nearest(box: Span, others: Span[], reach: number): number {
  let best: number | null = null;
  for (const o of others)
    for (const { mine, theirs } of pairs(box, o)) {
      const d = theirs - mine;
      if (Math.abs(d) <= reach && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
  return best ?? 0;
}

/** The lines `box` shares with `others` where it is, each running past every box on it. */
function guidesAlong(axis: Guide['axis'], box: Span, others: Span[]): Guide[] {
  const found = (centre: boolean) => {
    const lines: Guide[] = [];
    for (const o of others)
      for (const p of pairs(box, o)) {
        // Positions are fractional while dragging, so equal means equal but for rounding.
        if (p.centre !== centre || Math.abs(p.mine - p.theirs) > 0.01) continue;
        let line = lines.find((l) => Math.abs(l.at - p.mine) <= 0.01);
        if (!line) lines.push((line = { axis, at: p.mine, from: box.from, to: box.to }));
        line.from = Math.min(line.from, o.from);
        line.to = Math.max(line.to, o.to);
      }
    return lines;
  };
  // Boxes of one size share their middle whenever they share an edge; the edges say enough.
  const byEdge = found(false);
  return byEdge.length ? byEdge : found(true);
}

/**
 * How far to shift a dragged box so it lines up with the boxes around it (each
 * axis on its own, within `reach`), and the guides to show once it's there.
 */
export function align(box: Rect, others: Rect[], reach: number): { dx: number; dy: number; guides: Guide[] } {
  const xs = others.map(alongX);
  const ys = others.map(alongY);
  const dx = nearest(alongX(box), xs, reach);
  const dy = nearest(alongY(box), ys, reach);
  const at = { ...box, x: box.x + dx, y: box.y + dy };
  return { dx, dy, guides: [...guidesAlong('x', alongX(at), xs), ...guidesAlong('y', alongY(at), ys)] };
}
