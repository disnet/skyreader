import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { getItemTitle } from '$lib/utils/displayItem';
import { savedItemDisplayKey, savedItemLabelKeys } from '$lib/utils/dailyMagazine';
import { readProgressKeys } from '$lib/utils/readProgressKeys';
import type { SavedItem } from '$lib/types';
import { FINISHED_FRACTION, progressFraction } from '$lib/utils/shelf';
import {
  DESK_FULL_LINE,
  EMPTY_DESK,
  addToDesk,
  arrangeDesk,
  deskRoom,
  deskStorageKey,
  leaveOnDesk,
  noteOpened,
  parseDesk,
  placeOnDesk,
  previousPiece,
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
 * The Desk: the handful of pieces a reader has open in one sitting, to flip
 * between from inside the reader (its Desk button, or `` ` `` for the piece open
 * before this one). Not a pile: the Queue and the Shelf are where things are
 * kept. A piece leaves the Desk when it's read through or archived.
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

function isDone(entry: DeskEntry): boolean {
  if (entry.stays) return false;
  return isFinishedOrArchived(entry);
}

export function isFinishedOrArchived(entry: DeskEntry): boolean {
  const fraction = deskProgress(entry);
  if (fraction !== null && fraction >= FINISHED_FRACTION) return true;
  return entry.progressKeys.some((k) => itemLabelsStore.isArchived(k));
}

function createDeskStore() {
  let owner = $state<string | null>(null);
  // The items behind this session's rows. Most keys resolve from the stores, but
  // some pieces exist only in the stack that opened them (a follows link's or a
  // room's extracted page), so a switch back to one needs the item itself. Not
  // persisted: after a reload such a row says it's unavailable.
  const items = new Map<string, FeedDisplayItem>();
  let desk = $state<DeskState>(EMPTY_DESK);
  let open = $state.raw<readonly DeskEntry[]>([]);
  let row: readonly DeskEntry[] = [];

  $effect.root(() => {
    $effect(() => {
      const next = ownerKey();
      if (next === owner) return;
      owner = next;
      items.clear();
      desk = next ? readStored(next) : EMPTY_DESK;
    });
  });

  function commit(next: DeskState) {
    if (next === desk) return;
    desk = next;
    if (owner) writeStored(owner, next);
  }

  return {
    get entries(): DeskEntry[] {
      return desk.entries;
    },
    /** How many more pieces it can take. */
    get room(): number {
      return deskRoom(desk, open);
    },
    has(key: string): boolean {
      return desk.entries.some((e) => e.key === key);
    },
    /** Put a piece on the Desk. False (with a toast) when it's full. */
    add(entry: DeskEntry): boolean {
      const next = addToDesk(
        desk,
        isFinishedOrArchived(entry) ? { ...entry, stays: true } : entry,
        open,
        row
      );
      if (!next) {
        toastStore.update(toastStore.add(''), 'error', DESK_FULL_LINE);
        return false;
      }
      commit(next);
      return true;
    },
    /** Put a piece at a given place, or move it there. False when it's full. */
    place(entry: DeskEntry, at: number): boolean {
      const done = isFinishedOrArchived(entry);
      const next = placeOnDesk(desk, done ? { ...entry, stays: true } : entry, at, open);
      if (next) commit(next);
      return next !== null;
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
    /** Whether this piece lies here, under any of its keys. */
    holds(entry: DeskEntry): boolean {
      return desk.entries.some((e) => samePiece(e, entry));
    },
    /** The pages open side by side: they don't make room for others. */
    setOpen(entries: readonly DeskEntry[]) {
      open = entries;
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
    /** The reader left a page (the new desktop design): it lies here until it's finished. */
    leave(entry: DeskEntry) {
      if (isFinishedOrArchived(entry)) return;
      const next = leaveOnDesk(desk, entry, open, row);
      if (next) commit(next);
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
     * Take finished and archived pieces off, except the open one: you may be
     * reading its last lines. Run when the reader opens something.
     */
    tidy(currentKey: string) {
      let next = desk;
      for (const entry of desk.entries) {
        if (entry.key !== currentKey && isDone(entry)) next = removeFromDesk(next, entry.key);
      }
      commit(next);
    },
  };
}

export const deskStore = createDeskStore();
