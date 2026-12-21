import { describe, expect, it } from 'vitest';
import { align, landingFrame } from './align';
import { group, note, type CanvasNode } from './model';

const box = (x: number, y: number, w = 100, h = 80) => ({ x, y, w, h });

describe('align', () => {
  it('snaps an edge that comes near another, with a line in the gap between', () => {
    expect(align(box(4, 200), [box(0, 0, 300)], 6)).toEqual({
      dx: -4,
      dy: 0,
      guides: [{ axis: 'x', side: 'before', at: 0, from: 80, to: 200 }],
      near: [0],
    });
  });

  it('snaps opposite edges, so cards can sit flush', () => {
    const r = align(box(103, 300), [box(0, 0)], 6);
    expect(r.dx).toBe(-3);
    expect(r.guides).toEqual([{ axis: 'x', side: 'before', at: 100, from: 80, to: 300 }]);
  });

  it('snaps middle to middle, never middle to edge', () => {
    const r = align(box(102, 200), [box(0, 0, 300)], 6);
    expect(r.dx).toBe(-2);
    expect(r.guides).toEqual([{ axis: 'x', side: 'before', at: 150, from: 80, to: 200 }]);
    expect(align(box(-49, 200), [box(0, 0, 300)], 6)).toEqual({ dx: 0, dy: 0, guides: [], near: [] });
  });

  it('takes the nearest line and handles each axis on its own', () => {
    const r = align(box(205, 3), [box(200, 300), box(207, 600), box(500, 0)], 6);
    expect([r.dx, r.dy]).toEqual([2, -3]);
    expect(r.guides.filter((g) => g.axis === 'y').map((g) => g.at)).toEqual([0, 80]);
  });

  it('leads only to the nearest box either side, with no middle line where edges meet', () => {
    const r = align(box(1, 500), [box(0, 0), box(0, 200), box(0, 700)], 6);
    expect(r.guides).toEqual([
      { axis: 'x', side: 'before', at: 0, from: 280, to: 500 },
      { axis: 'x', side: 'after', at: 0, from: 580, to: 700 },
      { axis: 'x', side: 'before', at: 100, from: 280, to: 500 },
      { axis: 'x', side: 'after', at: 100, from: 580, to: 700 },
    ]);
    expect(r.near).toEqual([1, 2]);
  });

  it('names a box it sits flush beside, though there is no gap to draw in', () => {
    const r = align(box(103, 30), [box(0, 0)], 6);
    expect(r).toEqual({ dx: -3, dy: 0, guides: [], near: [0] });
  });

  it('stops at a box it touches, whatever rounding does to the shared edge', () => {
    const r = align({ x: 261.9417978486842, y: 382.11640430263157, w: 240, h: 130 }, [box(263, 680, 240, 130), box(263, 510, 240, 130)], 6);
    expect(r.near).toEqual([1]);
    for (const g of r.guides) expect(g.to - g.from).toBeCloseTo(0);
  });

  it('leaves a box alone when nothing is in reach', () => {
    expect(align(box(20, 300), [box(0, 0)], 6)).toEqual({ dx: 0, dy: 0, guides: [], near: [] });
    expect(align(box(20, 300), [], 6)).toEqual({ dx: 0, dy: 0, guides: [], near: [] });
  });
});

describe('landingFrame', () => {
  const node = (id: string, x: number, y: number, w: number, h: number, frame = false): CanvasNode => ({ id, x, y, w, h, content: frame ? group() : note(id) });
  const big = node('big', 500, 0, 400, 400, true);
  const g = node('g', 0, 0, 200, 150, true);
  const p = node('p', 0, 200, 100, 80);
  const q = node('q', 900, 200, 100, 80);
  const nodes = [big, g, p, q];
  const none = { x: 0, y: 0 };
  const ids = (...n: CanvasNode[]) => new Set(n.map((x) => x.id));

  it('goes by the pointer for a held card', () => {
    expect(landingFrame([p], p, { x: 600, y: 100 }, none, nodes, ids(p))).toBe('big');
    expect(landingFrame([p], p, { x: 450, y: 100 }, { x: 550, y: 0 }, nodes, ids(p))).toBeUndefined();
  });

  it('goes by a held group\'s own title, whatever else is dragged with it', () => {
    // The middle of g and q together is over big; g itself isn't, until it moves there.
    expect(landingFrame([g, q], g, none, none, nodes, ids(g, q))).toBeUndefined();
    expect(landingFrame([g, q], g, none, { x: 500, y: 0 }, nodes, ids(g, q))).toBe('big');
  });

  it('goes by each card for a selection box, and by the open canvas when they differ', () => {
    // p and q sit either side of big, with their shared middle over it.
    expect(landingFrame([p, q], undefined, none, none, nodes, ids(p, q))).toBeUndefined();
    expect(landingFrame([p, q], undefined, none, { x: 550, y: 0 }, nodes, ids(p, q))).toBeUndefined();
    expect(landingFrame([p], undefined, none, { x: 550, y: 0 }, nodes, ids(p))).toBe('big');
  });
});
