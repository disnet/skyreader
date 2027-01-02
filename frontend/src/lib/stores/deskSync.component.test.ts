// The Desk and its `desk` labels, as one device with a server the others write to too.
// Named `.component.test.ts` so the runes in the stores compile.
import { flushSync } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedItem } from '$lib/types';

type Row = { place: number | null; at: number; seq: number };
const m = vi.hoisted(() => ({
  online: true,
  saves: [] as unknown[],
  removed: [] as ((saves: unknown[]) => void)[],
  meta: new Map<string, unknown>(),
  rows: new Map<string, { place: number | null; at: number; seq: number }>(),
  queued: new Map<string, { op: string; at: number }>(),
  savePinned: vi.fn(async () => {}),
  load: vi.fn(async () => {}),
  seq: 0,
}));

/** As the server does it: the later change wins. */
function write(key: string, place: number | null, at: number) {
  const row = m.rows.get(key);
  if (row && at < row.at) return;
  if (!row && place === null) return;
  m.rows.set(key, { place, at, seq: ++m.seq });
}
const dto = ([itemKey, row]: [string, Row]) => ({
  itemKey,
  itemType: 'saved',
  label: 'desk',
  props: row.place === null ? {} : { place: row.place },
  createdAt: 1,
  updatedAt: 1,
  clientUpdatedAt: row.at,
  deletedAt: row.place === null ? 1 : null,
});
const api = {
  getAllLabels: vi.fn(async ({ since }: { since?: number }) => ({
    labels: [...m.rows]
      .filter(([, r]) => (since === undefined ? r.place !== null : r.seq > since))
      .map(dto),
    nextSince: m.seq,
  })),
  getReadPositions: async () => ({ positions: [], hasMore: false }),
  addLabel: vi.fn(async (l: { itemKey: string; props: { place: number }; updatedAt: number }) =>
    write(l.itemKey, l.props.place, l.updatedAt)
  ),
  bulkAddLabels: vi.fn(
    async (ls: { itemKey: string; props: { place: number }; updatedAt: number }[]) => {
      for (const l of ls) write(l.itemKey, l.props.place, l.updatedAt);
    }
  ),
  deleteLabel: vi.fn(async (key: string, _: string, at: number) => write(key, null, at)),
};
vi.mock('$lib/services/api', () => ({ api }));
vi.mock('$lib/services/deskSave', () => ({ savePinned: m.savePinned }));
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: {
    pendingHighlightChanges: async () => [],
    pendingDesk: async () =>
      new Map([...m.queued].map(([key, { at }]) => [key.split('\0')[0], at])),
    queueDesk: async (key: string, place: number | null, at: number) =>
      void m.queued.set(`${key}\0desk`, { op: place === null ? 'delete' : 'create', at }),
    clearDesk: async (key: string, at: number) => {
      if (m.queued.get(`${key}\0desk`)?.at === at) m.queued.delete(`${key}\0desk`);
    },
  },
}));
const table = () => ({
  toArray: async () => [],
  where: () => ({ equals: () => ({ delete: async () => {} }) }),
});
vi.mock('$lib/services/db', () => ({
  db: { itemLabels: table() },
  getMetadata: async (key: string) => m.meta.get(key),
  setMetadata: async (key: string, value: unknown) => void m.meta.set(key, value),
}));
vi.mock('$lib/services/safeDb.svelte', () => ({
  safePut: async () => {},
  safeBulkPut: async () => {},
}));
vi.mock('$lib/services/publicSave', () => ({ tellIfPublic: async () => {} }));
vi.mock('./auth.svelte', () => ({ auth: { user: { did: 'did:plc:me' } } }));
vi.mock('./toast.svelte', () => ({ toastStore: { add: () => 1, update: vi.fn() } }));
vi.mock('./sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return m.online;
    },
    markSynced: () => {},
  },
}));
vi.mock('./saves.svelte', () => ({
  savesStore: {
    get articles() {
      return m.saves;
    },
    find: (key: string) =>
      (m.saves as SavedItem[]).find((s) => s.itemGuid === key || s.url === key),
    loading: false,
    load: m.load,
    onRemoved: (fn: (saves: unknown[]) => void) => m.removed.push(fn),
  },
}));

const save = (name: string, more: Partial<SavedItem> = {}) =>
  ({
    rkey: `3k${name}`,
    uri: `at://me/${name}`,
    url: `https://example.com/${name}`,
    title: name,
    domain: 'example.com',
    ...more,
  }) as SavedItem;
const [a, b, c] = ['a', 'b', 'c'].map((name) => save(name));
const DESK = 'skyreader-desk:did:plc:me';

/** Open the app: what it had on its Desk, and whether it has synced before. */
async function open(pinned: SavedItem[] = [], { synced = false } = {}) {
  vi.resetModules();
  m.removed = [];
  if (synced) m.meta.set('deskSynced', true);
  const entries = pinned.map(({ uri, url, rkey, title }) => ({
    key: uri,
    title,
    source: 'example.com',
    progressKeys: [uri, url, rkey],
  }));
  localStorage.setItem(DESK, JSON.stringify({ entries, recent: [] }));
  const { deskStore, deskEntryForSave } = await import('./desk.svelte');
  const { itemLabelsStore } = await import('./itemLabels.svelte');
  flushSync();
  await itemLabelsStore.loadCached();
  flushSync();
  const pull = async () => {
    await itemLabelsStore.pullDelta();
    await settle();
  };
  const titles = () => deskStore.entries.map((e) => e.title);
  return { deskStore, itemLabelsStore, pin: deskEntryForSave, pull, titles };
}
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done));
  flushSync();
}
const server = () =>
  Object.fromEntries([...m.rows].filter(([, r]) => r.place !== null).map(([k, r]) => [k, r.place]));

beforeEach(() => {
  vi.clearAllMocks();
  m.online = true;
  m.saves = [a, b, c];
  m.meta.clear();
  m.rows.clear();
  m.queued.clear();
  history.replaceState(null, '', '/');
});

describe('the Desk, synced', () => {
  it('unpins several at once, leaving the loose one', async () => {
    const { deskStore, pin, titles } = await open();
    for (const save of [a, b, c]) deskStore.add(pin(save));
    deskStore.loosen(pin(b), true);
    deskStore.clear(deskStore.entries.map((e) => e.key));
    expect(titles()).toEqual([b.title]);
    expect(deskStore.isLoose(pin(b))).toBe(true);
  });

  it('sends a pin, a move and a removal, each as one change', async () => {
    const { deskStore, pin, pull } = await open();
    await pull();
    deskStore.add(pin(a));
    deskStore.add(pin(b));
    await settle();
    expect(server()).toEqual({ [a.uri]: 0, [b.uri]: -1 });

    deskStore.place(pin(b), 1);
    await settle();
    expect(server()).toEqual({ [a.uri]: 0, [b.uri]: 1 });
    expect(api.addLabel).toHaveBeenCalledTimes(3);

    deskStore.remove(deskStore.entries[0].key);
    await settle();
    expect(server()).toEqual({ [b.uri]: 1 });
  });

  it('keeps the loose piece to itself, and sends it once it is pinned', async () => {
    const { deskStore, pin, pull } = await open();
    await pull();
    deskStore.lay(pin(a));
    await settle();
    expect(server()).toEqual({});
    deskStore.keep(pin(a));
    await settle();
    expect(server()).toEqual({ [a.uri]: 0 });
    deskStore.loosen(pin(a), true);
    await settle();
    expect(server()).toEqual({});
    expect(deskStore.isUnpinned(pin(a))).toBe(true);
  });

  it('takes in what another device pinned, moved and took off', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    await settle();
    write(b.uri, -1, Date.now());
    await pull();
    expect(titles()).toEqual(['b', 'a']);
    write(b.uri, 4, Date.now() + 1);
    await pull();
    expect(titles()).toEqual(['a', 'b']);
    write(a.uri, null, Date.now() + 1);
    await pull();
    expect(titles()).toEqual(['b']);
    // It only listened.
    expect(api.addLabel).toHaveBeenCalledTimes(1);
  });

  it('leaves the open piece loose when it is taken off elsewhere', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    await settle();
    history.replaceState(null, '', `/?read=${encodeURIComponent(a.uri)}`);
    write(a.uri, null, Date.now() + 1);
    await pull();
    expect(titles()).toEqual(['a']);
    expect(deskStore.isLoose(pin(a))).toBe(true);
  });

  it('puts a device that had its own Desk together with the others, theirs first', async () => {
    write(c.uri, 7, 5_000);
    const { pull, titles, itemLabelsStore } = await open([a, b]);
    expect(titles()).toEqual(['a', 'b']);
    await pull();
    expect(itemLabelsStore.deskReady).toBe(true);
    expect(titles()).toEqual(['c', 'a', 'b']);
    expect(server()).toEqual({ [c.uri]: 7, [a.uri]: 8, [b.uri]: 9 });
  });

  it('does not bring back what was taken off elsewhere before it joined', async () => {
    m.rows.set(a.uri, { place: null, at: 5_000, seq: ++m.seq });
    const { pull, titles } = await open([a, b]);
    await pull();
    expect(titles()).toEqual(['b']);
  });

  it('joins at a later pull when it is offline, or the server fails', async () => {
    const { pull, titles } = await open([a]);
    m.online = false;
    await pull();
    m.online = true;
    api.bulkAddLabels.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await pull();
    expect(server()).toEqual({});
    await pull();
    expect(server()).toEqual({ [a.uri]: 0 });
    expect(titles()).toEqual(['a']);
  });

  it('queues what it does offline, and does not let an older change undo it', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    await settle();
    m.online = false;
    deskStore.place(pin(a), 0);
    deskStore.remove(pin(a).key);
    deskStore.add(pin(b));
    await settle();
    expect([...m.queued].map(([key, { op }]) => [key, op])).toEqual([
      [`${a.uri}\0desk`, 'delete'],
      [`${b.uri}\0desk`, 'create'],
    ]);
    // Moved elsewhere before it was taken off here.
    m.rows.set(a.uri, { place: 9, at: 1, seq: ++m.seq });
    m.online = true;
    await pull();
    expect(titles()).toEqual(['b']);
  });

  it('files it under the save’s guid, and never its address', async () => {
    const guid = save('g', { itemGuid: 'guid-1' });
    m.saves = [guid, save('same', { url: guid.url })];
    const { deskStore, pin, pull } = await open();
    await pull();
    deskStore.add(pin(guid));
    await settle();
    expect(server()).toEqual({ 'guid-1': 0 });
  });

  it('takes a deleted save off everywhere', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    await settle();
    m.saves = [b, c];
    for (const fn of m.removed) fn([a]);
    await settle();
    expect(server()).toEqual({});
    expect(titles()).toEqual([]);
  });

  it('does not put back one that is done with since it was pinned', async () => {
    const { pull, titles, itemLabelsStore } = await open([], { synced: true });
    await itemLabelsStore.archiveItem(a.uri, 'saved');
    write(a.uri, 0, 5_000);
    write(b.uri, 1, 5_000);
    await pull();
    expect(titles()).toEqual(['b']);
  });

  it('takes a piece taken off again with Undo back to the server', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    deskStore.add(pin(b));
    await settle();
    const putBack = deskStore.rememberSaves([a]);
    for (const fn of m.removed) fn([a]);
    await settle();
    expect(server()).toEqual({ [b.uri]: -1 });
    putBack(new Set([a.rkey]));
    await settle();
    expect(titles()).toEqual(['b', 'a']);
    expect(server()).toEqual({ [b.uri]: -1, [a.uri]: 0 });
  });
});

describe('the Desk, when things happen at once', () => {
  it('sends the last of two changes made in the same moment', async () => {
    const { deskStore, pin, pull } = await open();
    await pull();
    vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    // As Undo after Done does with a piece that lay loose.
    deskStore.place(pin(a), 0);
    deskStore.loosen(pin(a));
    await settle();
    vi.restoreAllMocks();
    expect(server()).toEqual({});
  });

  it('a removal takes the place of a pin still waiting to be sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deskStore, pin, pull } = await open();
    await pull();
    api.addLabel.mockRejectedValueOnce(new Error('down'));
    deskStore.add(pin(a));
    await settle();
    expect(m.queued.size).toBe(1);
    deskStore.remove(pin(a).key);
    await settle();
    expect(m.queued.size).toBe(0);
  });

  it('wins over what it changes though its clock is behind', async () => {
    const { deskStore, pin, pull } = await open();
    const later = Date.now() + 300_000;
    write(a.uri, 0, later);
    await pull();
    deskStore.remove(pin(a).key);
    await settle();
    expect(server()).toEqual({});
  });

  it('keeps a change made while an older answer was on its way', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    write(a.uri, 0, 5_000);
    let answer = (_: unknown) => {};
    const stale = { labels: [dto([a.uri, m.rows.get(a.uri)!])], nextSince: 0 };
    await pull();
    api.getAllLabels.mockImplementationOnce(() => new Promise((done) => (answer = done as never)));
    const pulled = pull();
    await settle();
    deskStore.remove(pin(a).key);
    await settle();
    answer(stale);
    await pulled;
    expect(titles()).toEqual([]);
  });

  it('keeps one off that was taken off while this device joined', async () => {
    const { deskStore, pin, pull, titles } = await open([a, b]);
    for (const during of ['getAllLabels', 'bulkAddLabels'] as const) {
      const real = api[during].getMockImplementation()! as unknown as (
        ...args: never[]
      ) => Promise<never>;
      const key = pin(during === 'getAllLabels' ? a : b).key;
      let calls = 0;
      // The pull's own request comes first.
      api[during].mockImplementation((async (...args: never[]) => {
        const done = await real(...args);
        if (++calls === (during === 'getAllLabels' ? 2 : 1)) deskStore.remove(key);
        return done;
      }) as never);
    }
    await pull();
    await settle();
    await pull();
    expect(titles()).toEqual([]);
    expect(server()).toEqual({});
  });

  it('asks once for a save that was pinned elsewhere and is not here yet', async () => {
    const { pull, titles } = await open();
    await pull();
    write('at://me/new', 0, Date.now());
    await pull();
    write(a.uri, 1, Date.now());
    await pull();
    expect(titles()).toEqual(['a']);
    expect(m.load).toHaveBeenCalledOnce();
  });

  it('puts one that was done with back when it is in the Queue again', async () => {
    const { pull, titles, itemLabelsStore } = await open([], { synced: true });
    await itemLabelsStore.archiveItem(a.uri, 'saved');
    write(a.uri, 0, 5_000);
    await pull();
    expect(titles()).toEqual([]);
    await itemLabelsStore.unarchiveItem(a.uri, 'saved');
    await settle();
    expect(titles()).toEqual(['a']);
  });

  it('takes off one of two saves of the same page', async () => {
    const twin = save('twin', { url: a.url });
    m.saves = [a, twin];
    write(a.uri, 0, 5_000);
    write(twin.uri, 1, 5_000);
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    expect(titles()).toEqual(['a', 'twin']);
    deskStore.remove(pin(a).key);
    await settle();
    expect(titles()).toEqual(['twin']);
    expect(server()).toEqual({ [twin.uri]: 1 });
  });

  it('follows another tab of the same browser', async () => {
    const { deskStore, pin, pull, titles } = await open();
    await pull();
    deskStore.add(pin(a));
    deskStore.add(pin(b));
    await settle();
    const sent = api.addLabel.mock.calls.length + api.deleteLabel.mock.calls.length;
    const stored = JSON.parse(localStorage.getItem(DESK)!);
    const row = { ...pin(c), pin: { key: c.uri, place: 5 } };
    stored.entries = [stored.entries[1], row];
    localStorage.setItem(DESK, JSON.stringify(stored));
    window.dispatchEvent(new StorageEvent('storage', { key: DESK }));
    await settle();
    expect(titles()).toEqual(['a', 'c']);
    expect(api.addLabel.mock.calls.length + api.deleteLabel.mock.calls.length).toBe(sent);
  });
});

describe('pinning a post that isn’t saved', () => {
  const post = { key: 'post-1', title: 'post', source: '', progressKeys: ['post-1'] };

  it('saves it, once it is kept and not while it lies loose', async () => {
    const { deskStore, pull } = await open();
    await pull();
    deskStore.lay(post);
    await settle();
    expect(m.savePinned).not.toHaveBeenCalled();
    deskStore.goOn(post, 'other');
    await settle();
    expect(m.savePinned).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: 'post-1' }),
      false,
      expect.any(Function)
    );
  });

  it('does not count Undo as asking to keep it', async () => {
    const { deskStore, pin, pull } = await open();
    await pull();
    deskStore.add(pin(a));
    deskStore.lay(post);
    deskStore.loosen(pin(a), true);
    const { toastStore } = await import('./toast.svelte');
    vi.mocked(toastStore.update).mock.lastCall![3]!.run!();
    await settle();
    expect(m.savePinned.mock.calls.map((call) => (call as unknown[])[1])).toEqual([false]);
  });

  it('does not when Undo puts it back loose', async () => {
    const { deskStore, pull } = await open();
    await pull();
    deskStore.place(post, 0);
    deskStore.loosen(post);
    await settle();
    expect(m.savePinned).not.toHaveBeenCalled();
  });
});
