// Done and back in the Queue from the Shelf, and which saves count as worth
// coming back to. Named `.component.test.ts` so the runes in the stores compile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedItem } from '$lib/types';

const URL_ = 'https://example.com/a';
const save = { rkey: 'r1', uri: 'at://r1', url: URL_, title: 'A' } as SavedItem;
const book = { rkey: 'r2', uri: 'at://r2', url: '', contentType: 'epub' } as SavedItem;

const archived = vi.hoisted(() => new Set<string>());
const kept = vi.hoisted(() => ({ state: null as boolean | null }));

vi.mock('$lib/services/api', () => ({ api: {} }));
vi.mock('$lib/services/db', () => ({ getMetadata: async () => null, setMetadata: async () => {} }));
vi.mock('$lib/services/liveDb.svelte', () => ({
  liveDb: { articles: [{ guid: 'guid-a', url: 'https://example.com/a?utm_source=x' }] },
}));
vi.mock('./social.svelte', () => ({
  socialStore: { documents: [{ recordUri: 'at://doc-b', canonicalUrl: 'https://example.com/b' }] },
}));
vi.mock('./auth.svelte', () => ({ auth: { user: { did: 'did:plc:me' }, isAuthenticated: true } }));
vi.mock('./sync.svelte', () => ({ syncStore: { isOnline: true } }));
vi.mock('./toast.svelte', () => ({ toastStore: {} }));
vi.mock('./itemLabels.svelte', () => ({
  itemLabelsStore: {
    getKeptState: () => kept.state,
    isArchived: (key: string) => archived.has(key),
    archiveItem: async (key: string) => void archived.add(key),
    unarchiveItem: async (key: string) => void archived.delete(key),
  },
}));
vi.mock('./saves.svelte', () => ({
  savesStore: {
    articles: [],
    find: (key: string) => (key.startsWith(URL_) ? save : undefined),
  },
}));

const { shelfStore } = await import('./shelf.svelte');

describe('shelfStore', () => {
  beforeEach(() => {
    archived.clear();
    kept.state = null;
  });

  it('puts a save back in the Queue that was done from its feed post', async () => {
    for (const key of ['at://r1', URL_, 'r1', 'guid-a', 'at://doc-b']) archived.add(key);
    await shelfStore.setDone(save, false);
    expect([...archived]).toEqual(['at://doc-b']);
  });

  it('counts a book as worth coming back to, even one once taken off the Shelf', () => {
    kept.state = false;
    expect(shelfStore.isReference(book)).toBe(true);
    expect(shelfStore.isReference(save)).toBe(false);
  });
});
