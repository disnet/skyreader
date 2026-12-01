// Named `.component.test.ts` so it runs in the project that compiles runes —
// the store is a `.svelte.ts` module and `$state` needs the Svelte plugin.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight } from '$lib/types';

const enqueue = vi.fn(async () => {});
vi.mock('$lib/services/sync-queue', () => ({ syncQueue: { enqueue } }));

const api = {
  addLabel: vi.fn(async () => ({ success: true })),
  deleteLabel: vi.fn(async () => {}),
};
vi.mock('$lib/services/api', () => ({ api }));

const table = () => ({
  get: async () => undefined,
  put: async () => {},
  toArray: async () => [],
  where: () => ({
    equals: () => ({
      delete: async () => {},
      first: async () => undefined,
      toArray: async () => [],
    }),
  }),
  bulkPut: async () => {},
  clear: async () => {},
});
vi.mock('$lib/services/db', () => ({
  db: { itemLabels: table(), articles: table(), saved: table() },
  getMetadata: async () => undefined,
  setMetadata: async () => {},
}));
vi.mock('$lib/services/safeDb.svelte', () => ({
  safePut: async () => {},
  safeBulkPut: async () => {},
}));

vi.mock('./auth.svelte', () => ({ auth: { isAuthenticated: true } }));
vi.mock('./sync.svelte', () => ({ syncStore: { isOnline: true } }));
vi.mock('./saves.svelte', () => ({ savesStore: { articles: [], loading: false } }));

const { itemLabelsStore } = await import('./itemLabels.svelte');

const ITEM = 'https://example.com/piece';
function hl(id: string): Highlight {
  return {
    id,
    selector: { exact: id },
    createdAt: Date.now(),
  } as unknown as Highlight;
}

describe('highlight writes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replace, and a removal propagates', async () => {
    await itemLabelsStore.addHighlight(ITEM, 'article', hl('acct-1'));
    expect(api.addLabel).toHaveBeenCalledWith(expect.not.objectContaining({ mode: 'merge' }));

    await itemLabelsStore.removeHighlight(ITEM, 'acct-1');
    expect(api.deleteLabel).toHaveBeenCalled();
  });
});

describe('removing several highlights at once', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('takes out just those, in one write', async () => {
    const item = 'https://example.com/several';
    await itemLabelsStore.addHighlights(item, 'article', [hl('a'), hl('b'), hl('c')]);
    api.addLabel.mockClear();

    await itemLabelsStore.removeHighlights(item, ['a', 'c', 'missing']);

    expect(itemLabelsStore.getHighlights(item).map((h) => h.id)).toEqual(['b']);
    expect(api.addLabel).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when none of them are there', async () => {
    const item = 'https://example.com/none';
    await itemLabelsStore.addHighlights(item, 'article', [hl('a')]);
    api.addLabel.mockClear();

    await itemLabelsStore.removeHighlights(item, ['x']);

    expect(api.addLabel).not.toHaveBeenCalled();
    expect(api.deleteLabel).not.toHaveBeenCalled();
  });
});
