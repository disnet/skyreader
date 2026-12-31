import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { getItemTitle } from '$lib/utils/displayItem';
import { savedItemDisplayKey, savedItemLabelKeys } from '$lib/utils/dailyMagazine';
import { readProgressKeys } from '$lib/utils/readProgressKeys';
import type { SavedItem } from '$lib/types';
import { FINISHED_FRACTION, progressFraction } from '$lib/utils/shelf';
import {
  EMPTY_DESK,
  addToDesk,
  asKept,
  arrangeDesk,
  deskStorageKey,
  layOnDesk,
  loosenOnDesk,
  noteOpened,
  parseDesk,
  pieceKeys,
  placeOnDesk,
  previousPiece,
  putBack,
  removeFromDesk,
  samePiece,
  type DeskEntry,
  type DeskState,
} from '$lib/utils/desk';
import { auth } from './auth.svelte';
import { itemLabelsStore } from './itemLabels.svelte';
import { savesStore } from './saves.svelte';
import { toastStore } from './toast.svelte';

/**
 * The Desk: the pieces a reader has open, to flip between from inside the
 * reader (its Desk button, or `` ` `` for the piece open before this one).
 *
 * The one opened last lies loose: the next one opened takes its place, unless the
 * reader kept it by going on from it to another, moving or minimizing it, or
 * saying so. One that's kept, or put here on purpose, stays, finished or not,
 * until they take it off, archive it or unsave it.
 *
 * Kept per device, per account, in localStorage: a sitting happens on one
 * screen, and nothing about it needs the server. Switching pieces goes through
 * the reader stack (`switchKeyInReader`), which reopens each at its saved place.
 */

function ownerKey(): string | null {
  return auth.user?.did ?? null;
}

function readStored(owner: string): DeskState {
  try {
    const raw = localStorage.getItem(deskStorageKey(owner));
    return raw ? parseDesk(JSON.parse(raw)) : EMPTY_DESK;
  } catch {
    return EMPTY_DESK;
  }
}

function writeStored(owner: string, state: DeskState) {
  try {
    localStorage.setItem(deskStorageKey(owner), JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the Desk still works for this tab.
  }
}

/** The Desk row for a reader item, from what the reader already knows about it. */
export function deskEntryFor(item: FeedDisplayItem, source: string): DeskEntry {
  return {
    key: item.key,
    title: getItemTitle(item),
    source,
    progressKeys: readProgressKeys(item, (k) => savesStore.find(k)),
  };
}

/** The Desk row for a save. */
export function deskEntryForSave(save: SavedItem, source = ''): DeskEntry {
  return deskEntryFor(
    { type: 'saved', item: save, key: savedItemDisplayKey(save) },
    save.domain?.replace(/^www\./, '') || source
  );
}

/** How far through an entry is, 0–1, or null when it hasn't been started. */
export function deskProgress(entry: DeskEntry): number | null {
  const activity = itemLabelsStore.getReadActivity(entry.progressKeys);
  return progressFraction(activity?.progress);
}

export function isArchived(entry: DeskEntry): boolean {
  return entry.progressKeys.some((k) => itemLabelsStore.isArchived(k));
}

/** Archived since it was put here, so it goes. */
export function isPutAway(entry: DeskEntry): boolean {
  return !entry.fromArchive && isArchived(entry);
}

/** One archived already when it's put here is wanted here all the same. */
const asPut = (entry: DeskEntry): DeskEntry =>
  isArchived(entry) ? { ...asKept(entry), fromArchive: true } : asKept(entry);

export function isFinishedOrArchived(entry: DeskEntry): boolean {
  const fraction = deskProgress(entry);
  return (fraction !== null && fraction >= FINISHED_FRACTION) || isArchived(entry);
}

function createDeskStore() {
  let owner = $state<string | null>(null);
  // The items behind this session's rows. Most keys resolve from the stores, but
  // some pieces exist only in the stack that opened them (a follows link's or a
  // room's extracted page), so a switch back to one needs the item itself. Not
  // persisted: after a reload such a row says it's unavailable.
  const items = new Map<string, FeedDisplayItem>();
  let desk = $state.raw<DeskState>(EMPTY_DESK);
  let row: readonly DeskEntry[] = [];
  // The loose piece that made way last, for a page still open behind another.
  let madeWay: DeskEntry | null = null;
  // The loose piece that's a link's page, and the page the link was in.
  let link: { of: DeskEntry; from: DeskEntry } | null = null;

  $effect.root(() => {
    $effect(() => {
      const next = ownerKey();
      if (next === owner) return;
      owner = next;
      items.clear();
      madeWay = link = null;
      desk = next ? readStored(next) : EMPTY_DESK;
    });
    // Another tab's change: writing over it would take off what was kept there.
    $effect(() => {
      const changed = (e: StorageEvent) => {
        if (owner && e.key === deskStorageKey(owner)) desk = readStored(owner);
      };
      window.addEventListener('storage', changed);
      return () => window.removeEventListener('storage', changed);
    });
  });

  // Taken out of the Library, from wherever that was done.
  savesStore.onRemoved((saves) => {
    const gone = new Set(saves.flatMap(savedItemLabelKeys));
    const entries = desk.entries.filter((e) => !pieceKeys(e).some((k) => gone.has(k)));
    if (entries.length < desk.entries.length) commit({ ...desk, entries });
  });

  function commit(next: DeskState) {
    if (next === desk) return;
    desk = next;
    if (owner) writeStored(owner, next);
  }

  const lying = (entry: DeskEntry) => desk.entries.find((e) => samePiece(e, entry));

  /** Say that `gone` were taken off, with a way back to where they were `before`. */
  function offerBack(gone: DeskEntry[], before: DeskEntry[], text: string) {
    const from = owner;
    toastStore.update(toastStore.add('', 'home'), 'success', text, {
      label: 'Undo',
      run: () => {
        if (owner === from) commit(putBack(desk, gone, before));
      },
    });
  }

  function keep(entry: DeskEntry) {
    const there = lying(entry);
    if (there?.loose) {
      commit({ ...desk, entries: desk.entries.map((e) => (e === there ? asKept(e) : e)) });
    } else if (!there) commit(addToDesk(desk, asPut(entry), row));
  }

  return {
    get entries(): DeskEntry[] {
      return desk.entries;
    },
    has(key: string): boolean {
      return desk.entries.some((e) => e.key === key);
    },
    /** Lay down a piece just opened, loose, right after the one whose link it is. */
    lay(entry: DeskEntry, after?: DeskEntry) {
      if (lying(entry)) return;
      if (!after) link = null;
      madeWay = desk.entries.find((e) => e.loose) ?? null;
      commit(layOnDesk(desk, asPut(entry), row, after));
    },
    /** `entry` was opened from a link in `from`, which has been gone on from. */
    follow(entry: DeskEntry, from: DeskEntry) {
      // One they unpinned stays so, unless the link's page is about to take its place.
      const there = lying(from);
      if (there?.loose && !(there.unpinned && lying(entry))) keep(from);
      link = { of: entry, from };
    },
    /** Keep a piece until it's taken off, putting it here if it isn't. */
    keep,
    /**
     * Let the next piece opened take this one's place. `unpinned` when the reader asked
     * for that: going on from it then doesn't keep it.
     */
    loosen(entry: DeskEntry, unpinned = false) {
      const there = lying(entry);
      if (!there || there.loose) return;
      const before = desk.entries;
      madeWay = before.find((e) => e.loose) ?? null;
      commit(loosenOnDesk(desk, entry, unpinned));
      // There's one loose place, and the reader only touched this piece.
      if (unpinned && madeWay)
        offerBack([madeWay], before, `Took “${madeWay.title}” off your Desk`);
    },
    /**
     * The reader goes on from `entry` to `key`, which keeps it. Going back to the
     * page a link was in leaves the link's page loose, and so does having unpinned it.
     */
    goOn(entry: DeskEntry, key: string) {
      const back = link && samePiece(link.of, entry) && pieceKeys(link.from).includes(key);
      const there = lying(entry);
      if (!back && there?.loose && !there.unpinned) keep(entry);
    },
    isLoose(entry: DeskEntry): boolean {
      return !!lying(entry)?.loose;
    },
    isUnpinned(entry: DeskEntry): boolean {
      return !!lying(entry)?.unpinned;
    },
    /** It's off the Desk because another was opened, not because it was taken off. */
    hasMadeWay(entry: DeskEntry): boolean {
      return !!madeWay && samePiece(madeWay, entry);
    },
    /**
     * Put a piece on the Desk to stay, first unless the reader's row has a place for
     * it, or right after another: the one whose link it is.
     */
    add(entry: DeskEntry, after?: DeskEntry) {
      commit(addToDesk(desk, asPut(entry), row, after));
    },
    /** Put a piece at a given place, or move it there. It stays. */
    place(entry: DeskEntry, at: number) {
      commit(placeOnDesk(desk, asPut(entry), at));
    },
    /**
     * The row already holding this save's page, under any of its keys: the
     * reader puts a piece on under the key it opened it by (a feed article's
     * guid, say), not always the save's.
     */
    entryForSave(save: SavedItem): DeskEntry | undefined {
      const aliases = new Set(savedItemLabelKeys(save));
      return desk.entries.find(
        (e) => aliases.has(e.key) || e.progressKeys.some((k) => aliases.has(k))
      );
    },
    remove(key: string) {
      commit(removeFromDesk(desk, key));
    },
    /** Take several off at once, with a way back. */
    clear(keys: readonly string[]) {
      const gone = desk.entries.filter((e) => keys.includes(e.key));
      if (!gone.length) return;
      const before = desk.entries;
      commit({ ...desk, entries: before.filter((e) => !gone.includes(e)) });
      offerBack(gone, before, `Took ${gone.length} off your Desk`);
    },
    /**
     * Before saves are deleted, which takes them off the Desk: returns how to put
     * back the ones that come back, where they were.
     */
    rememberSaves(saves: readonly SavedItem[]): (back: Set<string>) => void {
      const [from, before] = [owner, desk.entries];
      return (back) => {
        const keys = new Set(
          saves.filter((s) => back.has(s.rkey)).flatMap((s) => savedItemLabelKeys(s))
        );
        const gone = before.filter(
          (e) => pieceKeys(e).some((k) => keys.has(k)) && !lying(e) && !e.loose
        );
        if (gone.length && owner === from) commit(putBack(desk, gone, before));
      };
    },
    /** Whether this piece lies here, under any of its keys. */
    holds(entry: DeskEntry): boolean {
      return desk.entries.some((e) => samePiece(e, entry));
    },
    /**
     * The order they stand in in the reader (the new desktop design), kept here too.
     * Returns how to forget it.
     */
    setRow(entries: readonly DeskEntry[]): () => void {
      row = entries;
      return () => {
        if (row === entries) row = [];
      };
    },
    /** The reader moved a piece along: the Desk lies in the row's order. */
    arrange(entries: readonly DeskEntry[]) {
      row = entries;
      commit(arrangeDesk(desk, entries));
    },
    /** The reader opened `entry`: remember it for the toggle. */
    noteOpened(entry: DeskEntry, item: FeedDisplayItem) {
      items.set(entry.key, item);
      commit(noteOpened(desk, entry));
    },
    /** An item about to be opened by its key, for one the stores can't resolve. */
    lend(item: FeedDisplayItem) {
      items.set(item.key, item);
    },
    /** The item behind a row this session opened, for keys the stores can't resolve. */
    itemFor(key: string): FeedDisplayItem | undefined {
      return items.get(key);
    },
    /** The piece opened last. */
    get latest(): DeskEntry | undefined {
      return desk.recent[0];
    },
    /** The piece open before `currentKey`, if any. */
    previous(currentKey: string): DeskEntry | null {
      return previousPiece(desk, currentKey);
    },
    /**
     * Take off what has been archived since, except the open one. Run when the
     * reader opens something.
     */
    tidy(currentKey: string) {
      let next = desk;
      for (const entry of desk.entries) {
        if (entry.key !== currentKey && isPutAway(entry)) next = removeFromDesk(next, entry.key);
      }
      commit(next);
    },
  };
}

export const deskStore = createDeskStore();
