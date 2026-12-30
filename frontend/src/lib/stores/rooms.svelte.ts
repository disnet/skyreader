import { api } from '$lib/services/api';
import { auth } from './auth.svelte';
import { toastStore } from './toast.svelte';
import { fetchMyRooms } from '$lib/services/rooms';
import {
  readJoinedRoomsCache,
  readRoomSnapshot,
  readRoomSnapshots,
  writeJoinedRoomsCache,
  writeRoomSnapshot,
} from '$lib/services/roomCache';
import type { RoomInfo, RoomItem } from '$lib/types';

// The collections this reader reads along with, each with its pieces: their piles
// on the Shelf, their lanes on Home, and the Save panel's shared rows. (The code
// calls one a room, which the app once did.)
//
// Two layers, both stale-while-revalidate. The IndexedDB snapshot paints on the
// first load of a cold tab, so the piles and lanes are there before any request
// settles; the network pass then refreshes them behind the paint and writes the
// result back. In-memory on top of that: loaded once per session (per account),
// so a mount after the first render costs nothing. `refresh()` refetches on
// demand; an open collection (hooks/useSharedCollection.svelte.ts) keeps its own
// copy here in step through `put`.

export interface JoinedRoom {
  /** the collection at-uri — the room's identity */
  subject: string;
  name: string | null;
  items: RoomItem[];
  info: RoomInfo;
}

const joinedRoom = (subject: string, info: RoomInfo): JoinedRoom => ({
  subject,
  name: info.name ?? null,
  items: info.items,
  info,
});

function createRoomsStore() {
  let rooms = $state<JoinedRoom[]>([]);
  let loading = $state(false);
  // What was cached here has been read, so the Shelf knows whether to expect any.
  let ready = $state(false);
  let loadedForDid = $state<string | null>(null);
  // Joined or left while a load was out: its answer may be from before.
  let changed = new Map<string, JoinedRoom | null>();

  /** The cached rooms for this account: the snapshots of the rooms the cached
   *  join list says are theirs, in that list's order. A room whose snapshot is
   *  missing (joined on another device, never opened here) is skipped — the
   *  network pass a moment later is what fills it in. */
  async function fromCache(did: string): Promise<JoinedRoom[]> {
    const subjects = await readJoinedRoomsCache(did);
    if (!subjects?.length) return [];
    const snapshots = await readRoomSnapshots(subjects, did);
    return subjects.flatMap((subject) => {
      const cached = snapshots.get(subject);
      return cached ? [joinedRoom(subject, cached.room)] : [];
    });
  }

  async function load(force = false): Promise<void> {
    const user = auth.user;
    if (!user || loading) return;
    if (!force && loadedForDid === user.did) return;
    if (loadedForDid !== user.did) rooms = []; // never show another account's rooms
    loading = true;
    changed = new Map();
    try {
      // Paint the last known lanes before the network is asked anything. Only
      // on a cold store: a refresh already has fresher rooms on screen.
      if (rooms.length === 0) {
        // No local store (a locked-down browser): the network has them.
        const cached = await fromCache(user.did).catch(() => []);
        if (cached.length > 0 && rooms.length === 0) rooms = cached;
      }
      ready = true;

      const mine = await fetchMyRooms(user.did, user.pdsUrl);
      // Null is "the PDS didn't answer", not "you left every room" — keep what
      // we're showing rather than clearing Home's lanes on a blip.
      if (mine === null) return;

      const infos = await Promise.allSettled(mine.map((r) => api.getRoom(r.subject)));
      const fresh = await Promise.all(
        mine.map(async (r, i) => {
          const res = infos[i];
          if (res.status === 'fulfilled') {
            void writeRoomSnapshot(r.subject, user.did, res.value, true);
            return joinedRoom(r.subject, res.value);
          }
          // One room failing to load is not a reason to drop its lane: fall
          // back to its snapshot and try again next refresh.
          const cached = await readRoomSnapshot(r.subject, user.did);
          return cached ? joinedRoom(r.subject, cached.room) : null;
        })
      );
      rooms = [
        ...fresh.filter((r): r is JoinedRoom => r !== null && !changed.has(r.subject)),
        ...[...changed.values()].filter((r): r is JoinedRoom => r !== null),
      ];
      loadedForDid = user.did;
      void writeJoined(
        mine.map((r) => r.subject),
        user.did
      );
    } finally {
      loading = false;
      ready = true;
    }
  }

  /** The cached join list: what the PDS said, and what has changed here since. */
  function writeJoined(subjects: string[], did: string): Promise<void> {
    return writeJoinedRoomsCache(did, [
      ...subjects.filter((s) => !changed.has(s)),
      ...[...changed].filter(([, room]) => room).map(([s]) => s),
    ]);
  }

  /** They read along with it now. */
  function noteJoined(info: RoomInfo): void {
    const room = joinedRoom(info.uri, info);
    changed.set(info.uri, room);
    rooms = [...rooms.filter((r) => r.subject !== info.uri), room];
    if (auth.user)
      void writeJoined(
        rooms.map((r) => r.subject),
        auth.user.did
      );
  }

  /** They stopped. */
  function noteLeft(subject: string): void {
    changed.set(subject, null);
    rooms = rooms.filter((r) => r.subject !== subject);
    if (auth.user)
      void writeJoined(
        rooms.map((r) => r.subject),
        auth.user.did
      );
  }

  /** What an open one holds now, if it's one of these. */
  function put(info: RoomInfo): void {
    if (!rooms.some((r) => r.subject === info.uri)) return;
    rooms = rooms.map((r) => (r.subject === info.uri ? joinedRoom(info.uri, info) : r));
  }

  /** `item` was just added to one of these. */
  function noteAdded(subject: string, item: RoomItem): void {
    const room = rooms.find((r) => r.subject === subject);
    if (!room || room.items.some((i) => i.urlNormalized === item.urlNormalized)) return;
    const info = { ...room.info, items: [...room.items, item] };
    put(info);
    if (auth.user) void writeRoomSnapshot(subject, auth.user.did, info, true);
  }

  function applyRead(subject: string, urlNormalized: string, readByMe: boolean, delta: number) {
    const room = rooms.find((r) => r.subject === subject);
    if (room) put(withRead(room.info, urlNormalized, readByMe, delta));
    void persistRead(subject, urlNormalized, readByMe, delta);
  }

  /** Keep the room's snapshot in step with the mark, so a reload doesn't paint
   *  the article unread again for the second or two before the refresh lands. */
  async function persistRead(
    subject: string,
    urlNormalized: string,
    readByMe: boolean,
    delta: number
  ): Promise<void> {
    const did = auth.user?.did;
    if (!did) return;
    const cached = await readRoomSnapshot(subject, did);
    if (!cached) return;
    const room = withRead(cached.room, urlNormalized, readByMe, delta);
    await writeRoomSnapshot(subject, did, room, cached.joined);
  }

  /** Done with a piece opened from one of these: one more in its anonymous count.
   *  Optimistic; reverts on failure. */
  async function markRead(subject: string, item: RoomItem): Promise<void> {
    if (item.readByMe) return;
    applyRead(subject, item.urlNormalized, true, 1);
    try {
      await api.recordRoomRead(subject, item.url);
    } catch {
      applyRead(subject, item.urlNormalized, false, -1);
      toastStore.update(toastStore.add("Couldn't add you to the count"), 'error');
    }
  }

  return {
    get rooms() {
      return rooms;
    },
    get loading() {
      return loading;
    },
    /** Their real list has come: until then one may be missing. */
    get known() {
      return loadedForDid !== null;
    },
    get ready() {
      return ready;
    },
    load,
    refresh: () => load(true),
    find: (subject: string) => rooms.find((r) => r.subject === subject),
    put,
    noteJoined,
    noteLeft,
    noteAdded,
    markRead,
  };
}

/** A collection with this reader's mark on a piece, and its count, changed. */
export function withRead(
  room: RoomInfo,
  urlNormalized: string,
  readByMe: boolean,
  delta: number
): RoomInfo {
  return {
    ...room,
    items: room.items.map((i) =>
      i.urlNormalized === urlNormalized
        ? { ...i, readByMe, readCount: Math.max(0, i.readCount + delta) }
        : i
    ),
  };
}

export const roomsStore = createRoomsStore();
