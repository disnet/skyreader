// The row the reader's page stands in (the new desktop design): every piece on the
// Desk keeps its place in it while the reader is up, open as a page or closed as a
// spine, so going from one to another closes this one and opens that one where
// they stand. Pure: `ReaderPages` keeps the row.
import { pieceKeys, samePiece, type DeskEntry } from './desk';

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
  // Looked up by key: a Desk can hold hundreds.
  const known = new Map<string, DeskEntry>();
  const find = (e: DeskEntry) => pieceKeys(e).flatMap((k) => known.get(k) ?? [])[0];
  const learn = (e: DeskEntry) => pieceKeys(e).forEach((k) => known.has(k) || known.set(k, e));
  for (const entry of [...open, ...desk]) if (!find(entry)) learn(entry);
  const next = row.map((e) => find(e) ?? e);

  // One put on the Desk goes where it lies there: before the one after it.
  const placed = new Set(next);
  const before = new Map<DeskEntry, DeskEntry[]>();
  let waiting: DeskEntry[] = [];
  for (const entry of desk) {
    const here = find(entry) ?? entry;
    if (!placed.has(here)) waiting.push(here);
    else if (waiting.length) {
      before.set(here, [...(before.get(here) ?? []), ...waiting]);
      waiting = [];
    }
  }
  const all = [...next.flatMap((e) => [...(before.get(e) ?? []), e]), ...waiting];

  const place = (e: DeskEntry) => all.findIndex((o) => samePiece(o, e));
  for (const entry of open) {
    if (place(entry) < 0) all.splice(from ? place(from) + 1 : 0, 0, entry);
  }
  const seen = new Set<string>();
  return all.filter((e) => {
    const again = pieceKeys(e).some((k) => seen.has(k));
    pieceKeys(e).forEach((k) => seen.add(k));
    return !again;
  });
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
 * The spines either side of what's open, and between two open pages: the first
 * `most` of the row. The rest are out of sight, past its end.
 */
export function spinesAround(
  row: readonly DeskEntry[],
  open: readonly DeskEntry[],
  most: number
): { before: DeskEntry[]; between: DeskEntry[]; after: DeskEntry[] } {
  const isOpen = (e: DeskEntry) => open.some((o) => samePiece(o, e));
  const shown = row.filter((e) => !isOpen(e)).slice(0, most);
  const first = row.findIndex(isOpen);
  const last = row.findLastIndex(isOpen);
  const from = (a: number, b: number) => row.slice(a, b).filter((e) => shown.includes(e));
  return {
    before: from(0, Math.max(0, first)),
    between: from(Math.max(0, first), last + 1),
    after: from(last + 1, row.length),
  };
}

/**
 * What stands in the `slots` beside the page, with `others` pieces for them: the
 * empty place before them all, as many as fit, and past them the rest in one.
 */
export function shareSlots(
  slots: number,
  others: number,
  withEmpty: boolean
): { empty: boolean; pieces: number; rest: boolean } {
  const empty = withEmpty && slots > (others > 0 ? 1 : 0);
  const room = slots - (empty ? 1 : 0);
  if (others <= room) return { empty, pieces: others, rest: false };
  return { empty, pieces: Math.max(0, room - 1), rest: room > 0 };
}
