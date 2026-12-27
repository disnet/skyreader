import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Site, SitePost } from '$lib/utils/sites';

const mocks = vi.hoisted(() => ({
  online: true,
  api: {
    getSites: vi.fn(),
    getSitePosts: vi.fn(),
    layOutSite: vi.fn(),
    addLabel: vi.fn(),
    deleteLabel: vi.fn(),
  },
  enqueue: vi.fn(),
  cancelPending: vi.fn(),
  queued: new Map<string, boolean>(),
  kept: new Map<string, unknown>(),
}));

vi.mock('$lib/services/api', () => ({ api: mocks.api }));
vi.mock('$lib/services/db', () => ({
  getMetadata: async (key: string) => mocks.kept.get(key) ?? null,
  setMetadata: async (key: string, value: unknown) => void mocks.kept.set(key, value),
}));
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: {
    enqueue: mocks.enqueue,
    cancelPending: mocks.cancelPending,
    pendingHidden: async () => new Map(mocks.queued),
  },
}));
vi.mock('./auth.svelte', () => ({ auth: { user: { did: 'did:plc:me' } } }));
vi.mock('./sync.svelte', () => ({
  syncStore: {
    get isOnline() {
      return mocks.online;
    },
  },
}));
vi.mock('./toast.svelte', () => ({ toastStore: { add: () => 0, update: vi.fn() } }));
vi.mock('./subscriptions.svelte', () => {
  const subscriptions = [
    { id: 1, rkey: 'a', title: 'A', customTitle: 'My A', category: 'Folder' },
    { id: 2, rkey: 'b', title: 'B' },
  ];
  return {
    subscriptionsStore: {
      subscriptions,
      getByRkey: (rkey: string) => subscriptions.find((s) => s.rkey === rkey),
    },
  };
});

const post = (id: string): SitePost => ({
  id,
  url: null,
  title: id,
  author: null,
  excerpt: '',
  image: null,
  publishedAt: 1,
  words: null,
  read: false,
  hidden: false,
  warning: null,
});
const site = (rkey: string): Site => ({
  rkey,
  kind: 'feed',
  title: rkey,
  siteUrl: null,
  icon: null,
  folder: null,
  room: 2,
  rules: [],
  posts: [post(`${rkey}1`), post(`${rkey}2`)],
});

async function freshStore() {
  vi.resetModules();
  return (await import('./sites.svelte')).sitesStore;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.online = true;
  mocks.kept.clear();
  mocks.queued.clear();
  mocks.api.getSites.mockImplementation(async () => ({ sites: [site('a'), site('gone')] }));
  mocks.api.layOutSite.mockResolvedValue({});
  mocks.api.addLabel.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('sitesStore', () => {
  it('shows what is followed here, by this device’s name and folder', async () => {
    const store = await freshStore();
    await store.load();
    expect(store.sites.map((s) => [s.rkey, s.title, s.folder])).toEqual([['a', 'My A', 'Folder']]);
  });

  it('shows the kept page when there is no connection', async () => {
    await (await freshStore()).load();
    mocks.online = false;
    const store = await freshStore();
    await store.load();
    expect(store.sites).toHaveLength(1);
    expect(store.failed).toBe(false);
  });

  it('keeps a change over an answer from before it', async () => {
    const store = await freshStore();
    await store.load();
    let answer = (_: { sites: Site[] }) => {};
    mocks.api.getSites.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const refreshed = store.refresh();
    await store.setRoom('a', 3);
    answer({ sites: [site('a')] });
    await refreshed;
    expect(store.get('a')?.room).toBe(3);
  });

  it('takes the server’s word once it has had the change', async () => {
    const store = await freshStore();
    await store.load();
    vi.useFakeTimers({ now: Date.now() });
    await store.setRoom('a', 3);
    vi.advanceTimersByTime(10);
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await store.refresh();
    expect(store.get('a')?.room).toBe(2);
  });

  it('puts a change back when it does not land', async () => {
    const store = await freshStore();
    await store.load();
    mocks.api.layOutSite.mockRejectedValueOnce(new Error('500'));
    expect(await store.setRules('a', [{ title: 'x' }])).toBe(false);
    expect(store.get('a')?.rules).toEqual([]);
  });

  it('hides a post at once, and queues that when offline', async () => {
    const store = await freshStore();
    await store.load();
    mocks.online = false;
    await store.setHidden(store.get('a')!, 'a1', true);
    expect(store.get('a')?.posts.map((p) => p.hidden)).toEqual([true, false]);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      'create',
      'label',
      'a1\0hidden',
      expect.objectContaining({ itemKey: 'a1', itemType: 'article', label: 'hidden' })
    );
  });

  it('goes by the queue for a hide the server has not heard of, and by the server after', async () => {
    mocks.queued.set('a1', true);
    const store = await freshStore();
    await store.load();
    expect(store.get('a')?.posts[0].hidden).toBe(true);
    mocks.queued.clear();
    await store.refresh();
    expect(store.get('a')?.posts[0].hidden).toBe(false);
  });

  it('takes a hide out of the queue before showing the post again', async () => {
    const store = await freshStore();
    await store.load();
    await store.setHidden(store.get('a')!, 'a1', false);
    expect(mocks.cancelPending).toHaveBeenCalledWith('label', 'a1\0hidden');
    expect(mocks.cancelPending.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.api.deleteLabel.mock.invocationCallOrder[0]
    );
  });

  it('asks again after a rule, even with an answer on its way', async () => {
    const store = await freshStore();
    await store.load();
    const calls = mocks.api.getSites.mock.calls.length;
    const refreshed = store.refresh();
    await store.setRules('a', [{ under: 300 }]);
    await refreshed;
    await vi.waitFor(() => expect(mocks.api.getSites).toHaveBeenCalledTimes(calls + 2));
  });

  it('keeps older posts when the latest are asked for again', async () => {
    const store = await freshStore();
    await store.load();
    mocks.api.getSitePosts.mockResolvedValueOnce({ posts: [post('a2')], next: 1 });
    mocks.api.getSitePosts.mockResolvedValueOnce({ posts: [post('a3')], next: 2 });
    mocks.api.getSitePosts.mockResolvedValueOnce({ posts: [post('a1'), post('a2')], next: 2 });
    await store.loadPosts('a');
    await store.loadPosts('a', true);
    await store.loadPosts('a');
    const own = store.postsOf(store.get('a')!);
    expect(own.posts.map((p) => p.id)).toEqual(['a1', 'a2', 'a3']);
    expect(own.next).toBe(2);
  });

  it('adds older posts once each', async () => {
    const store = await freshStore();
    await store.load();
    mocks.api.getSitePosts.mockResolvedValueOnce({ posts: [post('a1'), post('a2')], next: 2 });
    mocks.api.getSitePosts.mockResolvedValueOnce({ posts: [post('a2'), post('a3')], next: null });
    await store.loadPosts('a');
    await store.loadPosts('a', true);
    expect(store.postsOf(store.get('a')!).posts.map((p) => p.id)).toEqual(['a1', 'a2', 'a3']);
    expect(mocks.api.getSitePosts).toHaveBeenLastCalledWith('a', 2);
  });

  it('says when a source has no page here, but not when it could not ask', async () => {
    const store = await freshStore();
    await store.lookFor('b');
    expect(store.isMissing('b')).toBe(true);

    // There now.
    mocks.api.getSites.mockResolvedValue({ sites: [site('a'), site('b')] });
    await store.refresh();
    expect(store.isMissing('b')).toBe(false);

    mocks.kept.set('sites:did:plc:me', [site('a')]);
    mocks.online = false;
    const offline = await freshStore();
    await offline.lookFor('b');
    expect(offline.isMissing('b')).toBe(false);
  });
});
