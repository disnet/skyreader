// Named `.component.test.ts` so it runs in the project that compiles runes —
// the store is a `.svelte.ts` module and `$state` needs the Svelte plugin.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight, HighlightChange } from '$lib/types';

const enqueue = vi.fn(async () => {});
let queued: HighlightChange[] = [];
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: { enqueue, pendingHighlightChanges: async () => queued },
}));

const api = {
  changeHighlights: vi.fn(async (_changes: HighlightChange[]) => ({ success: true })),
  getAllLabels: vi.fn(),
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
const sync = { isOnline: true };
vi.mock('./sync.svelte', () => ({ syncStore: sync }));
const saves: { articles: unknown[]; loading: boolean } = { articles: [], loading: false };
vi.mock('./saves.svelte', () => ({ savesStore: saves }));

const { itemLabelsStore } = await import('./itemLabels.svelte');

const ITEM = 'https://example.com/piece';
function hl(id: string): Highlight {
  return {
    id,
    selector: { exact: id },
    createdAt: Date.now(),
  } as unknown as Highlight;
}

const sent = () => api.changeHighlights.mock.calls.flatMap(([changes]) => changes);

beforeEach(() => {
  vi.clearAllMocks();
  queued = [];
  sync.isOnline = true;
  saves.articles = [];
});

describe('highlight writes', () => {
  it('send what changed, not the item’s whole list', async () => {
    const first = hl('first');
    await itemLabelsStore.addHighlight(ITEM, 'article', first);
    await itemLabelsStore.addHighlight(ITEM, 'article', hl('second'));
    await itemLabelsStore.setHighlightNote(ITEM, 'first', 'mine');
    await itemLabelsStore.removeHighlight(ITEM, 'second');

    const at = expect.any(Number);
    const item = { itemKey: ITEM, itemType: 'article', at };
    expect(sent()).toEqual([
      { ...item, id: 'first', highlight: first },
      { ...item, id: 'second', highlight: expect.objectContaining({ id: 'second' }) },
      { ...item, id: 'first', highlight: { ...first, note: 'mine' }, fields: ['note'] },
      { ...item, id: 'second', highlight: null },
    ]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('name the item’s other keys, so the server moves what it has under them', async () => {
    await itemLabelsStore.addHighlight('at://save', 'saved', hl('a'));
    saves.articles = [{ itemGuid: 'guid-1', uri: 'at://save', rkey: 'rk' }];
    await itemLabelsStore.addHighlight('at://save', 'saved', hl('b'));

    expect(sent().at(-1)).toMatchObject({
      id: 'b',
      itemKey: 'guid-1',
      aliases: ['at://save', 'rk'],
    });
    expect(itemLabelsStore.getHighlights('guid-1').map((h) => h.id)).toEqual(['a', 'b']);
  });

  it.each([
    ['offline', () => void (sync.isOnline = false)],
    ['refused', () => void api.changeHighlights.mockRejectedValueOnce(new Error('HTTP 500'))],
  ])('wait in the queue, one entry a highlight, when %s', async (name, given) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    given();
    const item = `https://example.com/${name}`;
    await itemLabelsStore.addHighlights(item, 'article', [hl(`${name}-a`), hl(`${name}-b`)]);
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2));
    expect(enqueue).toHaveBeenCalledWith(
      'update',
      'highlight',
      `${name}-a`,
      expect.objectContaining({ id: `${name}-a`, itemKey: item })
    );
  });
});

describe('removing several highlights at once', () => {
  it('takes out just those, in one request', async () => {
    const item = 'https://example.com/several';
    await itemLabelsStore.addHighlights(item, 'article', [hl('a'), hl('b'), hl('c')]);
    api.changeHighlights.mockClear();

    await itemLabelsStore.removeHighlights(item, ['a', 'c', 'missing']);

    expect(itemLabelsStore.getHighlights(item).map((h) => h.id)).toEqual(['b']);
    expect(api.changeHighlights).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when none of them are there', async () => {
    const item = 'https://example.com/none';
    await itemLabelsStore.addHighlights(item, 'article', [hl('a')]);
    api.changeHighlights.mockClear();

    await itemLabelsStore.removeHighlights(item, ['x']);

    expect(api.changeHighlights).not.toHaveBeenCalled();
  });
});
