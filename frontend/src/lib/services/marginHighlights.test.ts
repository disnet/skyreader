// Saving a highlight to Margin writes an `at.margin.note` record to the
// reader's own atproto repo. Unlike a local highlight — where the offline queue
// IS the migration on sign-in — a queued Margin note could never drain without
// both a session and a granted Margin scope, so for a guest the queue would be
// a false promise. The surfaces hide the action; this pins the backstop.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight } from '$lib/types';

const api = {
  createMarginNote: vi.fn(async () => ({ uri: 'at://uri', rkey: 'rk' })),
  deleteMarginNote: vi.fn(async () => {}),
  updateMarginNote: vi.fn(async () => {}),
};
class ScopeUpgradeError extends Error {}
class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string
  ) {
    super(message);
  }
}
vi.mock('$lib/services/api', () => ({ api, ScopeUpgradeError, ApiError }));

const enqueue = vi.fn(async () => {});
const cancelPending = vi.fn(async () => {});
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: { enqueue, cancelPending },
  rateLimitRetryAt: () => null,
}));

const syncState = { isOnline: true };
vi.mock('$lib/stores/sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return syncState.isOnline;
    },
  },
}));

const toastStore = { add: vi.fn(() => 1), update: vi.fn() };
vi.mock('$lib/stores/toast.svelte', () => ({ toastStore }));

const labelHighlights: Highlight[] = [];
const itemLabelsStore = {
  setHighlightMargin: vi.fn(async () => {}),
  setHighlightsMarginSynced: vi.fn(async () => {}),
  getHighlights: vi.fn(() => labelHighlights),
};
vi.mock('$lib/stores/itemLabels.svelte', () => ({ itemLabelsStore }));

const authState = { isGuest: true };
vi.mock('$lib/stores/auth.svelte', () => ({
  auth: {
    get isGuest() {
      return authState.isGuest;
    },
  },
}));

vi.mock('$lib/services/db', () => ({ db: {} }));

const {
  setHighlightsMarginVisibility,
  saveHighlightToMargin,
  removeHighlightFromMargin,
  updateHighlightNoteOnMargin,
  marginDedupKey,
} = await import('./marginHighlights');
const { marginPublishQueue } = await import('$lib/stores/marginPublishQueue.svelte');

const HIGHLIGHT = {
  id: 'h1',
  selector: { exact: 'a passage' },
  createdAt: 0,
} as unknown as Highlight;
const SOURCE = 'https://example.com/piece';

describe('saveHighlightToMargin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.isGuest = true;
    syncState.isOnline = true;
  });

  it('refuses for a guest without queueing a note that could never drain', async () => {
    const ok = await saveHighlightToMargin('item-1', HIGHLIGHT, SOURCE, 'A Piece');
    expect(ok).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
    expect(api.createMarginNote).not.toHaveBeenCalled();
  });

  it('offers the guest somewhere to go rather than failing silently', async () => {
    await saveHighlightToMargin('item-1', HIGHLIGHT, SOURCE);
    expect(toastStore.update).toHaveBeenCalledWith(
      1,
      'error',
      undefined,
      expect.objectContaining({ href: expect.stringContaining('/auth/login') })
    );
  });

  it('writes to Margin for an account', async () => {
    authState.isGuest = false;
    const ok = await saveHighlightToMargin('item-1', HIGHLIGHT, SOURCE, 'A Piece');
    expect(ok).toBe(true);
    expect(api.createMarginNote).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('still queues for an offline account — that entry can drain', async () => {
    authState.isGuest = false;
    syncState.isOnline = false;
    const ok = await saveHighlightToMargin('item-1', HIGHLIGHT, SOURCE, 'A Piece');
    expect(ok).toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(api.createMarginNote).not.toHaveBeenCalled();
  });

  it('says nothing when quiet, for a caller reporting several as one', async () => {
    authState.isGuest = false;
    expect(await saveHighlightToMargin('item-1', HIGHLIGHT, SOURCE, 'A', { quiet: true })).toBe(
      true
    );
    syncState.isOnline = false;
    expect(
      await saveHighlightToMargin('item-1', { ...HIGHLIGHT, id: 'h-2' }, SOURCE, 'A', {
        quiet: true,
      })
    ).toBe(true);
    expect(toastStore.add).not.toHaveBeenCalled();
  });

  it('still asks for a missing permission when quiet', async () => {
    authState.isGuest = false;
    api.createMarginNote.mockRejectedValueOnce(new ScopeUpgradeError());
    const ok = await saveHighlightToMargin('item-1', { ...HIGHLIGHT, id: 'h-3' }, SOURCE, 'A', {
      quiet: true,
    });
    expect(ok).toBe(false);
    expect(toastStore.update).toHaveBeenCalledWith(
      1,
      'error',
      expect.anything(),
      expect.anything()
    );
  });
});

describe('an offline publish, and taking it back', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.isGuest = false;
    syncState.isOnline = false;
  });

  it('reads as published while queued, and removal cancels it', async () => {
    const hl = { ...HIGHLIGHT, id: 'queued-1' } as Highlight;
    await saveHighlightToMargin('item-1', hl, SOURCE);
    expect(marginPublishQueue.has('queued-1')).toBe(true);

    // Publishing again doesn't queue a second copy.
    await saveHighlightToMargin('item-1', hl, SOURCE);
    expect(enqueue).toHaveBeenCalledTimes(1);

    await removeHighlightFromMargin('item-1', hl);
    expect(cancelPending).toHaveBeenCalledWith('integration', marginDedupKey('item-1', 'queued-1'));
    expect(marginPublishQueue.has('queued-1')).toBe(false);
  });

  it("queues a delete under its own key, so a later publish can't merge over it", async () => {
    const hl = {
      ...HIGHLIGHT,
      id: 'synced-1',
      marginUri: 'at://old',
      marginRkey: 'old',
    } as Highlight;
    await removeHighlightFromMargin('item-1', hl);
    await saveHighlightToMargin('item-1', { ...HIGHLIGHT, id: 'synced-1' } as Highlight, SOURCE);

    const [deleteCall, createCall] = enqueue.mock.calls as unknown as [string, string, string][];
    expect(deleteCall[0]).toBe('delete');
    expect(createCall[0]).toBe('create');
    expect(deleteCall[2]).not.toBe(createCall[2]);
  });
});

describe('updateHighlightNoteOnMargin', () => {
  const linked = { ...HIGHLIGHT, note: 'edit', marginRkey: 'rk', marginUri: 'at://u' } as Highlight;

  beforeEach(() => {
    vi.clearAllMocks();
    syncState.isOnline = true;
    labelHighlights.length = 0;
    labelHighlights.push(linked);
  });

  it('records the note Margin now holds once the update lands', async () => {
    await updateHighlightNoteOnMargin('item-1', linked, SOURCE);
    expect(itemLabelsStore.setHighlightsMarginSynced).toHaveBeenCalledWith('item-1', [
      { highlightId: 'h1', rkey: 'rk', note: 'edit', applyNote: false },
    ]);
  });

  it('unpublishes, and queues nothing, when the note was deleted on Margin', async () => {
    api.updateMarginNote.mockRejectedValueOnce(new ApiError('Note not found', 404, 'note_gone'));
    expect(await updateHighlightNoteOnMargin('item-1', linked, SOURCE)).toBe(true);
    expect(itemLabelsStore.setHighlightMargin).toHaveBeenCalledWith('item-1', 'h1', null);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("doesn't unpublish a highlight republished as another note meanwhile", async () => {
    labelHighlights[0] = { ...linked, marginRkey: 'rk2' };
    api.updateMarginNote.mockRejectedValueOnce(new ApiError('Note not found', 404, 'note_gone'));
    await updateHighlightNoteOnMargin('item-1', linked, SOURCE);
    expect(itemLabelsStore.setHighlightMargin).not.toHaveBeenCalled();
  });

  it('queues a retry for any other failure, a bare 404 included', async () => {
    api.updateMarginNote.mockRejectedValueOnce(new ApiError('Not Found', 404));
    await updateHighlightNoteOnMargin('item-1', linked, SOURCE);
    expect(itemLabelsStore.setHighlightMargin).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledWith(
      'update',
      'integration',
      marginDedupKey('item-1', 'h1'),
      expect.objectContaining({ rkey: 'rk', note: 'edit' }),
      null
    );
  });
});

describe('setHighlightsMarginVisibility', () => {
  let store: Highlight[];
  let n = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    authState.isGuest = false;
    syncState.isOnline = true;
    n++;
    store = ['a', 'b', 'c', 'd'].map(
      (id) => ({ ...HIGHLIGHT, id: `${id}-${n}` }) as unknown as Highlight
    );
    itemLabelsStore.getHighlights.mockImplementation(() => store);
    // The write lands on the highlight, as the label store would.
    (itemLabelsStore.setHighlightMargin as ReturnType<typeof vi.fn>).mockImplementation(
      async (_key: string, id: string, margin: { uri: string; rkey: string } | null) => {
        store = store.map((h) =>
          h.id === id
            ? ({ ...h, marginUri: margin?.uri, marginRkey: margin?.rkey } as Highlight)
            : h
        );
      }
    );
  });

  const ids = () => store.map((h) => h.id);

  it('publishes each once, even when asked twice at once', async () => {
    const [first, second] = await Promise.all([
      setHighlightsMarginVisibility('item-1', ids(), true, SOURCE),
      setHighlightsMarginVisibility('item-1', ids(), true, SOURCE),
    ]);
    expect(api.createMarginNote).toHaveBeenCalledTimes(4);
    expect([...first, ...second].sort()).toEqual(ids().sort());
  });

  it('stops a publish still under way when asked to make them private', async () => {
    let release!: () => void;
    api.createMarginNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ uri: 'at://u', rkey: 'rk' });
        })
    );
    const publishing = setHighlightsMarginVisibility('item-1', ids(), true, SOURCE);
    await vi.waitFor(() => expect(api.createMarginNote).toHaveBeenCalledTimes(1));
    const privately = setHighlightsMarginVisibility('item-1', ids(), false, SOURCE);
    release();

    expect(await publishing).toEqual([ids()[0]]);
    expect(await privately).toEqual([ids()[0]]);
    expect(api.createMarginNote).toHaveBeenCalledTimes(1);
    expect(store.every((h) => !h.marginUri)).toBe(true);
  });

  it('keeps a queued run for one highlight when another is flipped after it', async () => {
    let release!: () => void;
    api.createMarginNote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ uri: 'at://u', rkey: 'rk' });
        })
    );
    const [a, b, c] = ids();
    const first = setHighlightsMarginVisibility('item-1', [a], true, SOURCE);
    await vi.waitFor(() => expect(api.createMarginNote).toHaveBeenCalledTimes(1));
    const second = setHighlightsMarginVisibility('item-1', [b], true, SOURCE);
    const third = setHighlightsMarginVisibility('item-1', [c], true, SOURCE);
    release();
    expect(await first).toEqual([a]);
    expect(await second).toEqual([b]);
    expect(await third).toEqual([c]);
  });

  it('stops at a permission still to grant', async () => {
    api.createMarginNote.mockRejectedValueOnce(new ScopeUpgradeError());
    expect(await setHighlightsMarginVisibility('item-1', ids(), true, SOURCE)).toEqual([]);
    expect(api.createMarginNote).toHaveBeenCalledTimes(1);
  });
});
