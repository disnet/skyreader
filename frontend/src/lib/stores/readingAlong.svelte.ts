import { SvelteMap } from 'svelte/reactivity';
import { PRESENCE_READER_CAP, readPresenceCache, writeRoomPresence } from '$lib/services/roomCache';
import { fetchRoomMembers } from '$lib/services/rooms';
import { profileService } from '$lib/services/profiles';
import { auth } from './auth.svelte';
import type { BlueskyProfile } from '$lib/types';

/**
 * Who reads along with each shared collection: how many, and the first few to
 * draw. Everyone in it wrote a public readAlong record saying so. Painted from
 * the last reading here, then asked of Constellation once a session per
 * collection.
 */

export interface ReadingAlong {
  total: number;
  readers: BlueskyProfile[];
}

function createReadingAlongStore() {
  let byUri = $state<Record<string, ReadingAlong>>({});
  let cache: Promise<void> | null = null;
  const asked = new Set<string>();
  // This reader joined or left here, which Constellation takes a while to hear of.
  const mine = new SvelteMap<string, boolean>();

  async function fromCache() {
    for (const [uri, seen] of Object.entries(await readPresenceCache())) {
      byUri[uri] ??= { total: seen.total, readers: seen.readers ?? [] };
    }
  }

  async function load(uri: string): Promise<void> {
    // No local store (a locked-down browser): the network has them.
    await (cache ??= fromCache().catch(() => {}));
    if (asked.has(uri)) return;
    asked.add(uri);
    const dids = await fetchRoomMembers(uri);
    // Unreachable, not empty: what was here stands, and the next look asks again.
    if (dids === null) {
      asked.delete(uri);
      return;
    }
    const me = auth.user?.did;
    const joined = mine.get(uri);
    const all = dids.filter((did) => did !== me || joined !== false);
    if (me && joined && !all.includes(me)) all.unshift(me);
    const shown = all.slice(0, PRESENCE_READER_CAP);
    const profiles = await profileService.getProfiles(shown);
    const readers = shown.flatMap((did) => profiles.get(did) ?? []);
    // Nobody resolving among people who are there is a blip: keep the faces that are up.
    const next = {
      total: all.length,
      readers: readers.length > 0 || all.length === 0 ? readers : (byUri[uri]?.readers ?? []),
    };
    // They joined or left while this was out: it counted them wrong, so count again.
    if (mine.get(uri) !== joined) {
      asked.delete(uri);
      return load(uri);
    }
    byUri[uri] = next;
    void writeRoomPresence({ [uri]: next });
  }

  /** This reader joined, or left. */
  function setMine(uri: string, joined: boolean) {
    const me = auth.user;
    if (!me) return;
    mine.set(uri, joined);
    const { total, readers } = byUri[uri] ?? { total: 0, readers: [] };
    const there = readers.some((r) => r.did === me.did);
    const others = readers.filter((r) => r.did !== me.did);
    const next = joined
      ? {
          total: there ? total : total + 1,
          readers: [
            { did: me.did, handle: me.handle, displayName: me.displayName, avatar: me.avatarUrl },
            ...others,
          ],
        }
      : { total: Math.max(others.length, total - 1), readers: others };
    byUri[uri] = next;
    void writeRoomPresence({ [uri]: next });
  }

  return {
    of: (uri: string): ReadingAlong | undefined => byUri[uri],
    load,
    setMine,
    /** Whether this reader joined (or left) it here since the app opened. */
    mine: (uri: string): boolean | undefined => mine.get(uri),
  };
}

export const readingAlongStore = createReadingAlongStore();
