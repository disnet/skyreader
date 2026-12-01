import { auth } from './auth.svelte';
import { NO_VISITS, parseVisitState, touchVisit, type VisitState } from '$lib/utils/lastVisit';

/**
 * When the reader last looked at Feeds, for "new since your last visit": the
 * line in the list (`marker`) and the sidebar's dot (posts since `lastSeen`).
 * The quiet stand-in for unread counts, so it shows only while those are off.
 *
 * Per device, per account, in localStorage: a visit happens on one screen, and
 * a number of the server's would only be another count to keep up with.
 */

function storageKey(did: string): string {
  return `skyreader-feeds-visit:${did}`;
}

function readStored(did: string): VisitState {
  try {
    const raw = localStorage.getItem(storageKey(did));
    return raw ? parseVisitState(JSON.parse(raw)) : NO_VISITS;
  } catch {
    return NO_VISITS;
  }
}

function writeStored(did: string, state: VisitState) {
  try {
    localStorage.setItem(storageKey(did), JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the line still works for this tab.
  }
}

function createFeedsVisitStore() {
  // A plain cache (reading it mustn't write state, since getters run inside
  // deriveds); `version` is what makes a touch reach them.
  const cache = new Map<string, VisitState>();
  let version = $state(0);

  function current(did: string): VisitState {
    let state = cache.get(did);
    if (!state) {
      state = readStored(did);
      cache.set(did, state);
    }
    return state;
  }

  function read(): VisitState {
    void version;
    const did = auth.user?.did;
    return did ? current(did) : NO_VISITS;
  }

  return {
    /** Where the list's line goes: when the previous visit ended. */
    get marker(): number | null {
      return read().marker;
    },
    /** The last moment Feeds was looked at. */
    get lastSeen(): number | null {
      return read().lastSeen;
    },
    /** Feeds is on screen now. Call it from an event or an untracked effect. */
    touch(now = Date.now()) {
      const did = auth.user?.did;
      if (!did) return;
      const state = current(did);
      const next = touchVisit(state, now);
      if (next.marker === state.marker && next.lastSeen === state.lastSeen) return;
      cache.set(did, next);
      writeStored(did, next);
      version++;
    },
  };
}

export const feedsVisitStore = createFeedsVisitStore();
