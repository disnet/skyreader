import { api, ApiError, ScopeUpgradeError } from '$lib/services/api';
import { permissionToast } from '$lib/services/permissions';
import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
import { roomsStore } from '$lib/stores/rooms.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { RoomInfo, RoomItem, SavedItem } from '$lib/types';
import { generateTid } from '$lib/utils/tid';

/**
 * Someone's collection on this reader's Shelf, which is private, and showing that
 * they're reading one, which isn't: that writes to their own repo, only ever because
 * they asked. Each answers whether it landed, and says so when it didn't.
 */
export async function addToShelf(room: RoomInfo): Promise<boolean> {
  if (!(await shelfStore.addShared(room.uri))) return false;
  roomsStore.put(room, { shown: false });
  return true;
}

/** Off the Shelf, and nobody sees they were reading it. */
export async function takeOffShelf(uri: string): Promise<boolean> {
  if (await mayBeShown(uri)) return hide(uri, false, "Couldn't take it off your Shelf");
  if (!(await shelfStore.removeShared(uri))) return false;
  roomsStore.remove(uri);
  return true;
}

// Asked, unless it's known here: another device may have shown them since, or the list
// not loaded. No answer counts as shown, so nobody is left on one without being told.
async function mayBeShown(uri: string): Promise<boolean> {
  if (roomsStore.find(uri)?.shown) return true;
  return api.getRoomJoined(uri).then(
    ({ joined }) => joined,
    () => true
  );
}

/** Show this reader on it, to anyone. It's on their Shelf then too. */
export async function showReading(room: RoomInfo): Promise<boolean> {
  try {
    await api.joinRoom(room.uri, generateTid());
  } catch (error) {
    report("Couldn't show you're reading", error);
    return false;
  }
  roomsStore.put(room, { shown: true });
  readingAlongStore.setMine(room.uri, true);
  return true;
}

/** `keep`: it stays on their Shelf. */
export const hideReading = (uri: string, keep: boolean) =>
  hide(uri, keep, "Couldn't stop showing you're reading");

async function hide(uri: string, keep: boolean, failure: string): Promise<boolean> {
  try {
    await api.leaveRoom(uri, keep);
  } catch (error) {
    report(failure, error);
    return false;
  }
  if (keep) roomsStore.setShown(uri, false);
  else roomsStore.remove(uri);
  shelfStore.noteHidden(uri, keep);
  readingAlongStore.setMine(uri, false);
  return true;
}

/** No longer public from here, so its owner isn't shown on it either, nor is it here twice. */
export async function leaveQuietly(uri: string): Promise<void> {
  const here = roomsStore.find(uri) || shelfStore.placeOf(uri).added;
  if (here || (await mayBeShown(uri))) await takeOffShelf(uri);
}

/** Add a page to a shared collection, in public. Null when it didn't land, having said so. */
export async function addToShared(
  uri: string,
  page: Pick<SavedItem, 'url'> &
    Partial<Pick<SavedItem, 'title' | 'description' | 'author' | 'publishedAt'>>
): Promise<RoomItem | null> {
  const { url, title, description, author, publishedAt } = page;
  const toast = toastStore.add('Adding…');
  try {
    const { item } = await api.addRoomItem(uri, { url, title, description, author, publishedAt });
    toastStore.update(toast, 'success', 'Added. Anyone can see it');
    return item;
  } catch (error) {
    if (error instanceof ScopeUpgradeError) {
      const prompt = permissionToast(error);
      toastStore.update(toast, 'error', `Couldn't add it. ${prompt.message}.`, prompt.action);
    } else {
      const closed = error instanceof Error && /not open/i.test(error.message);
      toastStore.update(
        toast,
        'error',
        closed ? 'Its owner has closed it to additions' : "Couldn't add it"
      );
    }
    return null;
  }
}

// It's a write to the reader's own PDS, and when that fails the useful words are
// the PDS's: the same record has been taken by one implementation and refused by
// another. A missing permission gets the one thing to press.
function report(failure: string, error: unknown) {
  const id = toastStore.add(failure);
  if (error instanceof ScopeUpgradeError) {
    const prompt = permissionToast(error);
    toastStore.update(id, 'error', `${failure}. ${prompt.message}.`, prompt.action);
  } else if (error instanceof ApiError && error.status >= 500 && error.message) {
    toastStore.update(id, 'error', `${failure}. Your account's server said: ${error.message}`);
  } else {
    toastStore.update(id, 'error');
  }
}
