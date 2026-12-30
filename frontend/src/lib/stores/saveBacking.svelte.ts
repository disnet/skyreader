// Which engine backs the Saved list, cached for surfaces that only need to read it.
//
// The collection picker needs this to protect one row: if the user's Saved list IS
// a Semble/Margin collection, unchecking that collection here would silently unsave
// the article on the next membership poll. The picker locks that row instead, and to
// do that it has to know the backing target.
//
// Best-effort by design: a failed lookup leaves `backing` null and the picker simply
// renders no locked row. What changes the backing (the Shelf's Everything,
// shelf/WhoCanSee) pushes each change here; this store only reads it, refreshing whenever a caller asks.
import { api } from '$lib/services/api';
import type { SaveBacking } from '$lib/types';

function createSaveBackingStore() {
  let backing = $state<SaveBacking | null>(null);
  // When the server last finished checking the Saved list against the backing
  // collection (ms), or null if it never has.
  let lastSync = $state<number | null>(null);
  let loaded = $state(false);
  let inFlight: Promise<void> | null = null;
  let readAt = 0;
  // Bumped by set(), so a load that started before a change can't undo it.
  let generation = 0;

  /** Refresh from the server, deduping concurrent callers. Never throws. */
  async function load(): Promise<void> {
    if (inFlight) return inFlight;
    const started = generation;
    inFlight = (async () => {
      try {
        const settings = await api.getSettings();
        if (started !== generation) return;
        backing = settings.backing;
        lastSync = settings.lastSuccessfulBackingPoll ?? null;
        readAt = Date.now();
      } catch (err) {
        console.error('Failed to load save backing:', err);
      } finally {
        loaded = true;
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** Refresh unless it was just read: it may have changed on another device since. */
  async function loadIfOld(): Promise<void> {
    if (!backing || Date.now() - readAt > 60_000) await load();
  }

  /**
   * Push a known-good value: fresh settings (with their sync time), or a change
   * the picker just made, which no sync has checked yet.
   */
  function set(next: SaveBacking, syncedAt: number | null = null) {
    generation++;
    backing = next;
    lastSync = syncedAt;
    loaded = true;
    readAt = Date.now();
  }

  return {
    get backing() {
      return backing;
    },
    get lastSync() {
      return lastSync;
    },
    get loaded() {
      return loaded;
    },
    load,
    loadIfOld,
    set,
  };
}

export const saveBackingStore = createSaveBackingStore();
