import { describe, expect, it } from 'vitest';
import { align } from './align';

const box = (x: number, y: number, w = 100, h = 80) => ({ x, y, w, h });

describe('align', () => {
  it('snaps an edge that comes near another, with a line along both boxes', () => {
    expect(align(box(4, 200), [box(0, 0, 300)], 6)).toEqual({
      dx: -4,
      dy: 0,
      guides: [{ axis: 'x', at: 0, from: 0, to: 280 }],
    });
  });

  it('snaps opposite edges, so cards can sit flush', () => {
    const r = align(box(103, 300), [box(0, 0)], 6);
    expect(r.dx).toBe(-3);
    expect(r.guides).toEqual([{ axis: 'x', at: 100, from: 0, to: 380 }]);
  });

  it('snaps middle to middle, never middle to edge', () => {
    const r = align(box(102, 200), [box(0, 0, 300)], 6);
    expect(r.dx).toBe(-2);
    expect(r.guides).toEqual([{ axis: 'x', at: 150, from: 0, to: 280 }]);
    expect(align(box(-49, 200), [box(0, 0, 300)], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('takes the nearest line and handles each axis on its own', () => {
    const r = align(box(205, 3), [box(200, 300), box(207, 600), box(500, 0)], 6);
    expect([r.dx, r.dy]).toEqual([2, -3]);
    expect(r.guides.filter((g) => g.axis === 'y').map((g) => g.at)).toEqual([0, 80]);
  });

  it('draws one line through every box on it, and no middle line where edges meet', () => {
    const r = align(box(1, 500), [box(0, 0), box(0, 200)], 6);
    expect(r.guides).toEqual([
      { axis: 'x', at: 0, from: 0, to: 580 },
      { axis: 'x', at: 100, from: 0, to: 580 },
    ]);
  });

  it('leaves a box alone when nothing is in reach', () => {
    expect(align(box(20, 300), [box(0, 0)], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
    expect(align(box(20, 300), [], 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});
