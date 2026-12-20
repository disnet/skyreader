import { describe, expect, it } from 'vitest';
import { byRank, rankAt, rankBetween, spreadRanks, validRank } from './rank';

describe('ranks', () => {
  it('finds a rank between any two', () => {
    const pairs: [string | undefined, string | undefined][] = [
      [undefined, undefined],
      [undefined, '1'],
      ['z', undefined],
      ['a', 'b'],
      ['a', 'a1'],
      ['0001', '0002'],
      ['h', 'hz'],
      ['y', 'z'],
    ];
    for (const [a, b] of pairs) {
      const r = rankBetween(a, b);
      expect(validRank(r)).toBe(true);
      if (a) expect(a < r).toBe(true);
      if (b) expect(r < b).toBe(true);
    }
  });

  it('keeps finding room at the front and the back', () => {
    let lo = rankBetween();
    let hi = lo;
    for (let i = 0; i < 100; i++) {
      const l = rankBetween(undefined, lo);
      const h = rankBetween(hi);
      expect(l < lo && hi < h).toBe(true);
      [lo, hi] = [l, h];
    }
  });

  it('spreads ranks in order', () => {
    for (const n of [1, 2, 35, 36, 200]) {
      const rs = spreadRanks(n);
      expect(rs).toHaveLength(n);
      rs.forEach((r, i) => {
        expect(validRank(r)).toBe(true);
        if (i) expect(rs[i - 1] < r).toBe(true);
      });
    }
  });

  it('moves only the moved note when its neighbours are ranked', () => {
    const items = [{ rank: 'a' }, { rank: 'm' }, { rank: 'z' }];
    // The last one put between the first two.
    const moved = [items[0], items[2], items[1]];
    expect(rankAt(moved, 1)).toBe(true);
    expect(items[0].rank).toBe('a');
    expect(items[1].rank).toBe('m');
    expect('a' < items[2].rank && items[2].rank < 'm').toBe(true);
  });

  it('leaves a note alone that is already in its place', () => {
    expect(rankAt([{ rank: 'a' }, { rank: 'm' }, { rank: 'z' }], 1)).toBe(false);
  });

  it('ranks every note afresh when some have none', () => {
    const items: { rank?: string }[] = [{}, { rank: 'q' }, {}];
    rankAt(items, 2);
    expect(items.every((x) => validRank(x.rank))).toBe(true);
    expect(items[0].rank! < items[1].rank! && items[1].rank! < items[2].rank!).toBe(true);
  });

  it('sorts by rank, then the unranked in the order they came', () => {
    const xs = [{ id: 'u1' }, { id: 'b', rank: 'm' }, { id: 'u2' }, { id: 'a', rank: 'c' }];
    expect(byRank(xs).map((x) => x.id)).toEqual(['a', 'b', 'u1', 'u2']);
  });
});
