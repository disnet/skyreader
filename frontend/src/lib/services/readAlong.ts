import { api, ApiError, ScopeUpgradeError } from '$lib/services/api';
import { permissionToast } from '$lib/services/permissions';
import { readingAlongStore } from '$lib/stores/readingAlong.svelte';
import { roomsStore } from '$lib/stores/rooms.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { RoomInfo, RoomItem, SavedItem } from '$lib/types';
import { generateTid } from '$lib/utils/tid';

/**
 * Reading along with a shared collection, and stopping. Both write to the
 * reader's own repo, in public: only ever because they asked. Each answers
 * whether it landed, and says so when it didn't.
 */
export async function readAlong(room: RoomInfo): Promise<boolean> {
  try {
    await api.joinRoom(room.uri, generateTid());
  } catch (error) {
    report("Couldn't start reading along", error);
    return false;
  }
  roomsStore.noteJoined(room);
  readingAlongStore.setMine(room.uri, true);
  return true;
}

export async function stopReadingAlong(uri: string): Promise<boolean> {
  try {
    await api.leaveRoom(uri);
  } catch (error) {
    report("Couldn't stop reading along", error);
    return false;
  }
  roomsStore.noteLeft(uri);
  shelfStore.forgetShared(uri);
  readingAlongStore.setMine(uri, false);
  return true;
}

/** No longer public from here, so its owner isn't shown on it either. */
export async function leaveQuietly(uri: string): Promise<void> {
  // Asked, unless it's known here: a list that didn't load would leave them on it.
  // With no answer it's tried all the same, which says so if it fails.
  const on =
    roomsStore.find(uri) ||
    (await api.getRoomJoined(uri).then(
      ({ joined }) => joined,
      () => true
    ));
  if (on) await stopReadingAlong(uri);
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
