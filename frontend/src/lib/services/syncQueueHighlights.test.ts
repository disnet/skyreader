// Highlight changes made offline: one entry a highlight, sent in one request, and
// never dropped because the highlight changed again while they were on their way.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight, HighlightChange } from '$lib/types';
import type { SyncQueueEntry } from './db';

let rows: SyncQueueEntry[] = [];
let nextId = 1;
const matching = (match: (entry: SyncQueueEntry) => boolean) => ({
  toArray: async () => rows.filter(match),
  sortBy: async (field: keyof SyncQueueEntry) =>
    rows.filter(match).sort((a, b) => Number(a[field]) - Number(b[field])),
  count: async () => rows.filter(match).length,
});
vi.mock('./db', () => ({
  db: {
    transaction: async (_mode: string, _table: unknown, run: () => Promise<void>) => run(),
    syncQueue: {
      where: (index: string) => ({
        equals: (value: unknown) =>
          matching((entry) => {
            if (index === '[collection+key]') {
              const [c, k] = value as [string, string];
              return entry.collection === c && entry.key === k;
            }
            return (entry as unknown as Record<string, unknown>)[index] === value;
          }),
      }),
      get: async (id: number) => rows.find((entry) => entry.id === id),
      add: async (entry: SyncQueueEntry) => void rows.push({ ...entry, id: nextId++ }),
      update: async (id: number, changes: Partial<SyncQueueEntry>) =>
        void (rows = rows.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry))),
      delete: async (id: number) => void (rows = rows.filter((entry) => entry.id !== id)),
    },
  },
}));
vi.mock('$lib/stores/marginSync.svelte', () => ({
  marginSyncStore: { writable: null, setWritable: vi.fn() },
}));

const api = { changeHighlights: vi.fn(async (_changes: HighlightChange[]) => ({ success: true })) };
class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}
class RateLimitError extends Error {}
class ScopeUpgradeError extends Error {}
vi.mock('./api', () => ({ api, ApiError, RateLimitError, ScopeUpgradeError }));

const { syncQueue } = await import('./sync-queue');

const change = (id: string, more: Partial<HighlightChange> = {}): HighlightChange => ({
  id,
  itemKey: 'guid',
  itemType: 'article',
  highlight: { id, createdAt: 1 } as Highlight,
  at: 5,
  ...more,
});
const enqueue = (c: HighlightChange) =>
  syncQueue.enqueue(c.highlight ? 'update' : 'delete', 'highlight', c.id, c);

describe('queued highlight changes', () => {
  beforeEach(() => {
    rows = [];
    api.changeHighlights.mockReset().mockResolvedValue({ success: true });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('go in one request, at the time each was made', async () => {
    await enqueue(change('a', { at: 1 }));
    await enqueue(change('b', { at: 2 }));
    expect(await syncQueue.processQueue()).toEqual({ processed: 2, failed: 0 });
    expect(api.changeHighlights).toHaveBeenCalledTimes(1);
    expect(api.changeHighlights.mock.calls[0][0].map((c) => [c.id, c.at])).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    expect(rows).toEqual([]);
  });

  it('still send a removal of one not sent yet: the server may have it', async () => {
    await enqueue(change('a'));
    await enqueue(change('a', { highlight: null, at: 6 }));
    await syncQueue.processQueue();
    expect(api.changeHighlights.mock.calls).toEqual([
      [[expect.objectContaining({ id: 'a', highlight: null, at: 6 })]],
    ]);
  });

  it('keep a change made while the last one was on its way', async () => {
    await enqueue(change('a'));
    api.changeHighlights.mockImplementationOnce(async () => {
      await enqueue(change('a', { highlight: null, at: 6 }));
      return { success: true };
    });
    await syncQueue.processQueue();
    expect(rows).toHaveLength(1);
    expect((await syncQueue.pendingHighlightChanges())[0].highlight).toBeNull();
  });

  it('send the rest when the server refuses one', async () => {
    await enqueue(change('bad'));
    await enqueue(change('good'));
    api.changeHighlights.mockImplementation(async (changes) => {
      if (changes.some((c) => c.id === 'bad')) throw new ApiError('Invalid highlight change', 400);
      return { success: true };
    });
    await syncQueue.processQueue();
    expect(rows.map((r) => r.key)).toEqual(['bad']);
  });

  it('wait, using up no tries, for a server that doesn’t know them yet', async () => {
    await enqueue(change('a'));
    api.changeHighlights.mockRejectedValue(new ApiError('Not found', 404));
    await syncQueue.processQueue();
    expect(rows[0]).toMatchObject({ status: 'pending', retryCount: 0 });
    expect(rows[0].retryAt).toBeGreaterThan(Date.now());
  });
});
