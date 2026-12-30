import { auth } from '$lib/stores/auth.svelte';
import { roomsStore } from '$lib/stores/rooms.svelte';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import type { SavedItem, ShelfCollection } from '$lib/types';
import { urlKey } from '$lib/utils/urlKey';

/**
 * Who can see what's on the Shelf. A collection is public while it's kept on Semble,
 * Margin or their public bookmarks (its `link`), and so is Everything (the save
 * backing). Whatever is in either is public, wherever else it lies.
 */

/** null while it isn't known: never say it's private then. */
export function everythingPublic(): boolean | null {
  const { backing } = saveBackingStore;
  return backing && backing.provider !== 'skyreader';
}

/** What the button beside a name says; null while that isn't known. */
export function whoCanSee(
  collection: ShelfCollection | null
): { label: string; open: boolean } | null {
  if (collection?.link) return { label: 'Anyone', open: true };
  const all = everythingPublic();
  if (!collection) {
    if (all) return { label: 'Anyone', open: true };
    if (all === null || !shelfStore.known) return null;
    const n = shelfStore.collections.filter((c) => c.link).length;
    return {
      label: n ? `Only you, except ${n} ${n === 1 ? 'collection' : 'collections'}` : 'Only you',
      open: false,
    };
  }
  if (all === null) return null;
  return all && shelfStore.linkSplit(collection.id).linkable > 0
    ? { label: 'Articles public', open: true }
    : { label: 'Only you', open: false };
}

/** "“A”", "“A” and “B”", "“A”, “B” and 3 more". */
export function names(list: string[]): string {
  const quoted = list.map((name) => `“${name}”`);
  if (quoted.length <= 2) return quoted.join(' and ');
  return `${quoted.slice(0, 2).join(', ')} and ${quoted.length - 2} more`;
}

/**
 * Who can see one save by what's on the Shelf; null while that isn't known. A copy
 * may be public elsewhere (one saved to Semble by hand, or left there when this went
 * private), so it never says that nobody else can see it.
 */
export function whoCanSeeSave(save: SavedItem): { label: string; open: boolean } | null {
  // Only what has a web address goes anywhere else.
  const key = save.source === 'upload' || !save.url ? null : urlKey(save.url);
  if (key) {
    const all = everythingPublic();
    if (all) return { label: 'Public in Everything', open: true };
    const ids = shelfStore.collectionIdsFor(save);
    const open = [
      ...shelfStore.collections.filter((c) => c.link && ids.includes(c.id)).map((c) => c.name),
      // Someone else's, that they added it to.
      ...roomsStore.rooms
        .filter((r) => r.items.some((i) => i.urlNormalized === key && i.addedBy === auth.user?.did))
        .map((r) => r.name ?? 'Untitled'),
    ];
    if (open.length > 0) return { label: `Public in ${names([...new Set(open)])}`, open: true };
    if (all === null || !shelfStore.known || !roomsStore.known) return null;
  }
  return { label: 'Private on your Shelf', open: false };
}
