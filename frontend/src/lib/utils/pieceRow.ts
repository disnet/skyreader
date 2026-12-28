// The row the reader's page stands in (the new desktop design): every piece on the
// Desk keeps its place in it while the reader is up, open as a page or closed as a
// spine, so going from one to another closes this one and opens that one where
// they stand. Pure: `ReaderPages` keeps the row.
import { samePiece, type DeskEntry } from './desk';

/**
 * The row as it is now. One seen before keeps its place, even off the Desk for a
 * moment (it's put there once it's left). A piece just opened stands after `from`,
 * the one it was opened over.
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
