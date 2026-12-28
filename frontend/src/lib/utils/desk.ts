// The Desk: the few pieces a reader has open in one sitting, to flip between.
//
// Pure list logic, kept apart from the store (`stores/desk.svelte.ts`) so it's
// tested without Svelte. A Desk entry names a reader item by its display key
// (the `?read=` key) and carries just enough to draw a row while the item itself
// isn't loaded: its title, its source, and the keys its reading position may be
// filed under (`readProgressKeys`), so a row can show how far through it is.

/** How many pieces fit on the Desk. A sitting, not a second queue. */
export const DESK_LIMIT = 6;

/** What a full Desk says when asked to take one more. */
export const DESK_FULL_LINE = `The Desk holds ${DESK_LIMIT}. Take one off first.`;

/** How many recently opened pieces to remember, for the back-and-forth toggle. */
const RECENT_LIMIT = 2;

export interface DeskEntry {
  key: string;
  title: string;
  source: string;
  /** Every key the item's `readProgress` may live under; `[key]` at the least. */
  progressKeys: string[];
  /**
   * Put on the Desk already read through or archived (re-reading, or working
   * from the Archive), so being done doesn't take it off again.
   */
  stays?: boolean;
  /**
   * Here because the reader left it, not because they put it here: it makes room when
   * full, the lowest first. (`true` on a Desk stored before they were counted.)
   */
  left?: number | boolean;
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

export interface DeskState {
  /** Pieces put on the Desk, in the order they were put there. */
  entries: DeskEntry[];
  /** Pieces opened in the reader, most recent first. */
  recent: DeskEntry[];
}

export const EMPTY_DESK: DeskState = { entries: [], recent: [] };

/** Whether two rows are the same piece: a feed article and its save have different keys. */
export function samePiece(a: DeskEntry, b: DeskEntry): boolean {
  return a.key === b.key || a.progressKeys.some((k) => b.progressKeys.includes(k));
}

/** The pieces open now, when they aren't just the last one opened: two pages can be. */
type OpenNow = readonly DeskEntry[];

/** Whether a piece makes room on a full Desk: one only left there does, unless it's open now. */
function givesWay(state: DeskState, entry: DeskEntry, open: OpenNow): boolean {
  return !!entry.left && ![...state.recent.slice(0, 1), ...open].some((e) => samePiece(entry, e));
}

/** How many more pieces the Desk can take. */
export function deskRoom(state: DeskState, open: OpenNow = []): number {
  return DESK_LIMIT - state.entries.filter((e) => !givesWay(state, e, open)).length;
}

/** Entries with a place free: on a full Desk, the piece left longest ago goes. Null when none can. */
function withRoom(state: DeskState, open: OpenNow): DeskEntry[] | null {
  if (state.entries.length < DESK_LIMIT) return state.entries;
  const could = state.entries.filter((e) => givesWay(state, e, open));
  if (!could.length) return null;
  const longest = Math.min(...could.map((e) => Number(e.left)));
  const goes = could.findLast((e) => Number(e.left) === longest);
  return state.entries.filter((e) => e !== goes);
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
 * Add `entry` where it stands in `row`, or last, or refresh its title and source
 * when it's already there. Null when full.
 */
export function addToDesk(
  state: DeskState,
  entry: DeskEntry,
  open: OpenNow = [],
  row: readonly DeskEntry[] = []
): DeskState | null {
  const at = state.entries.findIndex((e) => e.key === entry.key);
  if (at >= 0) {
    const entries = [...state.entries];
    entries[at] = { ...entry, stays: entry.stays || state.entries[at].stays };
    return { ...state, entries };
  }
  const entries = withRoom(state, open);
  if (!entries) return null;
  const place = placeInRow(entries, entry, row);
  return { ...state, entries: entries.toSpliced(place < 0 ? entries.length : place, 0, entry) };
}

/** Put `entry` at place `at`, moving it there when it's on already. Null when full. */
export function placeOnDesk(
  state: DeskState,
  entry: DeskEntry,
  at: number,
  open: OpenNow = []
): DeskState | null {
  const was = state.entries.find((e) => e.key === entry.key);
  const kept = was ? state.entries.filter((e) => e !== was) : withRoom(state, open);
  if (!kept) return null;
  // One that made room from before the place moves it along.
  const gone = was ? undefined : state.entries.findIndex((e) => !kept.includes(e));
  const entries = [...kept];
  entries.splice(gone !== undefined && gone >= 0 && gone < at ? at - 1 : at, 0, {
    ...entry,
    stays: entry.stays || was?.stays,
  });
  return { ...state, entries };
}

/**
 * Leaving a page puts it on the Desk where it stands in `row`, or first; one there
 * already keeps its place. Null when there's no room.
 */
export function leaveOnDesk(
  state: DeskState,
  entry: DeskEntry,
  open: OpenNow = [],
  row: readonly DeskEntry[] = []
): DeskState | null {
  const left = Math.max(0, ...state.entries.map((e) => Number(e.left ?? 0))) + 1;
  const was = state.entries.find((e) => samePiece(e, entry));
  if (was) {
    if (!was.left) return state;
    return { ...state, entries: state.entries.map((e) => (e === was ? { ...was, left } : e)) };
  }
  const entries = withRoom(state, open);
  if (!entries) return null;
  const place = Math.max(0, placeInRow(entries, entry, row));
  return { ...state, entries: entries.toSpliced(place, 0, { ...entry, left }) };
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

export function removeFromDesk(state: DeskState, key: string): DeskState {
  if (!state.entries.some((e) => e.key === key)) return state;
  return { ...state, entries: state.entries.filter((e) => e.key !== key) };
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
  const entries = state.entries.filter((e, i) => i === at || !samePiece(e, entry));
  entries[at] = { ...entry, stays: state.entries[at].stays, left: state.entries[at].left };
  return { entries, recent };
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
    (e.stays === undefined || typeof e.stays === 'boolean') &&
    (e.left === undefined || typeof e.left === 'boolean' || typeof e.left === 'number')
  );
}

/** Read a stored Desk back, dropping anything malformed rather than failing. */
export function parseDesk(raw: unknown): DeskState {
  if (!raw || typeof raw !== 'object') return EMPTY_DESK;
  const r = raw as Record<string, unknown>;
  const entries = Array.isArray(r.entries) ? r.entries.filter(isEntry) : [];
  const recent = Array.isArray(r.recent) ? r.recent.filter(isEntry) : [];
  const seen = new Set<string>();
  return {
    entries: entries
      .filter((e) => !seen.has(e.key) && (seen.add(e.key), true))
      .slice(0, DESK_LIMIT),
    recent: recent.slice(0, RECENT_LIMIT),
  };
}
