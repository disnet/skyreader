// Named `.component.test.ts` so it runs in the project that compiles runes —
// the store is a `.svelte.ts` module and `$state` needs the Svelte plugin.
//
// A large library's first login: the list shows page by page and before its
// text, and the text is a capped cache (newest or most recently opened first)
// rather than a mirror of every body.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  getSavedBodies: vi.fn(
    async (_rkeys: string[]): Promise<{ bodies: Record<string, string | null> }> => ({ bodies: {} })
  ),
  getSavedUpdates: vi.fn(),
  getSavedRkeys: vi.fn(async () => ({ rkeys: [] as string[] })),
  deleteSaved: vi.fn(async () => ({})),
  updateSaved: vi.fn(async () => ({ success: true })),
};
vi.mock('$lib/services/api', () => ({
  api,
  RateLimitError: class extends Error {
    retryAfter = 0;
  },
}));

const pendingSavedRkeys = vi.fn(async () => new Set<string>());
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: { enqueue: vi.fn(async () => {}), pendingSavedRkeys },
}));

vi.mock('$lib/services/extract', () => ({ extractArticle: vi.fn() }));
vi.mock('./savedSearch.svelte', () => ({
  savedSearchStore: { invalidate: vi.fn(), upsert: vi.fn(), remove: vi.fn() },
}));
const auth = { isAuthenticated: true, user: { did: 'did:plc:reader' } };
vi.mock('./auth.svelte', () => ({ auth }));
const sync = { isOnline: true };
vi.mock('./sync.svelte', () => ({ syncStore: sync }));

const { savesStore } = await import('./saves.svelte');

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

// The cache budget in saves.svelte.ts (BODY_CACHE_BUDGET), in string length.
const BUDGET = 50_000_000;

function save(rkey: string, savedAt: string, extra: Partial<SavedItem> = {}): SavedItem {
  return {
    rkey,
    uri: `at://x/${rkey}`,
    url: `https://example.com/${rkey}`,
    title: rkey,
    author: null,
    description: null,
    content: null,
    savedAt,
    ...extra,
  } as unknown as SavedItem;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const noUpdates = { articles: [], next: 1, more: false };

beforeEach(() => {
  vi.clearAllMocks();
  savedRows.clear();
  metadataRows.clear();
  pendingSavedRkeys.mockResolvedValue(new Set<string>());
  api.getSavedUpdates.mockResolvedValue(noUpdates);
  api.getSavedBodies.mockResolvedValue({ bodies: {} });
});

describe('first load of a large library', () => {
  it('shows each page of the list as it lands', async () => {
    const second = deferred<unknown>();
    api.getSaved
      .mockResolvedValueOnce({
        full: false,
        cursor: 'c1',
        articles: [save('a', '2026-03-01T00:00:00Z')],
      })
      .mockReturnValueOnce(second.promise);

    const loading = savesStore.load();
    await vi.waitFor(() => expect(api.getSaved).toHaveBeenCalledTimes(2));
    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['a']);
    expect(api.getSaved).toHaveBeenNthCalledWith(2, { limit: 200, cursor: 'c1' });

    second.resolve({ full: false, cursor: null, articles: [save('b', '2026-02-01T00:00:00Z')] });
    await loading;
    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['a', 'b']);
  });

  // A distinct rkey: the store remembers "no body" answers across loads.
  it('lists and stores the saves before their text arrives', async () => {
    const bodies = deferred<{ bodies: Record<string, string> }>();
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('fresh', '2026-03-01T00:00:00Z')],
    });
    api.getSavedBodies.mockReturnValue(bodies.promise);

    const loading = savesStore.load();
    await vi.waitFor(() => expect(api.getSavedBodies).toHaveBeenCalled());
    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['fresh']);
    expect(savesStore.loading).toBe(false);
    expect(savedRows.get('fresh')?.content).toBeNull();

    await loading;
    // The refresh indicator keeps showing while the text downloads.
    expect(savesStore.fillingText).toBe(true);
    bodies.resolve({ bodies: { fresh: 'one two three' } });
    await savesStore.textSettled();
    expect(savesStore.fillingText).toBe(false);
    expect(savedRows.get('fresh')?.content).toBe('one two three');
    expect(savesStore.articles[0].wordCount).toBe(3);
  });
});

describe('capped text cache', () => {
  it('fetches no more text once the cache is at its budget', async () => {
    savedRows.set('big', save('big', '2026-01-01T00:00:00Z', { content: 'x'.repeat(BUDGET) }));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('new', '2026-03-01T00:00:00Z'), save('big', '2026-01-01T00:00:00Z')],
    });

    await savesStore.load();

    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['new', 'big']);
    expect(api.getSavedBodies).not.toHaveBeenCalled();
  });

  it('drops the text of the least recent saves past the budget, keeping their rows', async () => {
    const half = 'x'.repeat(BUDGET * 0.6);
    savedRows.set('old', save('old', '2026-01-01T00:00:00Z', { content: half }));
    savedRows.set('new', save('new', '2026-02-01T00:00:00Z', { content: half }));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('new', '2026-02-01T00:00:00Z')],
    });

    await savesStore.load();

    expect(savedRows.get('new')?.content).toBe(half);
    expect(savedRows.get('old')?.content).toBeNull();
    expect(savesStore.articles.map((a) => a.rkey)).toEqual(['new', 'old']);
  });

  it('keeps a recently opened save over a newer unopened one', async () => {
    const half = 'x'.repeat(BUDGET * 0.6);
    savedRows.set(
      'old',
      save('old', '2026-01-01T00:00:00Z', { content: half, openedAt: Date.parse('2026-04-01') })
    );
    savedRows.set('new', save('new', '2026-02-01T00:00:00Z', { content: half }));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('new', '2026-02-01T00:00:00Z')],
    });

    await savesStore.load();

    expect(savedRows.get('old')?.content).toBe(half);
    expect(savedRows.get('new')?.content).toBeNull();
  });

  it('never drops the text of a save the server has yet to receive', async () => {
    const half = 'x'.repeat(BUDGET * 0.6);
    savedRows.set('unsent', save('unsent', '2026-01-01T00:00:00Z', { content: half }));
    savedRows.set('new', save('new', '2026-02-01T00:00:00Z', { content: half }));
    pendingSavedRkeys.mockImplementation(async (op?: string) =>
      op ? new Set<string>() : new Set(['unsent'])
    );
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('new', '2026-02-01T00:00:00Z')],
    });

    await savesStore.load();

    expect(savedRows.get('unsent')?.content).toBe(half);
  });

  it('takes an edit of a save whose text it dropped as metadata alone', async () => {
    savedRows.set('older', save('older', '2026-01-01T00:00:00Z', { bodyEvicted: true }));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('older', '2026-01-01T00:00:00Z')],
    });
    api.getSavedUpdates.mockResolvedValue({
      articles: [
        save('older', '2026-01-01T00:00:00Z', {
          title: 'Edited',
          updatedAt: '2026-03-01T00:00:00.000Z',
        }),
      ],
      next: 99,
      more: false,
    });

    await savesStore.load();

    expect(api.getSavedBodies).not.toHaveBeenCalled();
    expect(savedRows.get('older')?.title).toBe('Edited');
    expect(metadataRows.get('savedUpdatesSinceV2')).toBe(99);
  });

  it('remembers when a save was opened', async () => {
    savedRows.set('a', save('a', '2026-01-01T00:00:00Z', { content: 'text' }));
    await savesStore.getContent('a', { opening: true });
    await vi.waitFor(() => expect(savedRows.get('a')?.openedAt).toBeTypeOf('number'));
  });

  it('finishes the text of a first sync that was cut short', async () => {
    // Stored by an earlier load, text still to come.
    savedRows.set('cut', save('cut', '2026-01-01T00:00:00Z'));
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('cut', '2026-01-01T00:00:00Z')],
    });
    api.getSavedBodies.mockResolvedValue({ bodies: { cut: 'the text' } });

    await savesStore.load();
    await savesStore.textSettled();

    expect(savedRows.get('cut')?.content).toBe('the text');
  });

  it('does not fetch back text it dropped, on any later load', async () => {
    const half = 'x'.repeat(BUDGET * 0.6);
    savedRows.set('dropme', save('dropme', '2026-01-01T00:00:00Z', { content: half }));
    savedRows.set('keepme', save('keepme', '2026-02-01T00:00:00Z', { content: half }));
    api.getSaved.mockResolvedValue({
      full: true,
      unchanged: true,
      digest: 'd',
      articles: [],
      cursor: null,
    });
    metadataRows.set('savedSnapshotDigest', 'd');

    await savesStore.load();
    await savesStore.textSettled();
    await savesStore.load();
    await savesStore.textSettled();

    expect(savedRows.get('dropme')?.content).toBeNull();
    expect(api.getSavedBodies).not.toHaveBeenCalled();
  });

  it("keeps a book's cover when its text is dropped", async () => {
    const book = `<section data-epub-cover=""><p><img data-epub-src="OEBPS/cover.jpg"></p></section>${'x'.repeat(BUDGET * 0.6)}`;
    savedRows.set(
      'book',
      save('book', '2026-01-01T00:00:00Z', { content: book, contentType: 'epub' })
    );
    savedRows.set(
      'newer',
      save('newer', '2026-02-01T00:00:00Z', { content: 'x'.repeat(BUDGET * 0.6) })
    );
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('newer', '2026-02-01T00:00:00Z')],
    });

    await savesStore.load();

    expect(savedRows.get('book')?.content).toBeNull();
    expect(savedRows.get('book')?.coverPath).toBe('OEBPS/cover.jpg');
  });
});

describe('overlapping loads', () => {
  it('runs one at a time, with one more after for callers arriving mid-load', async () => {
    const page = deferred<unknown>();
    api.getSaved.mockReturnValueOnce(page.promise).mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('x1', '2026-03-01T00:00:00Z')],
    });

    const a = savesStore.load();
    const b = savesStore.load();
    const c = savesStore.load();
    expect(b).toBe(c);
    await vi.waitFor(() => expect(api.getSaved).toHaveBeenCalledTimes(1));

    page.resolve({ full: false, cursor: null, articles: [save('x1', '2026-03-01T00:00:00Z')] });
    await Promise.all([a, b, c]);
    expect(api.getSaved).toHaveBeenCalledTimes(2);
  });
});

describe('a failed text request', () => {
  // Three batches' worth of saves with no text yet, newest first.
  const rows = (prefix: string) =>
    Array.from({ length: 450 }, (_, i) =>
      save(
        `${prefix}${String(i).padStart(3, '0')}`,
        new Date(Date.UTC(2026, 2, 1) - i * 60_000).toISOString()
      )
    );
  const asked = () => api.getSavedBodies.mock.calls.map((c) => (c as unknown as [string[]])[0]);

  it('stops the download and backs off, rather than sending the rest back to back', async () => {
    const all = rows('stop');
    api.getSaved.mockResolvedValue({ full: false, cursor: null, articles: all });
    api.getSavedBodies.mockRejectedValue(new Error('D1 overloaded'));

    await savesStore.load();
    await savesStore.textSettled();
    expect(api.getSavedBodies).toHaveBeenCalledTimes(1);

    // A load during the backoff sends nothing.
    api.getSavedBodies.mockResolvedValue({ bodies: {} });
    await savesStore.load();
    await savesStore.textSettled();
    expect(api.getSavedBodies).toHaveBeenCalledTimes(1);

    // After it, the next load picks up every save, the failed batch last.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await savesStore.load();
    await savesStore.textSettled();
    expect(api.getSavedBodies).toHaveBeenCalledTimes(4);
    const [first, ...rest] = asked();
    expect(rest.flat().sort()).toEqual(all.map((r) => r.rkey).sort());
    expect(rest.flat().slice(-200)).toEqual(first);
  });

  it("doesn't let one batch that keeps failing hold back the rest", async () => {
    const all = rows('poison');
    const poisoned = new Set(all.slice(0, 200).map((r) => r.rkey));
    api.getSaved.mockResolvedValue({ full: false, cursor: null, articles: all });
    api.getSavedBodies.mockImplementation(async (rkeys: string[]) => {
      if (rkeys.some((r) => poisoned.has(r))) throw new Error('timed out');
      return { bodies: Object.fromEntries(rkeys.map((r) => [r, `text of ${r}`])) };
    });

    await savesStore.load();
    await savesStore.textSettled();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await savesStore.load();
    await savesStore.textSettled();

    // The batch after the failed one lands; before, every load stopped at it.
    const filled = all.filter((r) => savedRows.get(r.rkey)?.content != null);
    expect(filled.map((r) => r.rkey)).toEqual(all.slice(200, 400).map((r) => r.rkey));
  });
});

describe('background text indicator', () => {
  it('clears when a text request fails', async () => {
    api.getSaved.mockResolvedValue({
      full: false,
      cursor: null,
      articles: [save('failing', '2026-03-01T00:00:00Z')],
    });
    api.getSavedBodies.mockRejectedValue(new Error('500'));

    await savesStore.load();
    await savesStore.textSettled();

    expect(savesStore.fillingText).toBe(false);
  });

  it('clears when a text request never answers', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(clock);
    try {
      api.getSaved.mockResolvedValue({
        full: false,
        cursor: null,
        articles: [save('stalled', '2026-03-01T00:00:00Z')],
      });
      api.getSavedBodies.mockReturnValue(new Promise(() => {}));

      await savesStore.load();
      await vi.waitFor(() => expect(savesStore.fillingText).toBe(true));
      await vi.advanceTimersByTimeAsync(60_000);
      await savesStore.textSettled();

      expect(savesStore.fillingText).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('saves coming back from the private space after a load that found none', () => {
  let server: SavedItem[] = [];
  const listed = () => savesStore.articles.map((a) => a.rkey).sort();
  const land = (...rkeys: string[]) =>
    server.push(...rkeys.map((r) => save(r, '2026-01-01T00:00:00Z', { updatedAt: r })));

  beforeEach(async () => {
    vi.useFakeTimers({ now: clock });
    server = [];
    auth.user = { did: 'did:plc:reader' };
    sync.isOnline = true;
    api.getSaved.mockImplementation(async ({ cursor }: { cursor?: string | null }) => {
      const from = Number(cursor ?? 0);
      const next = from + 500;
      return {
        full: false,
        articles: server.slice(from, next),
        cursor: next < server.length ? String(next) : null,
      };
    });
    api.getSavedRkeys.mockImplementation(async () => ({ rkeys: server.map((s) => s.rkey) }));
    await savesStore.load();
    expect(savesStore.articles).toEqual([]);
    api.getSavedRkeys.mockClear();
  });

  it('shows them without another load', async () => {
    land('back1', 'back2');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listed()).toEqual(['back1', 'back2']);
    expect(savedRows.has('back1')).toBe(true);
    expect(savesStore.loading).toBe(false);
  });

  it('keeps looking while more arrive, then stops', async () => {
    land(...Array.from({ length: 700 }, (_, i) => `a${i}`));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(savesStore.articles).toHaveLength(700);
    land(...Array.from({ length: 700 }, (_, i) => `b${i}`));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(savesStore.articles).toHaveLength(1400);
    api.getSavedRkeys.mockClear();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(api.getSavedRkeys).toHaveBeenCalledTimes(4);
  });

  it('shows ones another tab stored first, keeping their text', async () => {
    land('tab1');
    savedRows.set('tab1', { ...server[0], content: '<p>kept</p>' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listed()).toEqual(['tab1']);
    expect(savedRows.get('tab1')?.content).toBe('<p>kept</p>');
  });

  it('looks again after a failed look, and after being offline', async () => {
    land('late1');
    sync.isOnline = false;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(api.getSavedRkeys).not.toHaveBeenCalled();
    sync.isOnline = true;
    api.getSavedRkeys.mockRejectedValueOnce(new Error('dropped'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listed()).toEqual(['late1']);
  });

  it('writes nothing back once the reader has signed out', async () => {
    land('gone1');
    const page = deferred<unknown>();
    api.getSaved.mockReturnValueOnce(page.promise);
    await vi.advanceTimersByTimeAsync(10_000);
    auth.user = { did: 'did:plc:other' };
    page.resolve({ full: false, cursor: null, articles: server });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(savedRows.size).toBe(0);
    expect(listed()).toEqual([]);
    expect(api.getSavedRkeys).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when a later load finds saves', async () => {
    land('here1');
    await vi.advanceTimersByTimeAsync(3_600_000);
    await savesStore.load();
    api.getSavedRkeys.mockClear();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(api.getSavedRkeys).not.toHaveBeenCalled();
  });
});
