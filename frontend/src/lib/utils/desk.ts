// The Desk: the pieces a reader has open, to flip between.
//
// Pure list logic, kept apart from the store (`stores/desk.svelte.ts`) so it's
// tested without Svelte. A Desk entry names a reader item by its display key
// (the `?read=` key) and carries just enough to draw a row while the item itself
// isn't loaded: its title, its source, and the keys its reading position may be
// filed under (`readProgressKeys`), so a row can show how far through it is.

/** How many recently opened pieces to remember, for the back-and-forth toggle. */
const RECENT_LIMIT = 2;

export interface DeskEntry {
  key: string;
  title: string;
  source: string;
  /** Every key the item's `readProgress` may live under; `[key]` at the least. */
  progressKeys: string[];
  /**
   * Here though it was archived already (working from the Archive), so being
   * archived doesn't take it off.
   */
  fromArchive?: boolean;
  /**
   * Opened, and not kept yet: the next piece opened takes its place. There's one at
   * most. The rest stay until they're taken off.
   */
  loose?: boolean;
  /** Loose because the reader unpinned it, so going on from it doesn't pin it again. */
  unpinned?: boolean;
  /**
   * Its `desk` label: the key it's filed under, and the place it gives. Set once the
   * piece is on the reader's other devices too; with that label gone, so is the piece.
   */
  pin?: { key: string; place: number };
}

const STORAGE_PREFIX = 'skyreader-desk:';

/** Where an account's Desk is kept on this device. */
export function deskStorageKey(owner: string): string {
  return STORAGE_PREFIX + owner;
}

/** Forget every account's Desk on this device (signing out clears local data). */
export function clearStoredDesks() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // No storage to clear.
  }
}

/** Every key that says which piece it is. */
export const pieceKeys = (e: DeskEntry): string[] => [e.key, ...e.progressKeys];

export interface DeskState {
  /** Pieces on the Desk, the newest first unless the reader arranged them. */
  entries: DeskEntry[];
  /** Pieces opened in the reader, most recent first. */
  recent: DeskEntry[];
}

export const EMPTY_DESK: DeskState = { entries: [], recent: [] };

/** Whether two rows are the same piece: a feed article and its save have different keys. */
export function samePiece(a: DeskEntry, b: DeskEntry): boolean {
  return a.key === b.key || a.progressKeys.some((k) => b.progressKeys.includes(k));
}

/**
 * Where `entry` goes among `entries` to lie as it stands in `row`, the reader's
 * row of open pieces: after the nearest one before it. -1 when it isn't in it.
 */
function placeInRow(
  entries: readonly DeskEntry[],
  entry: DeskEntry,
  row: readonly DeskEntry[]
): number {
  const at = row.findIndex((e) => samePiece(e, entry));
  if (at < 0) return -1;
  for (const before of row.slice(0, at).reverse()) {
    const place = entries.findIndex((e) => samePiece(e, before));
    if (place >= 0) return place + 1;
  }
  return 0;
}

/**
 * Add `entry` right after the piece `after`, or where it stands in `row`, or
 * first. One there already keeps its place, and is refreshed. It's kept, unless
 * `entry` says it's loose.
 */
export function addToDesk(
  state: DeskState,
  entry: DeskEntry,
  row: readonly DeskEntry[] = [],
  after?: DeskEntry
): DeskState {
  const at = state.entries.findIndex((e) => samePiece(e, entry));
  if (at >= 0) return { ...state, entries: state.entries.with(at, entry) };
  const on = after ? state.entries.findIndex((e) => samePiece(e, after)) : -1;
  const place = on >= 0 ? on + 1 : Math.max(0, placeInRow(state.entries, after ?? entry, row));
  return { ...state, entries: state.entries.toSpliced(place, 0, entry) };
}

/** Put `entry` at place `at`, moving it there when it's on already. */
export function placeOnDesk(state: DeskState, entry: DeskEntry, at: number): DeskState {
  const others = state.entries.filter((e) => e.key !== entry.key);
  return { ...state, entries: others.toSpliced(at, 0, entry) };
}

/** The Desk in the order its pieces stand in `row`; any not in it come last. */
export function arrangeDesk(state: DeskState, row: readonly DeskEntry[]): DeskState {
  const place = (entry: DeskEntry) => {
    const at = row.findIndex((e) => samePiece(e, entry));
    return at < 0 ? row.length : at;
  };
  const entries = state.entries.toSorted((a, b) => place(a) - place(b));
  return entries.every((e, i) => e === state.entries[i]) ? state : { ...state, entries };
}

/** Lay down a piece just opened: loose, in place of the loose one before it. */
export function layOnDesk(
  state: DeskState,
  entry: DeskEntry,
  row: readonly DeskEntry[] = [],
  after?: DeskEntry
): DeskState {
  if (state.entries.some((e) => samePiece(e, entry))) return state;
  const kept = { ...state, entries: state.entries.filter((e) => !e.loose) };
  return addToDesk(kept, { ...entry, loose: true }, row, after);
}

/** Make a piece there the loose one, in place of any other; `unpinned` if the reader said so. */
export function loosenOnDesk(state: DeskState, entry: DeskEntry, unpinned = false): DeskState {
  const entries = state.entries
    .filter((e) => !e.loose || samePiece(e, entry))
    .map((e) => (samePiece(e, entry) ? { ...e, loose: true, ...(unpinned && { unpinned }) } : e));
  return { ...state, entries };
}

/** One put back stays: another may be loose by now. */
export const asKept = ({ loose: _, unpinned: __, ...entry }: DeskEntry): DeskEntry => entry;

export function removeFromDesk(state: DeskState, key: string): DeskState {
  if (!state.entries.some((e) => e.key === key)) return state;
  return { ...state, entries: state.entries.filter((e) => e.key !== key) };
}

/** What the × on a piece is called: only a pinned one can be unpinned. */
export const offLabel = (entry: { loose?: boolean }) => (entry.loose ? 'Close' : 'Unpin');

/** "3 more pinned", or "3 more" when one of them is the loose one. */
export const moreLabel = (entries: readonly { loose?: boolean }[]) =>
  `${entries.length} more${entries.some((e) => e.loose) ? '' : ' pinned'}`;

/** Put `gone` back where they were `before` they were taken off, after what's come since. */
export function putBack(
  state: DeskState,
  gone: readonly DeskEntry[],
  before: readonly DeskEntry[]
): DeskState {
  const now = (e: DeskEntry) => state.entries.find((o) => samePiece(o, e));
  const were = before.flatMap((e) => now(e) ?? (gone.includes(e) ? [asKept(e)] : []));
  const since = state.entries.filter((e) => !were.includes(e));
  return { ...state, entries: [...since, ...were] };
}

/**
 * Note that `entry` is now open in the reader. It moves to the front of the
 * recent list, and its Desk entry picks up its fresher title, and its key where
 * the piece has been saved since.
 */
export function noteOpened(state: DeskState, entry: DeskEntry): DeskState {
  if (state.recent[0]?.key === entry.key && sameEntry(state.recent[0], entry)) return state;
  const recent = [entry, ...state.recent.filter((e) => !samePiece(e, entry))].slice(
    0,
    RECENT_LIMIT
  );
  const at = state.entries.findIndex((e) => samePiece(e, entry));
  if (at < 0) return { ...state, recent };
  const same = state.entries.filter((e) => samePiece(e, entry));
  const entries = state.entries.filter((e, i) => i === at || !samePiece(e, entry));
  entries[at] = {
    ...asKept(entry),
    fromArchive: state.entries[at].fromArchive,
    ...(same.every((e) => e.loose) && { loose: true }),
    ...(same.every((e) => e.unpinned) && { unpinned: true }),
  };
  return { entries, recent };
}

/** `next` with each piece's pin as it was: rows are made anew when a piece is opened or moved. */
export function carryPins(next: DeskEntry[], before: readonly DeskEntry[]): DeskEntry[] {
  const theirs = new Set(next.flatMap((e) => (e.pin ? [e.pin.key] : [])));
  return next.map((e) => {
    if (e.pin) return e;
    // Another save of the same page is the same piece too: its pin is its own.
    const were = before.filter((b) => b.pin && !theirs.has(b.pin.key) && samePiece(b, e));
    const pin = (were.find((b) => b.key === e.key) ?? were[0])?.pin;
    return pin ? { ...e, pin } : e;
  });
}

/**
 * The places that put `pieces` in the order they're given in: the ones they have
 * (`place`), but for as few as possible, which go between those around them. Two at
 * the same place stand by `id`.
 */
export function deskPlaces(pieces: readonly { place?: number; id: string }[]): number[] {
  // The longest run already in order stays. `best[i]`: the longest one ending at i.
  const best: { length: number; before: number }[] = [];
  let last = -1;
  pieces.forEach((piece, i) => {
    best.push({ length: piece.place === undefined ? 0 : 1, before: -1 });
    if (piece.place === undefined) return;
    for (let j = 0; j < i; j++) {
      const inOrder = pieces[j].place !== undefined && byPlace(pieces[j], piece) < 0;
      if (inOrder && best[j].length >= best[i].length)
        best[i] = { length: best[j].length + 1, before: j };
    }
    if (last < 0 || best[i].length > best[last].length) last = i;
  });
  const places: (number | undefined)[] = pieces.map(() => undefined);
  for (let i = last; i >= 0; i = best[i].before) places[i] = pieces[i].place;

  for (let from = 0; from < places.length; from++) {
    if (places[from] !== undefined) continue;
    let to = from;
    while (to < places.length && places[to] === undefined) to++;
    const [left, right] = [places[from - 1], places[to]];
    const step = left === undefined || right === undefined ? 1 : (right - left) / (to - from + 1);
    const start = left ?? (right === undefined ? -1 : right - (to - from) - 1);
    for (let i = from; i < to; i++) {
      const place = start + step * (i - from + 1);
      // No room left between two: start the count afresh.
      if (place <= (places[i - 1] ?? -Infinity) || (right !== undefined && place >= right))
        return pieces.map((_, n) => n);
      places[i] = place;
    }
  }
  return places as number[];
}

/** The order of two pinned pieces, the same on every device. */
export function byPlace(
  a: { place?: number; id: string },
  b: { place?: number; id: string }
): number {
  return (a.place ?? 0) - (b.place ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A piece on the reader's Desk, as their devices agree on it. */
export interface DeskPin {
  /** Its save. */
  id: string;
  key: string;
  place: number;
  /** Done with since it was pinned: it isn't put here, though one here stays until it's tidied. */
  done: boolean;
  /** Done with before it was pinned, so it's wanted here all the same. Unknown without its save. */
  fromArchive?: boolean;
  /** Its row, for when it isn't here yet. None while its save isn't. */
  entry?: () => DeskEntry;
}

/**
 * The Desk with what the reader's other devices did: `pins`, in order, are what's pinned.
 * One taken off elsewhere goes, unless it's the piece `open` in the reader: that one is
 * loose, and going on from it doesn't pin it again. The loose piece, and those only this
 * device has, stay beside what they were beside. `saveOf` names the save behind a row.
 */
export function takePins(
  state: DeskState,
  pins: readonly DeskPin[],
  saveOf: (entry: DeskEntry) => string | undefined,
  open?: string
): DeskState {
  const saves = new Map(state.entries.map((e) => [e, saveOf(e)]));
  const pinned: DeskEntry[] = [];
  const taken = new Map<DeskEntry, DeskEntry>();
  for (const { id, key, place, done, fromArchive, entry } of pins) {
    const here = state.entries.find(
      (e) => !taken.has(e) && (saves.get(e) === id || e.pin?.key === key)
    );
    if (done && (!here || here.loose)) continue;
    const row = here ?? entry?.();
    if (!row) continue;
    const wanted = done || fromArchive === undefined ? row.fromArchive : fromArchive || undefined;
    const same = here?.pin?.key === key && here.pin.place === place && !here.loose;
    const lies =
      same && here.fromArchive === wanted
        ? here
        : { ...asKept(row), pin: { key, place }, fromArchive: wanted };
    pinned.push(lies);
    if (here) taken.set(here, lies);
  }

  const entries = [...pinned];
  let beside: DeskEntry | undefined;
  let opened: DeskEntry | undefined;
  for (const e of state.entries) {
    let row = e;
    if (taken.has(e)) {
      beside = taken.get(e);
      continue;
    }
    if (e.pin) {
      if (!open || !pieceKeys(e).includes(open)) continue;
      const { pin: _, ...rest } = e;
      row = opened = { ...rest, loose: true, unpinned: true };
    }
    entries.splice(beside ? entries.indexOf(beside) + 1 : 0, 0, row);
    beside = row;
  }
  const next = opened ? entries.filter((e) => !e.loose || e === opened) : entries;
  const same = next.length === state.entries.length && next.every((e, i) => e === state.entries[i]);
  return same ? state : { ...state, entries: next };
}

/** The piece open before `currentKey`, for the toggle: null when there's none. */
export function previousPiece(state: DeskState, currentKey: string): DeskEntry | null {
  return state.recent.find((e) => e.key !== currentKey) ?? null;
}

function sameEntry(a: DeskEntry, b: DeskEntry): boolean {
  return (
    a.key === b.key &&
    a.title === b.title &&
    a.source === b.source &&
    a.progressKeys.length === b.progressKeys.length &&
    a.progressKeys.every((k, i) => k === b.progressKeys[i])
  );
}

function isPin(v: unknown): boolean {
  const pin = v as { key?: unknown; place?: unknown } | null;
  return typeof pin?.key === 'string' && Number.isFinite(pin.place);
}

function isEntry(v: unknown): v is DeskEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.key === 'string' &&
    e.key.length > 0 &&
    typeof e.title === 'string' &&
    typeof e.source === 'string' &&
    Array.isArray(e.progressKeys) &&
    e.progressKeys.every((k) => typeof k === 'string') &&
    (e.fromArchive === undefined || typeof e.fromArchive === 'boolean') &&
    (e.loose === undefined || typeof e.loose === 'boolean') &&
    (e.unpinned === undefined || typeof e.unpinned === 'boolean') &&
    (e.pin === undefined || isPin(e.pin))
  );
}

/** Read a stored Desk back, dropping anything malformed rather than failing. */
export function parseDesk(raw: unknown): DeskState {
  if (!raw || typeof raw !== 'object') return EMPTY_DESK;
  const r = raw as Record<string, unknown>;
  const entries = Array.isArray(r.entries) ? r.entries.filter(isEntry) : [];
  const recent = Array.isArray(r.recent) ? r.recent.filter(isEntry) : [];
  const seen = new Set<string>();
  const loose = entries.find((e) => e.loose);
  return {
    entries: entries
      .filter((e) => !seen.has(e.key) && (seen.add(e.key), true))
      .map((e) => (e.loose && e !== loose ? asKept(e) : e)),
    recent: recent.slice(0, RECENT_LIMIT),
  };
}
