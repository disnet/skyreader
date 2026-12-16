// A Margin write the session isn't allowed to make yet waits for the reader to
// allow Margin access, instead of failing for good. A delete that never landed
// would otherwise let the next Margin sync bring the highlight back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncQueueEntry } from './db';

let rows: SyncQueueEntry[] = [];
let nextId = 1;

function collection(match: (entry: SyncQueueEntry) => boolean) {
  return {
    toArray: async () => rows.filter(match),
    sortBy: async (field: keyof SyncQueueEntry) =>
      rows.filter(match).sort((a, b) => Number(a[field]) - Number(b[field])),
    first: async () => rows.find(match),
    count: async () => rows.filter(match).length,
  };
}

vi.mock('./db', () => ({
  db: {
    transaction: async (_mode: string, _table: unknown, fn: () => Promise<void>) => fn(),
    syncQueue: {
      where: (index: string) => ({
        equals: (value: unknown) =>
          collection((entry) => {
            if (index === '[collection+key]') {
              const [c, k] = value as [string, string];
              return entry.collection === c && entry.key === k;
            }
            return (entry as unknown as Record<string, unknown>)[index] === value;
          }),
      }),
      add: async (entry: SyncQueueEntry) => {
        rows.push({ ...entry, id: nextId });
        return nextId++;
      },
      update: async (id: number, changes: Partial<SyncQueueEntry>) => {
        const row = rows.find((entry) => entry.id === id);
        if (row) Object.assign(row, changes);
        return row ? 1 : 0;
      },
      delete: async (id: number) => {
        rows = rows.filter((entry) => entry.id !== id);
      },
      bulkDelete: async (ids: number[]) => {
        rows = rows.filter((entry) => !ids.includes(entry.id!));
      },
      bulkUpdate: async (changes: { key: number; changes: Partial<SyncQueueEntry> }[]) => {
        for (const { key, changes: c } of changes) {
          const row = rows.find((entry) => entry.id === key);
          if (row) Object.assign(row, c);
        }
      },
    },
  },
}));

class ApiError extends Error {}
class RateLimitError extends Error {}
class ScopeUpgradeError extends Error {}
const api = { deleteMarginNote: vi.fn(), updateMarginNote: vi.fn() };
vi.mock('./api', () => ({ api, ApiError, RateLimitError, ScopeUpgradeError }));
vi.mock('$lib/stores/marginPublishQueue.svelte', () => ({
  marginPublishQueue: { add: vi.fn(), delete: vi.fn(), has: vi.fn() },
}));
const grant = vi.hoisted(() => ({ writable: null as boolean | null }));
vi.mock('$lib/stores/marginSync.svelte', () => ({
  marginSyncStore: {
    get writable() {
      return grant.writable;
    },
    setWritable: (value: boolean) => {
      grant.writable = value;
    },
  },
}));

const { syncQueue } = await import('./sync-queue');

const note = (rkey: string) => ({
  kind: 'note' as const,
  itemKey: 'item',
  highlightId: `margin:${rkey}`,
  source: 'https://example.com/a',
  exact: 'a quote',
  rkey,
});

describe('sync queue: Margin writes without the grant', () => {
  beforeEach(() => {
    rows = [];
    nextId = 1;
    grant.writable = null;
    vi.clearAllMocks();
  });

  it('keeps a refused delete pending, and stops asking for the rest of the session', async () => {
    api.deleteMarginNote.mockRejectedValue(new ScopeUpgradeError('needs margin'));
    await syncQueue.enqueue('delete', 'integration', 'a', note('3aaa'));
    await syncQueue.enqueue('delete', 'integration', 'b', note('3bbb'));

    const result = await syncQueue.processQueue();

    expect(result.failed).toBe(0);
    expect(rows.map((row) => row.status)).toEqual(['pending', 'pending']);
    expect(rows.every((row) => row.retryCount === 0)).toBe(true);
    // One refusal is enough to know: the second isn't sent.
    expect(api.deleteMarginNote).toHaveBeenCalledTimes(1);
    expect(grant.writable).toBe(false);

    await syncQueue.processQueue();
    expect(api.deleteMarginNote).toHaveBeenCalledTimes(1);
  });

  it('sends them once Margin writes can go through', async () => {
    grant.writable = true;
    api.deleteMarginNote.mockResolvedValue(undefined);
    await syncQueue.enqueue('delete', 'integration', 'a', note('3aaa'));
    await syncQueue.processQueue();
    expect(api.deleteMarginNote).toHaveBeenCalledWith('3aaa');
    expect(rows).toHaveLength(0);
  });

  it("doesn't hold a publish: it spends its retries as before, then fails", async () => {
    grant.writable = false;
    const create = vi.fn().mockRejectedValue(new ScopeUpgradeError('needs margin'));
    (api as Record<string, unknown>).createMarginNote = create;
    await syncQueue.enqueue('create', 'integration', 'a', note('3aaa'));
    for (let i = 0; i < 5; i++) await syncQueue.processQueue();
    expect(create).toHaveBeenCalledTimes(5);
    expect(rows[0].status).toBe('failed');
  });

  it('names the notes whose delete is still to go, so the sync leaves them out', async () => {
    await syncQueue.enqueue('delete', 'integration', 'a', note('3aaa'));
    await syncQueue.enqueue('delete', 'integration', 'b', note('3bbb'));
    await syncQueue.enqueue('update', 'integration', 'c', note('3ccc'));
    // A delete that failed for good left the note on Margin: it may come back.
    rows[1].status = 'failed';
    expect(await syncQueue.pendingMarginNoteDeleteRkeys()).toEqual(new Set(['3aaa']));
  });
});
