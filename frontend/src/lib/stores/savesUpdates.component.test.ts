// Named `.component.test.ts` so it runs in the project that compiles runes —
// the store is a `.svelte.ts` module and `$state` needs the Svelte plugin.
//
// A save edited in place — the browser extension re-saving a URL with a
// better live-DOM extraction — keeps its rkey and saved_at, so the newest-first
// incremental refresh (which stops at the first cached rkey) never re-sends it.
// load() asks GET /api/saved/updates for rows changed since its high-water mark
// and re-hydrates the ones whose local updatedAt is out of date.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { SavedItem } from '$lib/types';

const savedRows = new Map<string, SavedItem>();
const metadataRows = new Map<string, unknown>();

vi.mock('$lib/services/db', () => ({
  getMetadata: async (key: string) => metadataRows.get(key) ?? null,
  setMetadata: async (key: string, value: unknown) => void metadataRows.set(key, value),
  db: {
    transaction: async (_mode: string, _table: unknown, fn: () => Promise<unknown>) => fn(),
    saved: {
      orderBy: () => ({ reverse: () => ({ toArray: async () => [...savedRows.values()] }) }),
      get: async (rkey: string) => savedRows.get(rkey),
      put: async (item: SavedItem) => void savedRows.set(item.rkey, item),
      update: async (rkey: string, changes: Partial<SavedItem>) => {
        const row = savedRows.get(rkey);
        if (row) savedRows.set(rkey, { ...row, ...changes });
        return row ? 1 : 0;
      },
      delete: async (rkey: string) => void savedRows.delete(rkey),
      bulkDelete: async (rkeys: string[]) => rkeys.forEach((r) => savedRows.delete(r)),
      clear: async () => savedRows.clear(),
      where: () => ({
        equals: () => ({ first: async () => undefined, delete: async () => {} }),
      }),
    },
    articles: {
      where: () => ({ equals: () => ({ first: async () => undefined }) }),
    },
  },
}));

vi.mock('$lib/services/safeDb.svelte', () => ({
  safePut: async (table: { put: (v: unknown) => Promise<void> }, v: unknown) => table.put(v),
  safeBulkPut: async (table: { put: (v: unknown) => Promise<void> }, vs: unknown[]) => {
    for (const v of vs) await table.put(v);
  },
  safeUpdate: async (
    table: { update: (k: string, v: unknown) => Promise<number> },
    k: string,
    v: unknown
  ) => table.update(k, v),
}));

const api = {
  getSaved: vi.fn(),
  getSavedBodies: vi.fn(async () => ({ bodies: {} })),
  getSavedUpdates: vi.fn(),
  getSavedRkeys: vi.fn(),
  saveFromUrl: vi.fn(),
  deleteSaved: vi.fn(async () => ({})),
  updateSaved: vi.fn(async () => ({ success: true })),
};
vi.mock('$lib/services/api', () => ({
  api,
  ApiError: class extends Error {},
  ExtractionBlockedError: class extends Error {},
  PdfExtractionError: class extends Error {},
  RateLimitError: class extends Error {
    retryAfter = 0;
  },
}));

const pendingSavedRkeys = vi.fn(async () => new Set<string>());
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: { enqueue: vi.fn(async () => {}), pendingSavedRkeys },
}));

const reportClientError = vi.fn();
vi.mock('$lib/services/telemetry', () => ({ reportClientError }));

vi.mock('$lib/services/extract', () => ({ extractArticle: vi.fn() }));
vi.mock('./savedSearch.svelte', () => ({
  savedSearchStore: { invalidate: vi.fn(), upsert: vi.fn(), remove: vi.fn() },
}));
vi.mock('./auth.svelte', () => ({
  auth: { isAuthenticated: true, user: { did: 'did:plc:me' } },
}));
vi.mock('./sync.svelte', () => ({ syncStore: { isOnline: true } }));

const { savesStore } = await import('./saves.svelte');
const { extractArticle } = await import('$lib/services/extract');

// The saves store is one instance for the whole file, and a failed text
// request pauses its downloads for a while (bodyBatcher's backoff). Each test
// runs an hour after the last, so no pause carries over.
let clock = Date.now();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime((clock += 3_600_000));
});
afterEach(() => {
  vi.useRealTimers();
});

function save(rkey: string, savedAt: string, extra: Partial<SavedItem> = {}): SavedItem {
  return {
    rkey,
    uri: `at://x/${rkey}`,
    url: `https://example.com/${rkey}`,
    title: rkey,
    author: null,
    description: null,
    content: 'old body',
    savedAt,
    ...extra,
  } as unknown as SavedItem;
}

// The list endpoint is metadata-only.
function meta(item: SavedItem): SavedItem {
  return { ...item, content: null };
}

const EDITED_AT = '2026-03-01T00:00:00.000Z';

describe('in-place edits to an already-cached save', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedRows.clear();
    metadataRows.clear();
    pendingSavedRkeys.mockResolvedValue(new Set<string>());
    // Cached before the edit; the refresh's first row is already cached.
    const cached = save('older', '2026-01-01T00:00:00Z');
    savedRows.set('older', cached);
    api.getSaved.mockResolvedValue({ full: false, cursor: null, articles: [meta(cached)] });
    api.getSavedUpdates.mockResolvedValue({
      articles: [
        meta(save('older', '2026-01-01T00:00:00Z', { title: 'Full Title', updatedAt: EDITED_AT })),
      ],
      next: 1234,
      more: false,
    });
    api.getSavedBodies.mockResolvedValue({ bodies: { older: 'new body' } });
  });

  it('re-hydrates the edited body and metadata and advances the mark', async () => {
    // The reader opened it before the edit, so an in-memory copy exists.
    api.getSavedUpdates.mockResolvedValueOnce({ articles: [], next: 1000, more: false });
    await savesStore.load();
    expect(await savesStore.getContent('older')).toBe('old body');

    await savesStore.load();

    expect(api.getSavedUpdates).toHaveBeenLastCalledWith(1000);
    expect(api.getSavedBodies).toHaveBeenCalledWith(['older']);
    expect(savedRows.get('older')?.content).toBe('new body');
    expect(savedRows.get('older')?.updatedAt).toBe(EDITED_AT);
    expect(savesStore.articles.find((a) => a.rkey === 'older')?.title).toBe('Full Title');
    expect(await savesStore.getContent('older')).toBe('new body');
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(1234);
    // A pull that caught up reports nothing.
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('skips an edit the cache already holds', async () => {
    savedRows.set('older', save('older', '2026-01-01T00:00:00Z', { updatedAt: EDITED_AT }));

    await savesStore.load();

    expect(api.getSavedBodies).not.toHaveBeenCalled();
    expect(savedRows.get('older')?.content).toBe('old body');
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(1234);
  });

  it('leaves the mark in place when the new body fails to load', async () => {
    metadataRows.set('savedUpdatesSinceV2', 99);
    api.getSavedBodies.mockRejectedValue(new Error('offline'));

    await savesStore.load();

    expect(api.getSavedUpdates).toHaveBeenCalledWith(99);
    expect(savedRows.get('older')?.content).toBe('old body');
    expect(savedRows.get('older')?.updatedAt).toBeUndefined();
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(99);
  });

  it('refetches a stale body from an external-backed snapshot', async () => {
    api.getSaved.mockResolvedValue({
      full: true,
      cursor: null,
      digest: 'd2',
      articles: [meta(save('older', '2026-01-01T00:00:00Z', { updatedAt: EDITED_AT }))],
    });

    await savesStore.load();
    await savesStore.textSettled();

    expect(api.getSavedBodies).toHaveBeenCalledWith(['older']);
    expect(savedRows.get('older')?.content).toBe('new body');
  });

  it('advances the mark page by page through a long backlog', async () => {
    savedRows.set('second', save('second', '2026-01-02T00:00:00Z'));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [meta(savedRows.get('second')!), meta(savedRows.get('older')!)],
    });
    api.getSavedUpdates
      .mockResolvedValueOnce({
        articles: [meta(save('older', '2026-01-01T00:00:00Z', { updatedAt: EDITED_AT }))],
        next: 500,
        more: true,
      })
      .mockResolvedValueOnce({
        articles: [meta(save('second', '2026-01-02T00:00:00Z', { updatedAt: EDITED_AT }))],
        next: 900,
        more: false,
      });
    api.getSavedBodies
      .mockResolvedValueOnce({ bodies: { older: 'new body' } })
      .mockRejectedValueOnce(new Error('offline'));

    await savesStore.load();

    // Page one landed and its mark stuck; page two's body failed, so the next
    // refresh resumes from page two rather than from the start.
    expect(savedRows.get('older')?.content).toBe('new body');
    expect(savedRows.get('second')?.content).toBe('old body');
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(500);
  });

  // A server without the (stamp, id) cursor could answer this way for a
  // millisecond shared by more than a page of rows.
  it('stops when a full page leaves the mark where it was', async () => {
    metadataRows.set('savedUpdatesSinceV2', 700);
    api.getSavedUpdates.mockResolvedValue({ articles: [], next: 700, more: true });

    await savesStore.load();

    // Asking again from the same mark would only get the same page back.
    expect(api.getSavedUpdates).toHaveBeenCalledTimes(1);
    expect(reportClientError).toHaveBeenCalledWith('delta_cursor_stuck', expect.any(Error));
  });

  it('does not resurrect a save removed while updates were in flight', async () => {
    api.getSavedBodies.mockImplementation(async () => {
      // The user unsaves it while its new body is downloading.
      await savesStore.remove('older');
      return { bodies: { older: 'new body' } };
    });

    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).not.toContain('older');
    expect(savedRows.has('older')).toBe(false);
  });
});

describe('saves the list refresh never sent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    savedRows.clear();
    metadataRows.clear();
    pendingSavedRkeys.mockResolvedValue(new Set<string>());
    // The newest save is cached, so the refresh stops at once.
    const newest = save('newest', '2026-05-01T00:00:00Z');
    savedRows.set('newest', newest);
    api.getSaved.mockResolvedValue({ full: false, cursor: null, articles: [meta(newest)] });
    // An import: saved years ago, written just now.
    api.getSavedUpdates.mockResolvedValue({
      articles: [
        meta(save('imported', '2022-11-07T00:00:00Z', { content: null, updatedAt: EDITED_AT })),
      ],
      next: 1234,
      more: false,
    });
    api.getSavedBodies.mockResolvedValue({ bodies: { imported: null } });
  });

  it('adds an older save written elsewhere, in saved order, with no body yet', async () => {
    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['newest', 'imported']);
    expect(savedRows.has('imported')).toBe(true);
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(1234);
  });

  it('leaves out a save whose unsave is still queued', async () => {
    pendingSavedRkeys.mockImplementation(async (op?: string) =>
      op === 'delete' ? new Set(['imported']) : new Set<string>()
    );

    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['newest']);
    expect(savedRows.has('imported')).toBe(false);
  });

  it('asks for no more text once a request fails, over a long import', async () => {
    let page = 0;
    api.getSavedUpdates.mockImplementation(async () => {
      page++;
      return {
        articles: [meta(save(`import${page}`, '2022-11-07T00:00:00Z', { updatedAt: EDITED_AT }))],
        next: page,
        more: true,
      };
    });
    api.getSavedBodies.mockRejectedValue(new Error('D1 overloaded'));

    await savesStore.load();
    await savesStore.textSettled();

    // Every page of the import lands, but only the first asked for its text.
    expect(api.getSavedUpdates).toHaveBeenCalledTimes(25);
    // Running out of pages with more still to come is reported.
    expect(reportClientError).toHaveBeenCalledWith('delta_page_cap', expect.any(Error));
    expect(savedRows.has('import25')).toBe(true);
    expect(api.getSavedBodies).toHaveBeenCalledTimes(1);
  });
});

describe('saves deleted on another device', () => {
  const kept = save('kept', '2026-05-02T00:00:00Z');
  const deleted = save('deleted', '2026-05-01T00:00:00Z');

  /** The server holds exactly `rkeys`. */
  function serve(rkeys: string[]) {
    const rkeysDigest = createHash('sha256')
      .update([...rkeys].sort().join(','))
      .digest('hex');
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [meta(kept)],
      rkeysDigest,
    });
    api.getSavedRkeys.mockResolvedValue({ rkeys });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    savedRows.clear();
    metadataRows.clear();
    pendingSavedRkeys.mockResolvedValue(new Set<string>());
    savedRows.set('kept', kept);
    savedRows.set('deleted', deleted);
    api.getSavedUpdates.mockResolvedValue({ articles: [], next: 1, more: false });
    api.getSavedBodies.mockResolvedValue({ bodies: {} });
  });

  it('drops them from the list and the cache', async () => {
    serve(['kept']);
    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept']);
    expect([...savedRows.keys()]).toEqual(['kept']);
  });

  it('drops one even when this device lacks another, so the counts match', async () => {
    serve(['kept', 'never-listed-here']);
    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept']);
  });

  it('asks for no rkeys while the lists agree, or when the server sends no digest', async () => {
    serve(['kept', 'deleted']);
    await savesStore.load();
    api.getSaved.mockResolvedValue({ full: false, cursor: null, articles: [meta(kept)] });
    await savesStore.load();

    expect(api.getSavedRkeys).not.toHaveBeenCalled();
    expect(savesStore.articles).toHaveLength(2);
  });

  it('keeps a save the server has not confirmed yet', async () => {
    savedRows.set('unsent', save('unsent', '2026-05-03T00:00:00Z', { uri: '' }));
    serve(['kept']);
    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['unsent', 'kept']);
    expect(savedRows.has('unsent')).toBe(true);
  });

  it('drops a save that synced without its uri noted, once it is deleted', async () => {
    savedRows.set('deleted', { ...deleted, uri: '' });
    serve(['kept', 'deleted']);
    await savesStore.load();
    expect(savedRows.get('deleted')?.uri).toBe('at://did:plc:me/app.skyreader.feed.saved/deleted');

    serve(['kept']);
    await savesStore.load();
    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept']);
  });

  it('keeps everything when the rkeys cannot be fetched', async () => {
    serve([]);
    api.getSavedRkeys.mockRejectedValue(new Error('offline'));
    await savesStore.load();

    expect(savesStore.articles).toHaveLength(2);
    expect(savedRows.size).toBe(2);
  });

  it('brings one back when it is restored', async () => {
    serve(['kept']);
    await savesStore.load();
    api.getSavedUpdates.mockResolvedValue({
      articles: [meta({ ...deleted, updatedAt: EDITED_AT })],
      next: 2,
      more: false,
    });
    serve(['kept', 'deleted']);
    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'deleted']);
    expect(savedRows.has('deleted')).toBe(true);
  });

  describe('and saves made there that this device never listed', () => {
    const missed = save('missed', '2026-05-01T12:00:00Z');

    it('adds one from the page it already has, with its text', async () => {
      serve(['kept', 'missed', 'deleted']);
      const first = await api.getSaved();
      api.getSaved.mockClear();
      api.getSaved.mockResolvedValue({ ...first, articles: [meta(kept), meta(missed)] });
      api.getSavedBodies.mockResolvedValue({ bodies: { missed: 'its text' } });
      await savesStore.load();
      await savesStore.textSettled();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'missed', 'deleted']);
      expect(savedRows.get('missed')?.content).toBe('its text');
      expect(api.getSaved).toHaveBeenCalledTimes(1);
    });

    /** The refresh gets `kept` alone; a walk from the top gets `pages` in turn. */
    async function serveWalk(rkeys: string[], pages: Array<SavedItem[] | Error>) {
      serve(rkeys);
      const first = await api.getSaved();
      api.getSaved.mockClear();
      let n = 0;
      api.getSaved.mockImplementation(async (opts: { limit: number }) => {
        if (opts.limit === 50) return { ...first, cursor: 'refresh' };
        const rows = pages[n++];
        if (rows instanceof Error) throw rows;
        return { full: false, cursor: n < pages.length ? `c${n}` : null, articles: rows.map(meta) };
      });
    }

    it('pages from the top for one not in it, and stops once it is found', async () => {
      await serveWalk(['kept', 'missed', 'deleted'], [[kept], [missed], [deleted]]);
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'missed', 'deleted']);
      expect(api.getSaved).toHaveBeenCalledTimes(3);
    });

    it('finds one saved since the refresh began without paging the whole list', async () => {
      const newer = save('newer', '2026-06-01T00:00:00Z');
      await serveWalk(['kept', 'deleted', 'newer'], [[newer, kept], [deleted], [], []]);
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['newer', 'kept', 'deleted']);
      expect(api.getSaved).toHaveBeenCalledTimes(2);
    });

    it('keeps what it found when a later page fails', async () => {
      await serveWalk(
        ['kept', 'missed', 'older', 'deleted'],
        [[kept, missed], new Error('timed out')]
      );
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'missed', 'deleted']);
    });

    it('leaves out one whose delete is sent while the rkeys are fetched', async () => {
      let queued = new Set(['missed']);
      pendingSavedRkeys.mockImplementation(async (op?: string) =>
        op === 'delete' ? queued : new Set<string>()
      );
      await serveWalk(['kept', 'missed', 'deleted'], [[kept, missed, deleted]]);
      api.getSavedRkeys.mockImplementation(async () => {
        queued = new Set();
        return { rkeys: ['kept', 'missed', 'deleted'] };
      });
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'deleted']);
    });

    it('takes the place of a copy of the same feed item the server refused', async () => {
      savedRows.set('copy', save('copy', '2026-05-03T00:00:00Z', { uri: '', itemGuid: 'g' }));
      await serveWalk(['kept', 'missed', 'deleted'], [[kept, { ...missed, itemGuid: 'g' }]]);
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'missed', 'deleted']);
      expect(savedRows.has('copy')).toBe(false);
    });

    it('lists a save once when a refresh sees it before its response arrives', async () => {
      let answer: (v: unknown) => void = () => {};
      api.saveFromUrl.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      vi.mocked(extractArticle).mockResolvedValue({
        content: '<p>Some readable article text.</p>',
        title: 'New',
      } as never);
      const saving = savesStore.saveFromUrl('https://example.com/new');
      await vi.waitFor(() => expect(api.saveFromUrl).toHaveBeenCalled());
      const rkey = api.saveFromUrl.mock.calls[0][1] as string;
      await serveWalk([rkey, 'kept', 'deleted'], [[save(rkey, '2026-06-01T00:00:00Z'), kept]]);
      await savesStore.load();
      answer({ rkey, uri: `at://x/${rkey}`, savedAt: '2026-06-01T00:00:00Z' });
      await saving;

      expect(savesStore.articles.map((a) => a.rkey)).toEqual([rkey, 'kept', 'deleted']);
    });

    it('leaves out one whose delete is still queued here', async () => {
      pendingSavedRkeys.mockImplementation(async (op?: string) =>
        op === 'delete' ? new Set(['missed']) : new Set<string>()
      );
      serve(['kept', 'missed', 'deleted']);
      const first = await api.getSaved();
      api.getSaved.mockResolvedValue({ ...first, articles: [meta(kept), meta(missed)] });
      await savesStore.load();

      expect(savesStore.articles.map((a) => a.rkey)).toEqual(['kept', 'deleted']);
    });
  });
});
