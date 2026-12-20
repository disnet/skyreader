import { describe, expect, it } from 'vitest';
import { COLUMN_GAP, MAX_COLUMN, pageAt, pageCount, pageLayout } from './paging';

describe('pageLayout', () => {
  it('is one column on a narrow screen, as wide as it fits', () => {
    expect(pageLayout(360)).toEqual({ columns: 1, columnWidth: 360, pageWidth: 360, step: 360 + COLUMN_GAP });
  });
  it('caps a single column at a readable width', () => {
    expect(pageLayout(800).columnWidth).toBe(MAX_COLUMN);
    expect(pageLayout(800).columns).toBe(1);
  });
  it('is a spread of two on a wide screen, turned together', () => {
    const l = pageLayout(1400);
    expect(l.columns).toBe(2);
    expect(l.columnWidth).toBe(MAX_COLUMN);
    expect(l.pageWidth).toBe(2 * MAX_COLUMN + COLUMN_GAP);
    expect(l.step).toBe(l.pageWidth + COLUMN_GAP);
  });
});

describe('pageCount', () => {
  const l = pageLayout(500);
  it('counts a flow exactly one page wide as one page', () => {
    expect(pageCount(l.pageWidth, l)).toBe(1);
  });
  it('counts each further page', () => {
    expect(pageCount(l.pageWidth + l.step, l)).toBe(2);
    expect(pageCount(l.pageWidth + 2 * l.step, l)).toBe(3);
  });
  it('never counts fewer than one', () => {
    expect(pageCount(0, l)).toBe(1);
  });
});

describe('pageAt', () => {
  const l = pageLayout(500);
  it('finds the page an offset into the flow is on', () => {
    expect(pageAt(0, l)).toBe(0);
    expect(pageAt(l.step, l)).toBe(1);
    expect(pageAt(l.step * 2 + 100, l)).toBe(2);
  });
  it('counts the gap before a page as that page', () => {
    expect(pageAt(l.step - 10, l)).toBe(1);
  });
});
