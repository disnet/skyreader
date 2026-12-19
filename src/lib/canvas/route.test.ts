import { describe, expect, it } from 'vitest';
import { bezierAt, facingSides, nearestT, route } from './route';
import { fromRecord, toRecord, emptyCanvas, note } from './model';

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
    expect(r.p1).toEqual({ x: 250, y: 100 });
    expect(r.p2).toEqual({ x: 255, y: 200 });
    // Heading down the whole way: y only grows along the curve.
    let last = -Infinity;
    for (let t = 0; t <= 1; t += 0.05) {
      const q = bezierAt(r.p1, r.c1!, r.c2!, r.p2, t);
      expect(q.y).toBeGreaterThanOrEqual(last - 1e-9);
      last = q.y;
    }
  });
  it('a bend moves the middle sideways by that much', () => {
    const a = box(0, 0);
    const b = box(400, 0);
    const plain = route(a, b);
    const bent = route(a, b, { bend: 50 });
    expect(Math.hypot(bent.mid.x - plain.mid.x, bent.mid.y - plain.mid.y)).toBeCloseTo(50);
    expect(nearestT(bent, bent.mid)).toBeCloseTo(0.5, 1);
  });
  it('straight lines aim centre to centre and ignore bends', () => {
    const r = route(box(0, 0, 100, 100), box(300, 0, 100, 100), { straight: true, bend: 80 });
    expect(r.d).toBe('M 100 50 L 300 50');
    expect(r.normal).toBeNull();
  });
});

describe('overlapping cards', () => {
  it('fall back to a straight line instead of looping', () => {
    const frame = box(0, 0, 600, 400);
    const inner = box(100, 100, 200, 80);
    expect(route(frame, inner).normal).toBeNull();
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
    expect(toRecord(withEdge({ bend: 41.6 })).edges[0]).toMatchObject({ bend: 42 });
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
