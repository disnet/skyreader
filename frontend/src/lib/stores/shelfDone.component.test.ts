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
    find: () => undefined,
  },
}));

const { shelfStore } = await import('./shelf.svelte');

describe('shelfStore', () => {
  beforeEach(() => {
    archived.clear();
    kept.state = null;
  });

  it('puts a save back in the Queue under all its keys', async () => {
    for (const key of ['at://r1', URL_, 'r1', 'at://other']) archived.add(key);
    await shelfStore.setDone(save, false);
    expect([...archived]).toEqual(['at://other']);
  });

  it('counts a book as worth coming back to, even one once taken off the Shelf', () => {
    kept.state = false;
    expect(shelfStore.isReference(book)).toBe(true);
    expect(shelfStore.isReference(save)).toBe(false);
  });
});
