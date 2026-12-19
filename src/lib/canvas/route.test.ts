import { describe, expect, it } from 'vitest';
import { bendPoint, bendTo, bezierAt, facingSides, route } from './route';

const pts = (d: string) => {
  const n = d.match(/-?[\d.]+/g)!.map(Number);
  const out = [];
  for (let i = 0; i < n.length; i += 2) out.push({ x: n[i], y: n[i + 1] });
  return out;
};
import { emptyCanvas, note } from './model';
import { fromRecord, toRecord } from './record';

const box = (x: number, y: number, w = 200, h = 80) => ({ x, y, w, h });

describe('facingSides', () => {
  it('joins side-by-side cards right to left', () => {
    expect(facingSides(box(0, 0), box(400, 40))).toEqual(['right', 'left']);
    expect(facingSides(box(400, 40), box(0, 0))).toEqual(['left', 'right']);
  });
  it('joins stacked cards bottom to top, even when their widths overlap', () => {
    // The loop case: one card under the other, a little to one side.
    expect(facingSides(box(0, 0, 500, 100), box(5, 200, 500, 120))).toEqual(['bottom', 'top']);
    expect(facingSides(box(5, 200, 500, 120), box(0, 0, 500, 100))).toEqual(['top', 'bottom']);
  });
});

describe('route', () => {
  it('curves between the facing sides by default and never doubles back', () => {
    const a = box(0, 0, 500, 100);
    const b = box(5, 200, 500, 120);
    const r = route(a, b);
    expect(r.p1).toEqual({ x: 250, y: 106 }); // a little off the card
    expect(r.p2).toEqual({ x: 255, y: 194 });
    // Heading down the whole way: y only grows along the curve.
    let last = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const [p1, c1, c2, p2] = pts(r.d);
      const q = bezierAt(p1, c1, c2, p2, t);
      expect(q.y).toBeGreaterThanOrEqual(last - 1e-9);
      last = q.y;
    }
  });
  it('a bent line passes through the point it was pulled to, leaving from the sides facing it', () => {
    const a = box(0, 0);
    const b = box(400, 0);
    const to = { x: 300, y: -200 };
    const bend = bendTo(a, b, to);
    expect(bendPoint(a, b, bend).x).toBeCloseTo(300);
    expect(bendPoint(a, b, bend).y).toBeCloseTo(-200);
    // Pulled up, to the left of a→b: negative across (as in PR 74, positive is down for a line running right).
    expect(bend.across).toBeLessThan(0);
    const r = route(a, b, { bend });
    expect(r.mid).toEqual(bendPoint(a, b, bend));
    expect(r.d).toContain(' 300 -200 C ');
    expect(r.p1).toEqual({ x: 100, y: -6 }); // a's top, facing the point
    expect(r.p2).toEqual({ x: 500, y: -6 }); // b's top
  });
  it('a bend rides along when the cards move', () => {
    const bend = { along: 0, across: 100 };
    const m1 = route(box(0, 0), box(400, 0), { bend }).mid;
    const m2 = route(box(50, 30), box(450, 30), { bend }).mid;
    expect(m2.x - m1.x).toBeCloseTo(50);
    expect(m2.y - m1.y).toBeCloseTo(30);
  });
  it('straight lines aim centre to centre and ignore bends', () => {
    const r = route(box(0, 0, 100, 100), box(300, 0, 100, 100), { straight: true, bend: { along: 0, across: 80 } });
    expect(r.d).toBe('M 106 50 L 294 50');
    expect(r.curved).toBe(false);
  });
});

describe('cards close together', () => {
  it('keep their ends from crossing', () => {
    const r = route(box(0, 0, 100, 50), box(108, 0, 100, 50));
    expect(r.p1.x).toBeLessThan(r.p2.x);
    const s = route(box(0, 0, 100, 50), box(100, 0, 100, 50), { straight: true });
    expect(s.p1.x).toBeLessThanOrEqual(s.p2.x);
  });
});

describe('overlapping cards', () => {
  it('fall back to a straight line instead of looping', () => {
    const frame = box(0, 0, 600, 400);
    const inner = box(100, 100, 200, 80);
    expect(route(frame, inner).curved).toBe(false);
  });
});

describe('stored shape and bend', () => {
  const withEdge = (extra: Record<string, unknown>) => {
    const c = emptyCanvas('x');
    c.nodes.push({ id: 'a', x: 0, y: 0, w: 100, h: 50, content: note('a') }, { id: 'b', x: 300, y: 0, w: 100, h: 50, content: note('b') });
    c.edges.push({ id: 'e', from: 'a', to: 'b', ...extra });
    return c;
  };
  it('keeps a rounded bend and the straight shape', () => {
    expect(toRecord(withEdge({ bend: 41.6, bendAlong: -7.2 })).edges[0]).toMatchObject({ bend: 42, bendAlong: -7 });
    expect(toRecord(withEdge({ shape: 'straight', bend: 40 })).edges[0]).toEqual({ key: 'e', from: 'a', to: 'b', shape: 'straight' });
    expect(fromRecord(toRecord(withEdge({ bend: -30 }))).edges[0].bend).toBe(-30);
    const rec = toRecord(withEdge({}));
    (rec.edges[0] as Record<string, unknown>).bend = 1e7;
    expect(fromRecord(rec).edges[0].bend).toBe(2000);
  });
  it('drops shapes and bends it does not understand', () => {
    const rec = toRecord(withEdge({}));
    (rec.edges[0] as Record<string, unknown>).shape = 'zigzag';
    (rec.edges[0] as Record<string, unknown>).bend = 'lots';
    const e = fromRecord(rec).edges[0];
    expect(e.shape).toBeUndefined();
    expect(e.bend).toBeUndefined();
  });
});
