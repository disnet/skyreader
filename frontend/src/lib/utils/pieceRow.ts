// The row the reader's page stands in (the new desktop design): every piece on the
// Desk keeps its place in it while the reader is up, open as a page or closed as a
// spine, so going from one to another closes this one and opens that one where
// they stand. Pure: `ReaderPages` keeps the row.
import { samePiece, type DeskEntry } from './desk';

/**
 * The row as it is now. One seen before keeps its place, even off the Desk for a
 * moment (it's put there once it's left). A piece just opened comes first, or after
 * `from`, the page whose link it is.
 */
export function keepRow(
  row: readonly DeskEntry[],
  desk: readonly DeskEntry[],
  open: readonly DeskEntry[],
  from?: DeskEntry
): DeskEntry[] {
  const fresh = (e: DeskEntry) => [...open, ...desk].find((o) => samePiece(o, e)) ?? e;
  const next = row.map(fresh);
  const place = (e: DeskEntry) => next.findIndex((o) => samePiece(o, e));
  for (const entry of desk) if (place(entry) < 0) next.push(entry);
  for (const entry of open) {
    if (place(entry) < 0) next.splice(from ? place(from) + 1 : 0, 0, entry);
  }
  return next.filter((e, i) => place(e) === i);
}

/** Something drawn in the row, px from the window's left. */
export interface Drawn {
  entry: DeskEntry;
  left: number;
  width: number;
}

/**
 * Where a piece held at `held` goes among the `others` drawn, in order, when `at` of
 * them are before it now: its leading edge has to be past the middle of one to pass it.
 */
export function slotFor(held: Drawn, others: readonly Drawn[], at: number): number {
  const middle = (o: Drawn) => o.left + o.width / 2;
  const before = others.slice(0, at).filter((o) => middle(o) <= held.left).length;
  if (before < at) return before;
  return at + others.slice(at).filter((o) => middle(o) < held.left + held.width).length;
}

/** The row with `piece` at `slot` among the `others` drawn; one not drawn keeps its place. */
export function moveInRow(
  row: readonly DeskEntry[],
  piece: DeskEntry,
  others: readonly DeskEntry[],
  slot: number
): DeskEntry[] {
  const kept = row.filter((e) => !samePiece(e, piece));
  const place = (e?: DeskEntry) => (e ? kept.findIndex((o) => samePiece(o, e)) : -1);
  const at = slot > 0 ? place(others[slot - 1]) + 1 : place(others[0]);
  return kept.toSpliced(Math.max(0, at), 0, piece);
}

/**
 * The spines either side of what's open, and between two open pages, at most
 * `most`: the furthest go first, and those between last.
 */
export function spinesAround(
  row: readonly DeskEntry[],
  open: readonly DeskEntry[],
  most: number
): { before: DeskEntry[]; between: DeskEntry[]; after: DeskEntry[] } {
  const isOpen = (e: DeskEntry) => open.some((o) => samePiece(o, e));
  const first = row.findIndex(isOpen);
  if (first < 0) return { before: [], between: [], after: row.slice(0, most) };
  const before = row.slice(0, first);
  const last = row.findLastIndex(isOpen);
  const between = row.slice(first, last).filter((e) => !isOpen(e));
  const after = row.slice(last + 1);
  while (before.length + between.length + after.length > most) {
    if (before.length > after.length) before.shift();
    else if (after.length) after.pop();
    else between.pop();
  }
  return { before, between, after };
}
