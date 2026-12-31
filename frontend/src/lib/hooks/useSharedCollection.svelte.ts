import { api } from '$lib/services/api';
import { profileService } from '$lib/services/profiles';
import { readRoomSnapshot, roomCacheDid, writeRoomSnapshot } from '$lib/services/roomCache';
import { collectionPageLink, type CollectionPageLink } from '$lib/services/rooms';
import { addToShelf, hideReading, showReading, takeOffShelf } from '$lib/services/readAlong';
import { auth } from '$lib/stores/auth.svelte';
import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
import { roomsStore, withRead } from '$lib/stores/rooms.svelte';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { BlueskyProfile, RoomInfo, RoomItem } from '$lib/types';

/**
 * The shared collection a page has open, by its at-uri: its pieces, whether this
 * reader has it on their Shelf and is shown reading it, and what they can do in it. Painted from the last copy here,
 * then refreshed behind the paint. Call during a component's init.
 */
export function useSharedCollection(uriOf: () => string | null) {
  let uri = $state<string | null>(null);
  let room = $state.raw<RoomInfo | null>(null);
  // Anyone can see they read it: as their repo said, unless they've changed it since.
  let wasShown = $state(false);
  let shown = $derived((uri ? readingAlongStore.mine(uri) : undefined) ?? wasShown);
  // Known, rather than assumed: offering what they've already done flickers.
  let shownKnown = $state(false);
  let onShelf = $derived(Boolean(uri && (shown || shelfStore.placeOf(uri).added)));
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
    wasShown = shownKnown = failed = busy = false;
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
      wasShown = cached.joined;
      shownKnown = true;
    }
    void readingAlongStore.load(target);
    const [info, mine] = await Promise.allSettled([api.getRoom(target), api.getRoomJoined(target)]);
    if (target !== uri) return;
    if (mine.status === 'fulfilled') {
      wasShown = mine.value.joined;
      shownKnown = true;
      if (roomsStore.find(target)?.shown !== shown) roomsStore.setShown(target, shown);
    } else if (!shownKnown && roomsStore.find(target)?.shown) {
      wasShown = shownKnown = true;
    }
    // With a copy on screen there's nothing to say: the next visit tries again.
    if (info.status === 'fulfilled') update(info.value);
    else if (!room) failed = true;
  }

  /** What it holds now, here and wherever else it shows. */
  function update(next: RoomInfo) {
    room = next;
    roomsStore.update(next);
    // Unknown isn't no: kept as that, the next visit would offer it again.
    if (shownKnown) {
      void writeRoomSnapshot(next.uri, roomCacheDid(auth.user?.did), next, shown);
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

  /** `next`: whether they're shown reading it, once that has landed. */
  async function change(act: (target: string) => Promise<boolean>, next: boolean) {
    const target = uri;
    if (!target || busy) return false;
    busy = true;
    const ok = await act(target);
    if (target !== uri) return ok;
    busy = false;
    if (ok && room) void writeRoomSnapshot(room.uri, roomCacheDid(auth.user?.did), room, next);
    return ok;
  }

  const show = () => change(async () => Boolean(room && (await showReading(room))), true);
  /** Their own is on their Shelf anyway, as a collection of theirs or as Everything. */
  const hide = () => change((target) => hideReading(target, !isOwn(target)), false);
  function isOwn(target: string): boolean {
    const { backing } = saveBackingStore;
    return (
      (backing && 'collectionUri' in backing && backing.collectionUri === target) ||
      shelfStore.collections.some((c) => c.link?.uri === target)
    );
  }
  const add = () => change(async () => Boolean(room && (await addToShelf(room))), false);
  /** One that won't open can come off too. */
  const takeOff = () => change(takeOffShelf, false);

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
    get shown() {
      return shown;
    },
    get shownKnown() {
      return shownKnown;
    },
    get onShelf() {
      return onShelf;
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
    show,
    hide,
    add,
    takeOff,
    markRead,
    noteAdded,
  };
}
