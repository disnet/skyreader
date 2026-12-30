import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedItem } from '$lib/types';

const save = (rkey: string, uri = `at://x/${rkey}`) => ({ rkey, uri }) as SavedItem;
let rows: SavedItem[] = [];
let queued = new Set<string>();
let online = true;
let provider: string | null = 'skyreader';

const savesStore = {
  rowsFor: vi.fn(async () => rows),
  removeMany: vi.fn(async () => {}),
  putBack: vi.fn(async (_: SavedItem[]) => {}),
};
const placed = vi.fn();
const onDesk = vi.fn();
const api = { restoreSavedTrash: vi.fn() };
const syncQueue = {
  pendingSavedRkeys: vi.fn(async () => queued),
  clearSavedDeletes: vi.fn(async (_: string[]) => {}),
};
type Action = { label: string; run?: () => void; href?: string };
const toasts: { state: string; message?: string; action?: Action }[] = [];
vi.mock('$lib/services/api', () => ({ api }));
vi.mock('$lib/services/sync-queue', () => ({ syncQueue }));
vi.mock('$lib/stores/saves.svelte', () => ({ savesStore }));
vi.mock('$lib/stores/shelf.svelte', () => ({ shelfStore: { forgetSaves: () => placed } }));
vi.mock('$lib/stores/sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return online;
    },
  },
}));
vi.mock('$lib/stores/desk.svelte', () => ({ deskStore: { rememberSaves: () => onDesk } }));
vi.mock('$lib/stores/saveBacking.svelte', () => ({
  saveBackingStore: {
    loaded: true,
    get backing() {
      return provider && { provider };
    },
    load: async () => {},
  },
}));
vi.mock('$lib/stores/toast.svelte', () => ({
  toastStore: {
    add: () => 0,
    update: (_: number, state: string, message?: string, action?: Action) =>
      toasts.push({ state, message, action }),
  },
}));

vi.stubGlobal('location', { pathname: '/saved' });

const { deleteSavesWithUndo } = await import('./deleteSaves');
const last = () => toasts[toasts.length - 1];

describe('deleteSavesWithUndo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toasts.length = 0;
    queued = new Set();
    provider = 'skyreader';
    online = true;
    api.restoreSavedTrash.mockImplementation(async (rkeys: string[]) => ({
      restored: rkeys,
      alreadySaved: [],
      missing: [],
    }));
  });

  async function deleteThenUndo(rkeys: string[]) {
    await deleteSavesWithUndo(rkeys);
    toasts.at(-1)!.action!.run!();
    const before = toasts.length;
    await vi.waitFor(() => expect(toasts.length).toBeGreaterThan(before));
  }

  it('puts them back from the trash, 50 at a time, and where they were', async () => {
    rows = Array.from({ length: 60 }, (_, i) => save(`r${i}`));
    await deleteThenUndo(rows.map((r) => r.rkey));
    expect(api.restoreSavedTrash.mock.calls.map(([k]) => k.length)).toEqual([50, 10]);
    expect(savesStore.putBack).toHaveBeenCalledWith(rows);
    expect(placed.mock.calls[0][0].size).toBe(60);
    expect(onDesk).toHaveBeenCalled();
    expect(last().message).toBe('Put back 60 items');
  });

  it('drops a queued delete, asking the server only when it can', async () => {
    rows = [save('a')];
    queued = new Set(['a']);
    online = false;
    await deleteThenUndo(['a']);
    expect(syncQueue.clearSavedDeletes).toHaveBeenCalledWith(['a']);
    expect(api.restoreSavedTrash).not.toHaveBeenCalled();
    expect(savesStore.putBack).toHaveBeenCalledWith(rows);
  });

  it.each(['restored', 'missing'])(
    'asks about a queued delete whose answer was lost: %s, it comes back',
    async (answer) => {
      rows = [save('a')];
      queued = new Set(['a']);
      api.restoreSavedTrash.mockResolvedValue({
        restored: [],
        alreadySaved: [],
        missing: [],
        [answer]: ['a'],
      });
      await deleteThenUndo(['a']);
      expect(api.restoreSavedTrash).toHaveBeenCalledWith(['a']);
      expect(savesStore.putBack).toHaveBeenCalledWith(rows);
      expect(last().message).toBe('Put back');
    }
  );

  it('says so when one is nowhere to be found', async () => {
    rows = [save('a')];
    api.restoreSavedTrash.mockResolvedValue({ restored: [], alreadySaved: [], missing: ['a'] });
    await deleteThenUndo(['a']);
    expect(last().state).toBe('error');
  });

  it('puts back what it could, and points to the rest, when the server fails', async () => {
    rows = Array.from({ length: 60 }, (_, i) => save(`r${i}`));
    api.restoreSavedTrash
      .mockResolvedValueOnce({
        restored: rows.slice(0, 50).map((r) => r.rkey),
        alreadySaved: [],
        missing: [],
      })
      .mockRejectedValueOnce(new Error('offline'));
    await deleteThenUndo(rows.map((r) => r.rkey));
    expect(savesStore.putBack.mock.calls[0][0]).toHaveLength(50);
    expect(last()).toMatchObject({ state: 'error', action: { href: '/settings/library#saved' } });
  });

  it('offers no Undo for saves backed elsewhere, or that the server never had', async () => {
    rows = [save('a')];
    provider = 'semble';
    await deleteSavesWithUndo(['a']);
    expect(last()).toMatchObject({ state: 'success', message: 'Deleted', action: undefined });
    provider = null;
    await deleteSavesWithUndo(['a']);
    expect(last().action).toBeUndefined();
    provider = 'skyreader';
    rows = [save('a', '')];
    await deleteSavesWithUndo(['a']);
    expect(last().action).toBeUndefined();
  });
});
