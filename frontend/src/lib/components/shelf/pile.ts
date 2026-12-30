import { savedCoverUrl } from '$lib/services/api';
import type { JoinedRoom } from '$lib/stores/rooms.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import type { RoomItem, SavedItem, ShelfCollection, ShelfSharedPlace } from '$lib/types';
import { sortRoomItems } from '$lib/utils/roomArticle';
import { eachOnce, pieceAsSave, pieceKey } from '$lib/utils/sharedCollection';

/** The Shelf's views that aren't collections (`?collection=`). */
export const EVERYTHING = 'everything';
/** Put on the Shelf by hand, when it held only what was put there, and in no collection. */
export const KEPT = 'kept';
/** Collections to read along with. */
export const READ_ALONG = 'read-along';

/** What shows in a pile: up to three, the top one first, those with a picture before the rest. */
export function pileCovers(items: SavedItem[]): SavedItem[] {
  const pictured: SavedItem[] = [];
  const plain: SavedItem[] = [];
  for (const save of items) {
    if (pictured.length === 3) break;
    if (savedCoverUrl(save)) pictured.push(save);
    else if (plain.length < 3) plain.push(save);
  }
  return [...pictured, ...plain].slice(0, 3);
}

/** A cover's name while a pile spreads into the page, or gathers again. */
export function coverName(key: string): string {
  return `cover-${key.replace(/[^\w-]/g, '-')}`;
}

/** A shared collection's pieces, in its order: this reader's save of each, or a stand-in. */
export function sharedPieces(items: RoomItem[]): SavedItem[] {
  const pieces = sortRoomItems(items).map(
    (item) => savesStore.getByUrl(item.url) ?? pieceAsSave(item)
  );
  return eachOnce(pieces, pieceKey);
}

/** A pile on the Shelf: a collection of their own, or someone's they read along with. */
export interface ShelfPile {
  /** the collection's id, or the shared one's at-uri */
  id: string;
  name: string;
  pinned: boolean;
  own?: ShelfCollection;
  room?: JoinedRoom;
}

/** One of their own that they also read along with is one pile: theirs. */
export function sharedByOthers<T extends { subject: string }>(
  rooms: T[],
  collections: Pick<ShelfCollection, 'link'>[]
): T[] {
  const own = new Set(collections.map((c) => c.link?.uri));
  return rooms.filter((room) => !own.has(room.subject));
}

/** Every pile in the reader's order, the pinned ones first. */
export function shelfPiles(
  collections: ShelfCollection[],
  rooms: JoinedRoom[],
  placeOf: (uri: string) => ShelfSharedPlace
): ShelfPile[] {
  const at: { pile: ShelfPile; position: number }[] = collections.map((own) => ({
    pile: { id: own.id, name: own.name, pinned: Boolean(own.pinned), own },
    position: own.position,
  }));
  for (const room of sharedByOthers(rooms, collections)) {
    const place = placeOf(room.subject);
    at.push({
      pile: { id: room.subject, name: room.name ?? 'Untitled', pinned: place.pinned, room },
      position: place.position ?? Number.POSITIVE_INFINITY,
    });
  }
  // Not a subtraction: two with no place yet would come out as NaN.
  at.sort((a, b) => (a.position === b.position ? 0 : a.position < b.position ? -1 : 1));
  const piles = at.map((a) => a.pile);
  return [...piles.filter((p) => p.pinned), ...piles.filter((p) => !p.pinned)];
}
