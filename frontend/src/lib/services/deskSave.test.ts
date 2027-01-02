// Pinning a post saves it, but never makes it public unless the reader pressed Pin.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  backing: null as { provider: string } | null,
  saved: undefined as unknown,
  toggle: vi.fn(async () => {}),
}));
const item = { type: 'article', item: { url: 'https://example.com/a' }, key: 'post' };
vi.mock('$lib/content/welcome', () => ({ isWelcomeKey: () => false }));
vi.mock('$lib/services/deskPageText', () => ({ deskItem: () => item }));
vi.mock('$lib/stores/feedView.svelte', () => ({ saveBehind: () => m.saved }));
vi.mock('$lib/stores/saveBacking.svelte', () => ({
  saveBackingStore: {
    get backing() {
      return m.backing;
    },
    loadIfOld: async () => {},
  },
}));
vi.mock('$lib/stores/sync.svelte', () => ({ syncStore: { isOnline: true } }));
vi.mock('$lib/utils/readerSave', () => ({ toggleItemSave: m.toggle }));
const { savePinned } = await import('./deskSave');

const entry = { key: 'post', title: 'Post', source: '', progressKeys: ['post'] };
const saves = async (asked: boolean, provider: string | null, pinned = true) => {
  m.toggle.mockClear();
  m.backing = provider ? { provider } : null;
  await savePinned(entry, asked, () => pinned);
  return m.toggle.mock.calls.length > 0;
};

describe('savePinned', () => {
  beforeEach(() => void (m.saved = undefined));

  it('saves what the reader pinned, and what they went on from while saves are private', async () => {
    expect(await saves(true, 'skyreader')).toBe(true);
    expect(await saves(true, 'semble')).toBe(true);
    expect(await saves(false, 'skyreader')).toBe(true);
  });

  it('does not make public what they only went on from, nor while that isn’t known', async () => {
    expect(await saves(false, 'semble')).toBe(false);
    expect(await saves(false, null)).toBe(false);
  });

  it('leaves one that is saved, or off the Desk by then, as it is', async () => {
    expect(await saves(true, 'skyreader', false)).toBe(false);
    m.saved = { rkey: 'r' };
    expect(await saves(true, 'skyreader')).toBe(false);
  });
});
