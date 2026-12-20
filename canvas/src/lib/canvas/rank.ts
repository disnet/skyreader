/**
 * Where a card's attached notes sit in its stack, as a rank every member's
 * copy agrees on: a short string of base-36 digits, compared as text, read
 * as a fraction (so "h" is just under a half). There is always room for one
 * more between two of them, so moving a note changes only that note's rank.
 * A rank never ends in "0": "a" and "a0" would be the same place.
 */

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
/** Longer than this, and the card's notes are ranked afresh rather than squeezed in again. */
export const RANK_MAX = 32;
const RANK = /^[0-9a-z]*[1-9a-z]$/;

export const validRank = (x: unknown): x is string => typeof x === 'string' && x.length <= RANK_MAX && RANK.test(x);

/** A rank after `a` and before `b` (either may be missing, meaning the start or the end). `a` < `b`. */
export function rankBetween(a = '', b?: string): string {
  if (b !== undefined) {
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + rankBetween(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]) : 0;
  const db = b !== undefined ? DIGITS.indexOf(b[0]) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)];
  if (b && b.length > 1) return b.slice(0, 1);
  return DIGITS[da] + rankBetween(a.slice(1));
}

/** `count` ranks, evenly spread and in order. */
export function spreadRanks(count: number): string[] {
  let width = 1;
  while (36 ** width < count + 1) width++;
  width++;
  const span = 36 ** width;
  return Array.from({ length: count }, (_, i) =>
    Math.round(((i + 1) * span) / (count + 1))
      .toString(36)
      .padStart(width, '0')
      .replace(/0+$/, ''),
  );
}

/**
 * Give the note at `index` a rank that puts it where it is in `items`. Only it
 * changes, unless any other note on the card has no rank (written before ranks
 * were), the others are out of order, or no room is left: then every note,
 * resolved ones and other members' included, gets a new one. That happens
 * once for a card of older notes. Returns whether any rank changed.
 */
export function rankAt(items: { rank?: string }[], index: number): boolean {
  const others = items.filter((_, i) => i !== index).map((x) => x.rank);
  const ordered = others.every((r, i) => validRank(r) && (i === 0 || others[i - 1]! < r));
  if (ordered) {
    const [lo, hi, own] = [items[index - 1]?.rank, items[index + 1]?.rank, items[index].rank];
    // Already in its place.
    if (validRank(own) && (!lo || lo < own) && (!hi || own < hi)) return false;
    const r = rankBetween(lo, hi);
    if (r.length <= RANK_MAX) {
      const changed = items[index].rank !== r;
      items[index].rank = r;
      return changed;
    }
  }
  const ranks = spreadRanks(items.length);
  let changed = false;
  items.forEach((x, i) => {
    if (x.rank !== ranks[i]) changed = true;
    x.rank = ranks[i];
  });
  return changed;
}

/** Ranked notes in rank order (ties by id), then any without a rank, in the order they came. */
export function byRank<T extends { id: string; rank?: string }>(items: T[]): T[] {
  const ranked = items.filter((x) => x.rank).sort((a, b) => (a.rank! < b.rank! ? -1 : a.rank! > b.rank! ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...ranked, ...items.filter((x) => !x.rank)];
}
