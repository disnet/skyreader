import { auth } from './auth.svelte';
import { api } from '$lib/services/api';
import {
  fresherVisit,
  NO_VISITS,
  parseVisitState,
  touchVisit,
  type VisitState,
} from '$lib/utils/lastVisit';

/**
 * When the reader last looked at Feeds, for "new since your last visit": the
 * line in the list (`marker`) and the sidebar's dot (posts since `lastSeen`).
 * The quiet stand-in for unread counts, so it shows only while those are off.
 *
 * One state for the account, so a look on the phone counts on the laptop: the
 * server keeps the fresher copy (`feedsVisit` in /api/settings), and every copy
 * here merges by the newest `lastSeen`. localStorage holds this device's copy,
 * so the line is there at first paint, before the server answers.
 */

const STORAGE_PREFIX = 'skyreader-feeds-visit:';
/** How often a visit's progress goes to the server; a new line always goes at once. */
const PUSH_EVERY_MS = 5 * 60 * 1000;
/** The least time between two sends, even for a visit's end (leaving, hiding the tab). */
const MIN_PUSH_GAP_MS = 60 * 1000;
/** How often to ask the server whether another device has looked since. */
const PULL_EVERY_MS = 60 * 1000;

function readStored(did: string): VisitState {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + did);
    return raw ? parseVisitState(JSON.parse(raw)) : NO_VISITS;
  } catch {
    return NO_VISITS;
  }
}

function writeStored(did: string, state: VisitState) {
  try {
    localStorage.setItem(STORAGE_PREFIX + did, JSON.stringify(state));
  } catch {
    // Private mode or a full quota: the server and this tab still have it.
  }
}

function createFeedsVisitStore() {
  // A plain cache (reading it mustn't write state, since getters run inside
  // deriveds). Two signals, so a touch that only moves `lastSeen` (every minute
  // while Feeds is in use) doesn't re-run what reads the marker.
  const cache = new Map<string, VisitState>();
  let markerVersion = $state(0);
  let seenVersion = $state(0);
  let listening = false;
  // What's been said to and heard from the server, for one account at a time.
  let account: string | null = null;
  let pushed: VisitState = NO_VISITS;
  let lastPushAt = 0;
  let lastPullAt = 0;
  /** When this device last heard the account's copy. */
  let syncedAt = 0;
  let pulling: Promise<void> | null = null;

  function forAccount(did: string) {
    if (did === account) return;
    account = did;
    pushed = NO_VISITS;
    lastPushAt = lastPullAt = syncedAt = 0;
    pulling = null;
  }

  function listen() {
    if (listening || typeof window === 'undefined') return;
    listening = true;
    // Another tab looked at Feeds: take its copy.
    window.addEventListener('storage', (e) => {
      if (!e.key?.startsWith(STORAGE_PREFIX)) return;
      const did = e.key.slice(STORAGE_PREFIX.length);
      set(did, fresherVisit(cache.get(did) ?? NO_VISITS, readStored(did)), false);
    });
    // Back from elsewhere: another device may have looked meanwhile.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void pull();
    });
  }

  function current(did: string): VisitState {
    forAccount(did);
    let state = cache.get(did);
    if (!state) {
      state = readStored(did);
      cache.set(did, state);
    }
    return state;
  }

  function set(did: string, next: VisitState, persist = true) {
    const before = cache.get(did);
    cache.set(did, next);
    if (persist) writeStored(did, next);
    if (before?.marker !== next.marker) markerVersion++;
    if (before?.lastSeen !== next.lastSeen) seenVersion++;
  }

  function read(): VisitState {
    const did = auth.user?.did;
    return did ? current(did) : NO_VISITS;
  }

  function push(did: string, state: VisitState, force: boolean) {
    if (state.lastSeen === null || state.lastSeen === pushed.lastSeen) return;
    const now = Date.now();
    const since = now - lastPushAt;
    const due =
      state.marker !== pushed.marker ||
      since >= PUSH_EVERY_MS ||
      (force && since >= MIN_PUSH_GAP_MS);
    if (!due) return;
    pushed = state;
    lastPushAt = now;
    api
      .updateSettings({ feedsVisit: { marker: state.marker, lastSeen: state.lastSeen } })
      .then((s) => {
        // A newer look elsewhere wins on the server, and the answer says so.
        if (s.feedsVisit && account === did) adopt(s.feedsVisit);
      })
      .catch(() => {
        // Offline or refused: try again with the next push due, not every minute.
        pushed = { marker: state.marker, lastSeen: null };
      });
  }

  /** Take the account's copy when it's fresher than this device's. */
  function adopt(server: VisitState) {
    const did = auth.user?.did;
    if (!did) return;
    syncedAt = Date.now();
    const local = current(did);
    const next = fresherVisit(local, parseVisitState(server));
    if (next !== local) set(did, next);
  }

  /** Ask the server for the account's copy, at most once a minute. */
  function pull(): Promise<void> {
    const did = auth.user?.did;
    if (!did) return Promise.resolve();
    forAccount(did);
    if (pulling) return pulling;
    if (Date.now() - lastPullAt < PULL_EVERY_MS) return Promise.resolve();
    lastPullAt = Date.now();
    pulling = api
      .getSettings()
      .then((s) => {
        if (s.feedsVisit) adopt(s.feedsVisit);
      })
      .catch(() => {})
      .finally(() => {
        pulling = null;
      });
    return pulling;
  }

  function touch(now = Date.now(), flush = false) {
    const did = auth.user?.did;
    if (!did) return;
    // Another tab may have written since this one read: start from the fresher copy.
    listen();
    const next = touchVisit(fresherVisit(current(did), readStored(did)), now);
    set(did, next);
    push(did, next, flush);
  }

  return {
    /** Where the list's line goes: when the previous visit ended. */
    get marker(): number | null {
      void markerVersion;
      return read().marker;
    },
    /** The last moment Feeds was looked at, on any device. */
    get lastSeen(): number | null {
      void seenVersion;
      return read().lastSeen;
    },
    adopt,
    pull,
    /**
     * Feeds is being looked at now. `flush` sends it to the server at once (a
     * visit's end); otherwise it goes at a visit's start and every few minutes.
     * Call it from an event, an untracked effect or setup.
     */
    touch,
    /**
     * Feeds was opened: start or continue the visit. When this device heard the
     * account's copy lately (at boot, say) that's at once, so the line is in place
     * at first paint; otherwise after asking, so a look on another device since
     * isn't mistaken for a long absence.
     */
    arrive() {
      const did = auth.user?.did;
      if (!did) return;
      current(did);
      if (Date.now() - syncedAt < 2 * PULL_EVERY_MS) touch();
      else void pull().then(() => touch());
    },
    /** Send this device's copy now, without counting a look (a visit's end). */
    flush() {
      const did = auth.user?.did;
      if (did) push(did, current(did), true);
    },
  };
}

export const feedsVisitStore = createFeedsVisitStore();
