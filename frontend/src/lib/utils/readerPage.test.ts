import { describe, expect, it } from 'vitest';
import {
  PAGE_EDGE,
  foldedLayout,
  fullLayout,
  keepsTwo,
  listFits,
  pageLayout,
  pairFits,
  spineWidth,
  withSpinesBefore,
} from './readerPage';

describe('pageLayout', () => {
  it('keeps the page, its notes and the spines inside the window', () => {
    for (let w = 851; w <= 2600; w += 7) {
      for (let others = 0; others <= 5; others++) {
        const l = pageLayout(w, others);
        const end = l.notesEnd + l.spines * l.pitch;
        expect(l.left).toBeGreaterThanOrEqual(PAGE_EDGE - 1);
        expect(end).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
        expect(l.notesEnd - l.left - l.width).toBeGreaterThanOrEqual(180);
      }
    }
  });

  it('shows the whole Desk on a laptop, and gives the spines up first when narrow', () => {
    expect(pageLayout(1440, 5)).toMatchObject({ width: 736, spines: 5 });
    expect(pageLayout(980, 5)).toMatchObject({ width: 736, spines: 0 });
    expect(pageLayout(860, 5)).toMatchObject({ width: 632, spines: 0, pad: 40 });
  });

  it('thins the spines when there are many, before it leaves any out', () => {
    expect(pageLayout(1440, 8)).toMatchObject({ spines: 8, pitch: 58 });
    expect(pageLayout(1440, 12)).toMatchObject({ spines: 12, pitch: 39 });
    expect(pageLayout(1440, 40)).toMatchObject({ spines: 13, pitch: 36 });
    expect(spineWidth(58)).toBe(46);
    expect(spineWidth(36)).toBe(28);
  });

  it('lays two pages side by side, whole, wherever they fit', () => {
    expect(pairFits(1103, false)).toBe(false);
    expect(pairFits(1423, true)).toBe(false);
    for (const list of [false, true]) {
      for (let w = list ? 1424 : 1104; w <= 2600; w += 7) {
        expect(pairFits(w, list)).toBe(true);
        for (let others = 0; others <= 5; others++) {
          const l = pageLayout(w, others, list, true);
          expect(l.listLeft).toBeGreaterThanOrEqual(PAGE_EDGE - 1);
          expect(l.width).toBeGreaterThanOrEqual(520);
          expect(l.second! - l.left - l.width).toBe(16);
          expect(l.notesEnd).toBe(l.second! + l.width);
          expect(l.notesEnd + l.spines * l.pitch).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
        }
      }
    }
    // A window that keeps two has room for them with a list beside.
    expect(keepsTwo(1699)).toBe(false);
    expect(pairFits(1700, true)).toBe(true);
  });

  it('makes way for spines before the pages and between them', () => {
    const bare = pageLayout(1920, 4, false, true);
    const l = withSpinesBefore(bare, 1, 2);
    expect(l.left).toBe(bare.left + 58);
    expect(l.second! - l.left - l.width).toBe(16 + 2 * 58);
    expect(l.notesEnd).toBe(l.second! + l.width);
    expect(l.notesEnd + 58).toBeLessThanOrEqual(1920 - PAGE_EDGE + 1);
  });

  it('puts a full screen page in the middle, once its notes fit beside it there', () => {
    expect(fullLayout(1440)).toMatchObject({ left: 352, width: 736, notesEnd: 1358 });
    for (let w = 851; w <= 2600; w += 7) {
      const l = fullLayout(w);
      expect(l.notesEnd - l.left - l.width).toBeGreaterThanOrEqual(180);
      expect(l.notesEnd).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
    }
  });

  it('makes room for a place beside it, on a window wide enough', () => {
    expect(listFits(1087)).toBe(false);
    for (const w of [1088, 1280, 1440, 1920]) {
      expect(listFits(w)).toBe(true);
      const l = pageLayout(w, 5, true);
      expect(l.listLeft).toBeGreaterThanOrEqual(PAGE_EDGE - 1);
      expect(l.left - l.listLeft).toBe(320);
      expect(l.width).toBeGreaterThanOrEqual(540);
      expect(l.notesEnd + l.spines * l.pitch).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
    }
  });
});

describe('foldedLayout', () => {
  it('starts the row where it was with the page open, inside the window', () => {
    for (let w = 851; w <= 2600; w += 7) {
      for (const list of [false, listFits(w)]) {
        for (let others = 1; others <= 40; others += 3) {
          const l = foldedLayout(w, others, list);
          const open = pageLayout(w, others - 1, list);
          expect(l).toMatchObject({ left: open.left, listLeft: open.listLeft, width: open.width });
          expect(l.spines).toBeGreaterThanOrEqual(Math.min(others, open.spines + 1));
          expect(l.left + l.spines * l.pitch - 12).toBeLessThanOrEqual(w - PAGE_EDGE);
        }
      }
    }
  });
});
