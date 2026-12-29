import { describe, expect, it } from 'vitest';
import { GAP, PIECE, SPINE, SPINE_GAP, homeDeskLayout } from './homeDesk';

/** From the first page's left to the empty place's right. */
function takes(count: number, { open, spine, scroll }: ReturnType<typeof homeDeskLayout>) {
  const closed = count - open;
  const spines = closed ? (scroll ?? closed * (spine + SPINE_GAP) - SPINE_GAP) + GAP : 0;
  return open * (PIECE + GAP) + spines + SPINE;
}

describe('homeDeskLayout', () => {
  it('opens every piece while there is room', () => {
    expect(homeDeskLayout(1360, 0, true)).toEqual({ open: 0, spine: 46, scroll: null });
    expect(homeDeskLayout(1360, 3, true)).toEqual({ open: 3, spine: 46, scroll: null });
  });

  it('closes them from the right until two are open, then thins the spines, then scrolls', () => {
    expect(homeDeskLayout(1360, 4, true)).toEqual({ open: 3, spine: 46, scroll: null });
    expect(homeDeskLayout(1360, 8, true)).toEqual({ open: 3, spine: 46, scroll: null });
    expect(homeDeskLayout(1360, 9, true)).toEqual({ open: 2, spine: 46, scroll: null });
    expect(homeDeskLayout(1360, 13, true)).toEqual({ open: 2, spine: 46, scroll: null });
    const many = homeDeskLayout(1360, 19, true);
    expect(many).toMatchObject({ open: 2, scroll: null });
    expect(many.spine).toBeLessThan(46);
    expect(homeDeskLayout(1360, 20, true)).toMatchObject({ open: 2, spine: 28 });
    expect(homeDeskLayout(1360, 20, true).scroll).not.toBeNull();
  });

  it('never runs past the row, nor hides a piece without a way to it', () => {
    for (let w = 560; w <= 2600; w += 13) {
      for (const count of [1, 2, 3, 5, 8, 13, 21, 60]) {
        const layout = homeDeskLayout(w, count, true);
        expect(takes(count, layout)).toBeLessThanOrEqual(w);
        expect(layout.open).toBeGreaterThanOrEqual(1);
        expect(layout.spine).toBeGreaterThanOrEqual(28);
      }
    }
  });
});
