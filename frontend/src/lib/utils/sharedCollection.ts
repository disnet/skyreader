import type { BlueskyProfile, RoomInfo, RoomItem, SavedItem } from '$lib/types';
import { toastStore } from '$lib/stores/toast.svelte';
import { sharedPath } from './viewNav';

/** The words and shapes the shared-collection surfaces have in common. */

export function readingAlongLabel(n: number): string {
  return n === 1 ? '1 reading along' : `${n.toLocaleString()} reading along`;
}

export function nameOf(
  profile: Pick<BlueskyProfile, 'displayName' | 'handle'> | undefined
): string | null {
  return profile?.displayName?.trim() || profile?.handle || null;
}

/** "Priya’s", or null until who that is is known. */
export function ownerLabel(
  room: Pick<RoomInfo, 'ownerDid'>,
  people: Map<string, BlueskyProfile>,
  me: string | undefined
): string | null {
  if (room.ownerDid === me) return 'Yours';
  const name = nameOf(people.get(room.ownerDid));
  return name && `${name}’s`;
}

export function readCountLabel(n: number): string | null {
  return n > 0 ? `${n.toLocaleString()} read it` : null;
}

/** "3 people have read it in “How to read”". */
export function haveReadIt(n: number, name: string): string {
  const people = n === 1 ? '1 person has' : `${n.toLocaleString()} people have`;
  return `${people} read it in “${name}”`;
}

/** The address to give someone, which opens it on their Shelf. */
export function sharedLink(uri: string): string {
  return `${location.origin}${sharedPath(uri)}`;
}

/** A piece in a shared collection as the Shelf draws a save. It isn't one: it has no rkey. */
export function pieceAsSave(item: RoomItem): SavedItem {
  let domain: string | null = null;
  try {
    domain = new URL(item.url).hostname;
  } catch {
    // Shown without one.
  }
  return {
    rkey: '',
    uri: '',
    url: item.url,
    title: item.title ?? null,
    author: item.author ?? null,
    description: item.description ?? null,
    content: null,
    contentType: null,
    domain,
    image: item.image ?? null,
    wordCount: null,
    publishedAt: null,
    savedAt: item.addedAt ?? '',
    source: 'url',
  };
}

/** What names a piece in a list that may hold ones that aren't saved. */
export function pieceKey(save: Pick<SavedItem, 'rkey' | 'url'>): string {
  return save.rkey || save.url;
}

/** The first of each. Two pieces can be one save: a tracking link, and the page it goes to. */
export function eachOnce<T>(list: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((item) => !seen.has(keyOf(item)) && seen.add(keyOf(item)));
}

export async function copySharedLink(uri: string): Promise<void> {
  const id = toastStore.add('Copying…');
  try {
    await navigator.clipboard.writeText(sharedLink(uri));
    toastStore.update(id, 'success', 'Link copied');
  } catch {
    toastStore.update(id, 'error', "Couldn't copy the link");
  }
}
