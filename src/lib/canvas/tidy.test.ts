import { describe, expect, it } from 'vitest';
import { GROUP_HEADER, GROUP_PAD, group, note, type CanvasNode } from './model';
import { TIDY_GAP, planTidy, readingOrder, rowLayout, tidyTarget } from './tidy';

const card = (id: string, x: number, y: number, w = 100, h = 80, parent?: string): CanvasNode => ({
  id,
  x,
  y,
  w,
  h,
  content: note(id),
  ...(parent ? { parent } : {}),
});
const frame = (id: string, x: number, y: number, w: number, h: number, parent?: string): CanvasNode => ({
  id,
  x,
  y,
  w,
  h,
  content: group(),
  ...(parent ? { parent } : {}),
});

/** Apply a plan to copies of the nodes. */
function apply(nodes: CanvasNode[], ids: string[]) {
  const plan = planTidy(ids, nodes);
  return new Map(nodes.map((n) => [n.id, { ...n, ...plan?.get(n.id) }]));
}

const overlaps = (a: CanvasNode, b: CanvasNode) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('readingOrder', () => {
  it('reads rows top to bottom, left to right, tolerating a ragged row', () => {
    const boxes = [card('c', 300, 10), card('a', 0, 0), card('d', 50, 200), card('b', 150, 30)];
    expect(readingOrder(boxes).map((b) => b.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('rowLayout', () => {
  it('puts about √n boxes in each row, with gaps', () => {
    const { positions, size } = rowLayout(Array(4).fill({ w: 100, h: 50 }), { x: 10, y: 20 });
    expect(positions).toEqual([
      { x: 10, y: 20 },
      { x: 10 + 100 + TIDY_GAP, y: 20 },
      { x: 10, y: 20 + 50 + TIDY_GAP },
      { x: 10 + 100 + TIDY_GAP, y: 20 + 50 + TIDY_GAP },
    ]);
    expect(size).toEqual({ w: 200 + TIDY_GAP, h: 100 + TIDY_GAP });
  });

  it('gives a row the height of its tallest box', () => {
    const { positions } = rowLayout([{ w: 100, h: 50 }, { w: 100, h: 200 }, { w: 100, h: 50 }], { x: 0, y: 0 });
    expect(positions[2]).toEqual({ x: 0, y: 200 + TIDY_GAP });
  });

  it('keeps a box wider than the rest on a row of its own', () => {
    const { positions } = rowLayout([{ w: 600, h: 50 }, { w: 100, h: 50 }, { w: 100, h: 50 }], { x: 0, y: 0 });
    expect(positions.map((p) => p.y)).toEqual([0, 50 + TIDY_GAP, 50 + TIDY_GAP]);
  });
});

describe('planTidy', () => {
  it('lines up a messy selection from its top-left, with nothing overlapping', () => {
    const nodes = [card('a', 40, 10), card('b', 90, 30), card('c', 0, 300, 150, 120), card('d', 400, 500)];
    const out = apply(nodes, ['a', 'b', 'c', 'd']);
    const placed = [...out.values()];
    for (const a of placed) for (const b of placed) if (a !== b) expect(overlaps(a, b)).toBe(false);
    expect(Math.min(...placed.map((n) => n.x))).toBe(0);
    expect(Math.min(...placed.map((n) => n.y))).toBe(10);
    // Sizes are kept.
    expect(out.get('c')).toMatchObject({ w: 150, h: 120 });
  });

  it('leaves unselected cards where they are', () => {
    const nodes = [card('a', 0, 0), card('b', 500, 500), card('x', 900, 900)];
    expect(planTidy(['a', 'b'], nodes)?.has('x')).toBe(false);
  });

  it('needs two cards, or a frame with something in it', () => {
    expect(planTidy(['a'], [card('a', 0, 0)])).toBeNull();
    expect(planTidy(['g'], [frame('g', 0, 0, 400, 300)])).toBeNull();
    expect(tidyTarget([], [card('a', 0, 0)])).toBeNull();
  });

  it('tidies inside a single group and fits the group around them', () => {
    const nodes = [frame('g', 0, 0, 900, 900), card('a', 500, 600, 100, 80, 'g'), card('b', 100, 400, 100, 80, 'g')];
    const out = apply(nodes, ['g']);
    expect(out.get('g')).toMatchObject({ x: 0, y: 0, w: GROUP_PAD * 2 + 200 + TIDY_GAP, h: GROUP_HEADER + 80 + GROUP_PAD });
    expect(out.get('b')).toMatchObject({ x: GROUP_PAD, y: GROUP_HEADER });
    expect(out.get('a')).toMatchObject({ x: GROUP_PAD + 100 + TIDY_GAP, y: GROUP_HEADER });
  });

  it('carries a group’s members when the group moves', () => {
    const nodes = [card('a', 0, 0), frame('g', 600, 400, 300, 200), card('m', 650, 480, 100, 80, 'g')];
    const out = apply(nodes, ['a', 'g']);
    const g = out.get('g')!;
    const m = out.get('m')!;
    expect(m.x - g.x).toBe(50);
    expect(m.y - g.y).toBe(80);
  });

  it('ignores members of a selected group, which move with it', () => {
    const nodes = [card('a', 0, 0), frame('g', 600, 400, 300, 200), card('m', 650, 480, 100, 80, 'g')];
    const t = tidyTarget(['a', 'g', 'm'], nodes);
    expect(t?.kind === 'sets' && t.sets[0].set.map((n) => n.id)).toEqual(['a', 'g']);
  });

  it('tidies cards in different groups separately, and grows a group to hold its cards', () => {
    const nodes = [
      frame('g', 0, 0, 200, 200),
      card('a', 20, 60, 100, 80, 'g'),
      card('b', 60, 100, 100, 80, 'g'),
      card('c', 40, 120, 100, 80, 'g'),
      card('x', 1000, 0),
      card('y', 1010, 10),
    ];
    const out = apply(nodes, ['a', 'b', 'c', 'x', 'y']);
    // x and y stay near where they were, not pulled into the group.
    expect(out.get('x')!.x).toBeGreaterThanOrEqual(1000);
    // The group grew to hold its tidied cards.
    const g = out.get('g')!;
    for (const id of ['a', 'b', 'c']) {
      const n = out.get(id)!;
      expect(n.x + n.w + GROUP_PAD).toBeLessThanOrEqual(g.x + g.w);
      expect(n.y + n.h + GROUP_PAD).toBeLessThanOrEqual(g.y + g.h);
    }
  });

  it('grows the groups holding a tidied group', () => {
    const nodes = [
      frame('outer', 0, 0, 300, 250),
      frame('inner', 20, 60, 260, 170, 'outer'),
      card('a', 40, 120, 200, 80, 'inner'),
      card('b', 40, 130, 200, 80, 'inner'),
      card('c', 40, 140, 200, 80, 'inner'),
      card('d', 40, 150, 200, 80, 'inner'),
    ];
    const out = apply(nodes, ['inner']);
    const inner = out.get('inner')!;
    const outer = out.get('outer')!;
    expect(outer.x + outer.w).toBeGreaterThanOrEqual(inner.x + inner.w + GROUP_PAD);
    expect(outer.y + outer.h).toBeGreaterThanOrEqual(inner.y + inner.h + GROUP_PAD);
  });

  it('writes whole numbers only', () => {
    const nodes = [card('a', 0.4, 0.3, 100.5, 80.2), card('b', 300.7, 0.1, 99.6, 80)];
    for (const patch of planTidy(['a', 'b'], nodes)!.values())
      for (const v of Object.values(patch)) expect(Number.isInteger(v)).toBe(true);
  });
});
