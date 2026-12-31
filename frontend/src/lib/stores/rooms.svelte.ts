import { api } from '$lib/services/api';
import { auth } from './auth.svelte';
import { readingAlongStore } from './readingAlong.svelte';
import { shelfStore } from './shelf.svelte';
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

// Other people's collections on this reader's Shelf, each with its pieces: their
// piles there, their lanes on Home, and the Save panel's shared rows. (The code
// calls one a room, which the app once did.) One is there because they added it,
// which only they know (shelfStore.shared), or because they show themselves
// reading it (`shown`), which is a public record; one of their own that they show
// themselves on is here as well.
//
// Two layers, both stale-while-revalidate. The IndexedDB snapshot paints on the
// first load of a cold tab, so the piles and lanes are there before any request
// settles; the network pass then refreshes them behind the paint and writes the
// result back. In-memory on top of that: loaded once per session (per account),
// so a mount after the first render costs nothing. `refresh()` refetches on
// demand; an open collection (hooks/useSharedCollection.svelte.ts) keeps its own
// copy here in step through `update`.

export interface JoinedRoom {
  /** the collection at-uri — the room's identity */
  subject: string;
  name: string | null;
  items: RoomItem[];
  info: RoomInfo;
  /** anyone can see they're reading it */
  shown: boolean;
}

const joinedRoom = (subject: string, info: RoomInfo, shown: boolean): JoinedRoom => ({
  subject,
  name: info.name ?? null,
  items: info.items,
  info,
  shown,
});

function createRoomsStore() {
  let rooms = $state<JoinedRoom[]>([]);
  let loading = $state(false);
  // What was cached here has been read, so the Shelf knows whether to expect any.
  let ready = $state(false);
  let loadedForDid = $state<string | null>(null);
  // Put on or taken off while a load was out: its answer may be from before.
  let changed = new Map<string, JoinedRoom | null>();

  /** The cached rooms for this account: the snapshots of the rooms the cached
   *  list says are on their Shelf, in that list's order. A room whose snapshot is
   *  missing (added on another device, never opened here) is skipped — the
   *  network pass a moment later is what fills it in. */
  async function fromCache(did: string): Promise<JoinedRoom[]> {
    const subjects = await readJoinedRoomsCache(did);
    if (!subjects?.length) return [];
    const snapshots = await readRoomSnapshots(subjects, did);
    return subjects.flatMap((subject) => {
      const cached = snapshots.get(subject);
      return cached ? [joinedRoom(subject, cached.room, cached.joined)] : [];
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

      const [records] = await Promise.all([fetchMyRooms(user.did, user.pdsUrl), shelfStore.load()]);
      // Null is "the PDS didn't answer", not "you left every room": what's up
      // stays, rather than clearing Home's lanes on a blip. The same when the Shelf
      // didn't load, which is where the ones added privately are.
      const sure = records !== null && shelfStore.known;
      const here = sure ? [] : rooms.map((r) => r.subject);
      const shown = new Set(records?.map((r) => r.subject));
      const added = shelfStore.shared.flatMap((s) => (s.added ? [s.uri] : []));
      const mine = [...new Set([...shown, ...added])].filter((uri) => !here.includes(uri));

      const infos = await Promise.allSettled(mine.map((uri) => api.getRoom(uri)));
      const fresh = await Promise.all(
        mine.map(async (uri, i) => {
          const res = infos[i];
          if (res.status === 'fulfilled') {
            // With no answer about who's shown, what's cached of that stands.
            if (records) void writeRoomSnapshot(uri, user.did, res.value, shown.has(uri));
            return joinedRoom(uri, res.value, shown.has(uri));
          }
          // One room failing to load is not a reason to drop its lane: fall
          // back to its snapshot and try again next refresh.
          const cached = await readRoomSnapshot(uri, user.did);
          return cached ? joinedRoom(uri, cached.room, shown.has(uri)) : null;
        })
      );
      rooms = [
        ...rooms.filter((r) => here.includes(r.subject) && !changed.has(r.subject)),
        ...fresh
          .filter((r): r is JoinedRoom => r !== null && !changed.has(r.subject))
          // Shown or hidden here while this was out.
          .map((r) => ({ ...r, shown: readingAlongStore.mine(r.subject) ?? r.shown })),
        ...[...changed.values()].filter((r): r is JoinedRoom => r !== null),
      ];
      if (!sure) return;
      loadedForDid = user.did;
      void writeJoined(mine, user.did);
    } finally {
      loading = false;
      ready = true;
    }
  }

  /** The cached list: what the PDS and the server said, and what has changed here since. */
  function writeJoined(subjects: string[], did: string): Promise<void> {
    return writeJoinedRoomsCache(did, [
      ...subjects.filter((s) => !changed.has(s)),
      ...[...changed].filter(([, room]) => room).map(([s]) => s),
    ]);
  }

  function changeTo(subject: string, room: JoinedRoom | null): void {
    changed.set(subject, room);
    const at = rooms.findIndex((r) => r.subject === subject);
    const info = (room ?? rooms[at])?.info;
    if (auth.user && info)
      void writeRoomSnapshot(subject, auth.user.did, info, Boolean(room?.shown));
    if (!room) rooms = rooms.filter((r) => r.subject !== subject);
    else rooms = at < 0 ? [...rooms, room] : rooms.with(at, room);
    if (auth.user)
      void writeJoined(
        rooms.map((r) => r.subject),
        auth.user.did
      );
  }

  /** It's on their Shelf now, and they're `shown` reading it or not. */
  function put(info: RoomInfo, { shown }: { shown: boolean }): void {
    changeTo(info.uri, joinedRoom(info.uri, info, shown));
  }

  /** Off their Shelf. */
  const remove = (subject: string) => changeTo(subject, null);

  function setShown(subject: string, shown: boolean): void {
    const room = rooms.find((r) => r.subject === subject);
    if (room) changeTo(subject, { ...room, shown });
  }

  /** What an open one holds now, if it's one of these. */
  function update(info: RoomInfo): void {
    rooms = rooms.map((r) => (r.subject === info.uri ? joinedRoom(info.uri, info, r.shown) : r));
  }

  /** `item` was just added to one of these. */
  function noteAdded(subject: string, item: RoomItem): void {
    const room = rooms.find((r) => r.subject === subject);
    if (!room || room.items.some((i) => i.urlNormalized === item.urlNormalized)) return;
    const info = { ...room.info, items: [...room.items, item] };
    update(info);
    if (auth.user) void writeRoomSnapshot(subject, auth.user.did, info, room.shown);
  }

  function applyRead(subject: string, urlNormalized: string, readByMe: boolean, delta: number) {
    const room = rooms.find((r) => r.subject === subject);
    if (room) update(withRead(room.info, urlNormalized, readByMe, delta));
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
    update,
    put,
    remove,
    setShown,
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
