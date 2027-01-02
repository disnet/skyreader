import { untrack } from 'svelte';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { getItemTitle } from '$lib/utils/displayItem';
import { savedItemDisplayKey, savedItemLabelKeys } from '$lib/utils/dailyMagazine';
import { readProgressKeys } from '$lib/utils/readProgressKeys';
import type { SavedItem } from '$lib/types';
import { READ_PARAM } from '$lib/utils/readerLink';
import { FINISHED_FRACTION, progressFraction } from '$lib/utils/shelf';
import {
  EMPTY_DESK,
  addToDesk,
  asKept,
  arrangeDesk,
  byPlace,
  carryPins,
  deskPlaces,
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
  takePins,
  type DeskEntry,
  type DeskPin,
  type DeskState,
} from '$lib/utils/desk';
import { auth } from './auth.svelte';
import { itemLabelsStore } from './itemLabels.svelte';
import { savesStore } from './saves.svelte';
import { syncStore } from './sync.svelte';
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
 * What's pinned, and in what order, is the same on all the reader's devices: each
 * pinned save has a `desk` label with its place (stores/itemLabels). The loose piece,
 * and a pinned one that isn't a save, are this device's own. All of it is in
 * localStorage too, for this device to show at once. Switching pieces goes through the
 * reader stack (`switchKeyInReader`), which reopens each at its saved place.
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

/**
 * A save's own names, the one its `desk` label goes under first. Not its address,
 * which another save may share. The server names it the same way.
 */
const namesOf = (save: SavedItem): string[] =>
  [save.itemGuid, save.uri, save.rkey].filter((name): name is string => !!name);

/** When it was done with, as far as is known here; null if it isn't. */
function doneAt(save: SavedItem): number | null {
  const times = savedItemLabelKeys(save).flatMap((key) => {
    const label = itemLabelsStore.getLabel(key, 'archived');
    if (!label) return [];
    const at = label.props.archivedAt;
    return [typeof at === 'number' ? at : label.updatedAt];
  });
  return times.length ? Math.max(...times) : null;
}

/**
 * The server dates a save's being done with by when it heard, which is a little later
 * than the reader did it.
 */
const HEARD_MS = 60_000;

/** When this device's own pins were made, as far as the others go: whatever they did wins. */
const LONG_AGO = 1;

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
  // The labels being sent as this device joins the others' Desk.
  let joining: Set<string> | null = null;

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
        if (!owner || e.key !== deskStorageKey(owner)) return;
        const before = desk.entries;
        desk = readStored(owner);
        mirrorPins(before);
      };
      window.addEventListener('storage', changed);
      return () => window.removeEventListener('storage', changed);
    });
    // What the other devices did, and a save that has reached the server since it was pinned.
    $effect(() => {
      if (!owner || !itemLabelsStore.deskReady) return;
      itemLabelsStore.deskLabels();
      void savesStore.articles;
      untrack(takeIn);
    });
  });
  itemLabelsStore.onPulled(() => void join());

  // Taken out of the Library, from wherever that was done.
  savesStore.onRemoved((saves) => {
    const gone = new Set(saves.flatMap(savedItemLabelKeys));
    const entries = desk.entries.filter((e) => !pieceKeys(e).some((k) => gone.has(k)));
    if (entries.length < desk.entries.length) commit({ ...desk, entries });
  });

  /** `asked`: false when the reader didn't say to keep a piece, but went on from it, say. */
  function commit(next: DeskState, asked = true) {
    if (next === desk) return;
    const before = desk.entries;
    const entries = sendPins(carryPins(next.entries, before), before);
    write({ ...next, entries });
    for (const entry of entries) {
      if (!entry.loose && !before.some((e) => !e.loose && samePiece(e, entry)))
        saveOnceKept(entry, asked);
    }
  }

  function write(next: DeskState) {
    desk = next;
    if (owner) writeStored(owner, next);
  }

  // --- The reader's other devices ---

  /** Finds the save behind an entry. Made for one pass: it reads every save. */
  function saveFinder() {
    const byName = new Map<string, SavedItem>();
    for (const save of savesStore.articles) {
      for (const name of namesOf(save)) byName.set(name, save);
    }
    const first = (keys: string[], find: (key: string) => SavedItem | undefined) => {
      for (const key of keys) {
        const save = find(key);
        if (save) return save;
      }
    };
    return {
      byName: (name: string) => byName.get(name),
      of: (entry: DeskEntry) => {
        const keys = [...pieceKeys(entry), ...(entry.pin ? [entry.pin.key] : [])];
        // A feed's post may be saved from its address alone.
        const item = items.get(entry.key);
        const address = item?.type === 'document' ? item.item.canonicalUrl : item?.item.url;
        return (
          first(keys, (key) => byName.get(key)) ??
          first([...keys, address ?? ''], (key) => savesStore.find(key))
        );
      },
    };
  }

  /** Kept pieces the other devices can have: saves the server has, each once. */
  function shareable(entries: readonly DeskEntry[]) {
    const saves = saveFinder();
    const seen = new Set<string>();
    return entries.flatMap((entry) => {
      // One that's done, and only waits to be tidied, isn't pinned again by a move.
      if (entry.loose || isPutAway(entry)) return [];
      const save = saves.of(entry);
      if (!save || save.uri === '' || seen.has(save.rkey)) return [];
      seen.add(save.rkey);
      return [{ entry, save, key: namesOf(save)[0] }];
    });
  }

  /** Taken off while this device's pins are being sent: they have no pin to go by yet. */
  function unpinJoining(entries: readonly DeskEntry[]) {
    const still = new Set(shareable(entries).map((piece) => piece.key));
    for (const key of joining ?? []) {
      if (still.has(key)) continue;
      itemLabelsStore.setDeskPlace(key, null);
      joining?.delete(key);
    }
  }

  /** Tell the other devices what changed from `before`. Returns the entries with their pins. */
  function sendPins(entries: DeskEntry[], before: readonly DeskEntry[]): DeskEntry[] {
    // By the pin: two saves of one page look like one piece, but each has its own.
    const kept = new Set(entries.filter((e) => !e.loose).map((e) => e.pin?.key));
    for (const { pin } of before)
      if (pin && !kept.has(pin.key)) itemLabelsStore.setDeskPlace(pin.key, null);
    if (joining) unpinJoining(entries);
    const pins = new Map<DeskEntry, DeskEntry['pin']>();
    for (const entry of entries) if (entry.loose && entry.pin) pins.set(entry, undefined);
    if (itemLabelsStore.deskReady) {
      const pieces = shareable(entries).map(({ entry, save, key }) => {
        const at = namesOf(save).find((name) => itemLabelsStore.deskPlace(name) !== undefined);
        const label = at ?? key;
        return { entry, id: save.rkey, label, place: itemLabelsStore.deskPlace(label) };
      });
      const places = deskPlaces(pieces);
      pieces.forEach(({ entry, label, place: was }, i) => {
        const place = places[i];
        if (place !== was) itemLabelsStore.setDeskPlace(label, place);
        if (entry.pin?.key !== label || entry.pin.place !== place)
          pins.set(entry, { key: label, place });
      });
    }
    return pins.size ? entries.map((e) => (pins.has(e) ? { ...e, pin: pins.get(e) } : e)) : entries;
  }

  /** Lay the Desk as the labels say, and send what this device has that they don't. */
  function takeIn() {
    const labels = itemLabelsStore.deskLabels();
    if (labels.length === 0 && desk.entries.every((e) => e.loose)) return;
    const saves = saveFinder();
    const pins = new Map<string, DeskPin & { at: number }>();
    const unknown: string[] = [];
    for (const { itemKey: key, place, updatedAt: at } of labels) {
      const save = saves.byName(key);
      if (!save) unknown.push(key);
      const id = save?.rkey ?? key;
      if ((pins.get(id)?.at ?? -1) > at) continue;
      const archived = save ? doneAt(save) : null;
      const done = archived !== null && archived > at;
      const fromArchive = save && archived !== null && !done;
      const entry = save && (() => deskEntryForSave(save));
      pins.set(id, { key, place, id, at, done, fromArchive, entry });
    }
    const open = new URLSearchParams(location.search).get(READ_PARAM) ?? undefined;
    const next = takePins(desk, [...pins.values()].sort(byPlace), (e) => saves.of(e)?.rkey, open);
    const entries = sendPins(next.entries, next.entries);
    if (next !== desk || entries !== next.entries) write({ ...next, entries });
    fetchSaves(unknown);
  }

  // Pinned elsewhere, with a save this device hasn't heard of. Asked for once each: it may
  // be gone.
  const askedFor = new Set<string>();
  function fetchSaves(labels: string[]) {
    if (!syncStore.isOnline || savesStore.loading) return;
    const ask = labels.filter((key) => !askedFor.has(key));
    for (const key of ask) askedFor.add(key);
    if (ask.length > 0) void savesStore.load();
  }

  /** The first time, this device's Desk is put together with the others'. */
  async function join() {
    if (!owner || itemLabelsStore.deskReady || joining) return;
    const from = owner;
    let own: { entry: DeskEntry; itemKey: string; at: number }[] = [];
    const ownNow = () => {
      own = shareable(desk.entries).map(({ entry, save, key }) => {
        // One pinned from the Archive was pinned after it was done with.
        const at = entry.fromArchive ? (doneAt(save) ?? 0) + HEARD_MS : LONG_AGO;
        return { entry, itemKey: key, at };
      });
      joining = new Set(own.map((o) => o.itemKey));
      return own;
    };
    joining = new Set();
    const joined = await itemLabelsStore.joinDesk(ownNow);
    joining = null;
    if (!joined || owner !== from) return;
    // They've all been sent, so one without a label was taken off elsewhere.
    const entries = desk.entries.map((e) => {
      const sent = !e.loose && !e.pin && own.find((o) => samePiece(o.entry, e));
      return sent ? { ...e, pin: { key: sent.itemKey, place: 0 } } : e;
    });
    write({ ...desk, entries });
    itemLabelsStore.deskJoined();
  }

  /** Another tab changed the Desk, and its labels: this tab's are changed to match. */
  function mirrorPins(before: readonly DeskEntry[]) {
    const pins = new Map(desk.entries.flatMap((e) => (e.pin ? [[e.pin.key, e.pin.place]] : [])));
    for (const { pin } of before)
      if (pin && !pins.has(pin.key)) itemLabelsStore.mirrorDeskPlace(pin.key, null);
    for (const [key, place] of pins) itemLabelsStore.mirrorDeskPlace(key, place);
  }

  /** Pinning a post saves it: the other devices only have saves. */
  function saveOnceKept(entry: DeskEntry, asked: boolean) {
    // In a moment: Undo puts a loose piece down and loosens it in one go.
    const kept = () => {
      const there = lying(entry);
      return !!there && !there.loose && !saveFinder().of(there);
    };
    queueMicrotask(() => {
      if (!kept()) return;
      void import('$lib/services/deskSave')
        .then(({ savePinned }) => savePinned(entry, asked, kept))
        .catch((e) => console.error('Failed to save a pinned piece:', e));
    });
  }

  const lying = (entry: DeskEntry) => desk.entries.find((e) => samePiece(e, entry));

  /** Say that `gone` were taken off, with a way back to where they were `before`. */
  function offerBack(gone: DeskEntry[], before: DeskEntry[], text: string) {
    const from = owner;
    toastStore.update(toastStore.add('', 'home'), 'success', text, {
      label: 'Undo',
      run: () => {
        if (owner === from) commit(putBack(desk, gone, before), false);
      },
    });
  }

  function keep(entry: DeskEntry, asked = true) {
    const there = lying(entry);
    if (there?.loose) {
      const entries = desk.entries.map((e) => (e === there ? asKept(e) : e));
      commit({ ...desk, entries }, asked);
    } else if (!there) commit(addToDesk(desk, asPut(entry), row), asked);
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
      if (there?.loose && !(there.unpinned && lying(entry))) keep(from, false);
      link = { of: entry, from };
    },
    /**
     * Keep a piece until it's taken off, putting it here if it isn't. `asked`: false when
     * the reader didn't press Pin, but minimized it, say.
     */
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
        offerBack([madeWay], before, `Unpinned. “${madeWay.title}” made way for it.`);
    },
    /**
     * The reader goes on from `entry` to `key`, which keeps it. Going back to the
     * page a link was in leaves the link's page loose, and so does having unpinned it.
     */
    goOn(entry: DeskEntry, key: string) {
      const back = link && samePiece(link.of, entry) && pieceKeys(link.from).includes(key);
      const there = lying(entry);
      if (!back && there?.loose && !there.unpinned) keep(entry, false);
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
    /**
     * Put a piece at a given place, or move it there. It stays. `asked`: false when the
     * reader didn't ask to keep it, but went on from it, say.
     */
    place(entry: DeskEntry, at: number, asked = true) {
      commit(placeOnDesk(desk, asPut(entry), at), asked);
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
    /** Unpin several at once and take them off, with a way back. The loose one stays. */
    clear(keys: readonly string[]) {
      const gone = desk.entries.filter((e) => !e.loose && keys.includes(e.key));
      if (!gone.length) return;
      const before = desk.entries;
      commit({ ...desk, entries: before.filter((e) => !gone.includes(e)) });
      offerBack(
        gone,
        before,
        gone.length === 1 ? `Unpinned “${gone[0].title}”` : `Unpinned ${gone.length} pieces`
      );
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
     * The order they stand in in the reader on desktop, kept here too.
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
