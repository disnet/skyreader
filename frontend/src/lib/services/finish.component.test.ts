// The one way a piece is finished: what the toast says, and what Undo puts back.
// Named `.component.test.ts` so the runes in the stores compile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedItem } from '$lib/types';

const save = { rkey: 'r1', uri: 'at://r1', url: 'https://example.com/a' } as SavedItem;
const item = { type: 'saved' as const, item: save, key: 'at://r1' };

const m = vi.hoisted(() => ({
  saves: [] as unknown[],
  entries: [] as { key: string }[],
  setArchived: vi.fn(async () => {}),
  place: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  next: 0,
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/utils/flyToShelf', () => ({ flyToShelf: vi.fn() }));
vi.mock('$lib/stores/feedView.svelte', () => ({
  isSavedRowArchived: () => false,
  saveBehind: (i: { type: string; item: unknown }) => (i.type === 'saved' ? i.item : undefined),
  setSavedRowArchived: m.setArchived,
}));
vi.mock('$lib/stores/saves.svelte', () => ({
  savesStore: {
    get articles() {
      return m.saves;
    },
  },
}));
vi.mock('$lib/stores/desk.svelte', () => ({
  deskStore: {
    get entries() {
      return m.entries;
    },
    has: (key: string) => m.entries.some((e) => e.key === key),
    place: m.place,
    loosen: vi.fn(),
  },
}));
vi.mock('$lib/stores/shelf.svelte', () => ({ shelfStore: {} }));
vi.mock('$lib/stores/toast.svelte', () => ({
  toastStore: { add: () => ++m.next, update: m.update, remove: m.remove },
}));

const { setDone } = await import('./finish');

type Action = { run: () => void; also?: { label: string } };
const said = () => m.update.mock.lastCall![2] as string;
const action = () => m.update.mock.lastCall![3] as Action;

describe('setDone', () => {
  beforeEach(() => {
    m.saves = [save];
    m.entries = [{ key: 'other' }, { key: 'at://r1' }];
    vi.clearAllMocks();
  });

  it('says where the piece went, and Undo puts it back on the Desk too', () => {
    setDone(item, true);
    expect(said()).toBe("Done. It's on your Shelf");
    expect(action().also?.label).toBe('Show');
    m.entries = [{ key: 'other' }];
    action().run();
    expect(m.setArchived).toHaveBeenLastCalledWith(item, false);
    expect(m.place).toHaveBeenCalledWith({ key: 'at://r1' }, 1, false);
  });

  it('puts nothing back once the piece is deleted', () => {
    setDone(item, true);
    m.saves = [];
    m.entries = [];
    action().run();
    expect(m.setArchived).toHaveBeenCalledTimes(1);
    expect(m.place).not.toHaveBeenCalled();
  });

  it("doesn't say a post that was never saved is on the Shelf", () => {
    setDone({ type: 'article', item: { guid: 'g' }, key: 'g' } as never, true);
    expect(said()).toBe('Done');
    expect(action().also).toBeUndefined();
  });
});
