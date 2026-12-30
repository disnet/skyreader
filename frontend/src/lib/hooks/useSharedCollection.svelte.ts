import { api } from '$lib/services/api';
import { profileService } from '$lib/services/profiles';
import { readRoomSnapshot, roomCacheDid, writeRoomSnapshot } from '$lib/services/roomCache';
import { collectionPageLink, type CollectionPageLink } from '$lib/services/rooms';
import { readAlong, stopReadingAlong } from '$lib/services/readAlong';
import { auth } from '$lib/stores/auth.svelte';
import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
import { roomsStore, withRead } from '$lib/stores/rooms.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { BlueskyProfile, RoomInfo, RoomItem } from '$lib/types';

/**
 * The shared collection a page has open, by its at-uri: its pieces, whether this
 * reader reads along, and what they can do in it. Painted from the last copy here,
 * then refreshed behind the paint. Call during a component's init.
 */
export function useSharedCollection(uriOf: () => string | null) {
  let uri = $state<string | null>(null);
  let room = $state.raw<RoomInfo | null>(null);
  // As their repo said, unless they've joined or left since.
  let wasJoined = $state(false);
  let joined = $derived((uri ? readingAlongStore.mine(uri) : undefined) ?? wasJoined);
  // Known, rather than assumed: offering to read along to someone who does flickers.
  let joinedKnown = $state(false);
  let busy = $state(false);
  let failed = $state(false);
  let link = $state<CollectionPageLink | null>(null);
  // Who owns it, and who added its pieces.
  let people = $state.raw(new Map<string, BlueskyProfile>());

  $effect(() => {
    // The layout sends a signed-out visitor through sign-in; reading without a
    // session would be taken for one that died.
    const next = auth.isAuthenticated ? uriOf() : null;
    if (next === uri) return;
    uri = next;
    room = null;
    wasJoined = joinedKnown = failed = busy = false;
    link = null;
    people = new Map();
    if (next) void open(next);
  });

  async function open(target: string) {
    const did = roomCacheDid(auth.user?.did);
    const cached = await readRoomSnapshot(target, did);
    if (target !== uri) return;
    if (cached) {
      room = cached.room;
      wasJoined = cached.joined;
      joinedKnown = true;
    }
    void readingAlongStore.load(target);
    const [info, mine] = await Promise.allSettled([api.getRoom(target), api.getRoomJoined(target)]);
    if (target !== uri) return;
    if (mine.status === 'fulfilled') {
      wasJoined = mine.value.joined;
      joinedKnown = true;
    } else if (!joinedKnown && roomsStore.find(target)) {
      wasJoined = joinedKnown = true;
    }
    // With a copy on screen there's nothing to say: the next visit tries again.
    if (info.status === 'fulfilled') update(info.value);
    else if (!room) failed = true;
  }

  /** What it holds now, here and wherever else it shows. */
  function update(next: RoomInfo) {
    room = next;
    roomsStore.put(next);
    // Unknown isn't no: kept as that, the next visit would offer it again.
    if (joinedKnown) {
      void writeRoomSnapshot(next.uri, roomCacheDid(auth.user?.did), next, joined);
    }
  }

  $effect(() => {
    const now = room;
    if (!now) return;
    const dids = [
      ...new Set([now.ownerDid, ...now.items.flatMap((i) => (i.addedBy ? [i.addedBy] : []))]),
    ];
    void profileService.getProfiles(dids).then((found) => {
      if (now.uri !== uri) return;
      people = found;
      link = collectionPageLink(now.uri, found.get(now.ownerDid)?.handle);
    });
  });

  async function setJoined(next: boolean): Promise<boolean> {
    const target = room;
    if (!target || busy) return false;
    busy = true;
    const ok = next ? await readAlong(target) : await stopReadingAlong(target.uri);
    if (target.uri !== uri) return ok;
    busy = false;
    if (ok && room) void writeRoomSnapshot(room.uri, roomCacheDid(auth.user?.did), room, next);
    return ok;
  }

  /** Done with a piece here: one more in its anonymous count. There's no taking it back. */
  async function markRead(item: RoomItem) {
    const target = room;
    if (!target || item.readByMe) return;
    update(withRead(target, item.urlNormalized, true, 1));
    try {
      await api.recordRoomRead(target.uri, item.url);
    } catch {
      if (room?.uri === target.uri) update(withRead(room, item.urlNormalized, false, -1));
      toastStore.update(toastStore.add("Couldn't add you to the count"), 'error');
    }
  }

  /** Shown at once, rather than when the network's index hears of it. */
  function noteAdded(item: RoomItem) {
    if (!room || room.items.some((i) => i.urlNormalized === item.urlNormalized)) return;
    update({ ...room, items: [...room.items, item] });
  }

  return {
    get room() {
      return room;
    },
    get joined() {
      return joined;
    },
    get joinedKnown() {
      return joinedKnown;
    },
    get busy() {
      return busy;
    },
    get failed() {
      return failed;
    },
    get link() {
      return link;
    },
    get people() {
      return people;
    },
    setJoined,
    markRead,
    noteAdded,
  };
}
