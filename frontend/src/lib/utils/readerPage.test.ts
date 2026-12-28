import { describe, expect, it } from 'vitest';
import { PAGE_EDGE, listFits, pageLayout } from './readerPage';

describe('pageLayout', () => {
  it('keeps the page, its notes and the spines inside the window', () => {
    for (let w = 851; w <= 2600; w += 7) {
      for (let others = 0; others <= 5; others++) {
        const l = pageLayout(w, others);
        const end = l.notesEnd + l.spines * 58;
        expect(l.left).toBeGreaterThanOrEqual(PAGE_EDGE - 1);
        expect(end).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
        expect(l.notesEnd - l.left - l.width).toBeGreaterThanOrEqual(180);
      }
    }
  });

  it('shows the whole Desk on a laptop, and gives the spines up first when narrow', () => {
    expect(pageLayout(1440, 5)).toMatchObject({ width: 736, spines: 5 });
    expect(pageLayout(1000, 5)).toMatchObject({ width: 736, spines: 0 });
    expect(pageLayout(860, 5)).toMatchObject({ width: 632, spines: 0, pad: 40 });
  });

  it('makes room for a place beside it, on a window wide enough', () => {
    expect(listFits(1087)).toBe(false);
    for (const w of [1088, 1280, 1440, 1920]) {
      expect(listFits(w)).toBe(true);
      const l = pageLayout(w, 5, true);
      expect(l.listLeft).toBeGreaterThanOrEqual(PAGE_EDGE - 1);
      expect(l.left - l.listLeft).toBe(320);
      expect(l.width).toBeGreaterThanOrEqual(540);
      expect(l.notesEnd + l.spines * 58).toBeLessThanOrEqual(w - PAGE_EDGE + 1);
    }
  });
});
