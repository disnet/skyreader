/**
 * The Read view's pages: the text flows into CSS columns one page tall, and a
 * turn slides the flow by a page. On a wide screen a page is a spread of two
 * columns, turned together, the way Skyreader's own paged reader does.
 */

/** A column's widest, for a comfortable line. */
export const MAX_COLUMN = 640;
/** Room between columns, and between one page and the next. */
export const COLUMN_GAP = 64;
/** Wide enough for two columns of at least this each. */
const MIN_SPREAD_COLUMN = 420;

export interface PageLayout {
  columns: 1 | 2;
  /** One column's width. */
  columnWidth: number;
  /** The page's width: its columns and the gap between them. */
  pageWidth: number;
  /** How far one turn moves the flow. */
  step: number;
}

/** Pages for a text area `width` pixels wide (padding already taken off). */
export function pageLayout(width: number): PageLayout {
  const w = Math.max(160, Math.floor(width));
  const columns = w >= 2 * MIN_SPREAD_COLUMN + COLUMN_GAP ? 2 : 1;
  const columnWidth = Math.min(MAX_COLUMN, Math.floor((w - (columns - 1) * COLUMN_GAP) / columns));
  const pageWidth = columns * columnWidth + (columns - 1) * COLUMN_GAP;
  return { columns, columnWidth, pageWidth, step: pageWidth + COLUMN_GAP };
}

/** How many pages a flow `scrollWidth` wide fills. */
export function pageCount(scrollWidth: number, layout: PageLayout): number {
  return Math.max(1, Math.ceil((scrollWidth + COLUMN_GAP - 1) / layout.step));
}

/** The page an offset into the flow (from its left edge, unturned) falls on. */
export function pageAt(offset: number, layout: PageLayout): number {
  return Math.max(0, Math.floor((offset + COLUMN_GAP / 2) / layout.step));
}
