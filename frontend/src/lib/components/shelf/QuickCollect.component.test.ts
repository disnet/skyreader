import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import QuickCollect from './QuickCollect.svelte';
import { takeWaiting } from './SaveToLibraryPanel.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';

// Saves by url, reactive as the store's rows are: a save "lands" by appearing.
const rows = new SvelteMap<string, { rkey: string; url: string }>();

vi.mock('./SaveSeen.svelte', () => ({ default: () => {} }));
vi.mock('$lib/stores/savedWatches.svelte', () => ({ savedWatchesStore: {} }));
vi.mock('$lib/stores/rooms.svelte', () => ({ roomsStore: { rooms: [] } }));
vi.mock('$lib/services/readAlong', () => ({ addToShared: vi.fn() }));
vi.mock('$lib/stores/saves.svelte', () => ({
  savesStore: { find: (key: string) => rows.get(key) },
}));
vi.mock('$lib/stores/auth.svelte', () => ({ auth: { user: { did: 'did:plc:reader' } } }));
vi.mock('$lib/stores/shelf.svelte', () => ({
  shelfStore: {
    collections: [
      { id: 'c1', name: 'Field notes', createdAt: 1, items: [] },
      { id: 'c2', name: 'Course', createdAt: 1, items: [] },
      { id: 'full', name: 'Full one', createdAt: 1, items: [] },
    ],
    canWrite: true,
    ready: true,
    loading: false,
    load: () => Promise.resolve(),
    collectionIdsFor: vi.fn((): string[] => []),
    roomIn: (id: string) => (id === 'full' ? 0 : 10),
    addItems: vi.fn(() => Promise.resolve()),
    removeItem: vi.fn(() => Promise.resolve()),
    create: vi.fn(() => Promise.resolve('c3')),
  },
}));

// jsdom has none.
Element.prototype.scrollIntoView = vi.fn();

const URL_ = 'https://example.com/a';
const SAVE = { rkey: 'r1', url: URL_ };
const settle = async () => {
  await new Promise((r) => setTimeout(r));
  flushSync();
};

describe('QuickCollect', () => {
  let component: Record<string, any> | undefined;
  const onSave = vi.fn();
  const onClose = vi.fn();

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    takeWaiting(URL_);
    rows.clear();
    vi.clearAllMocks();
    vi.mocked(shelfStore.collectionIdsFor).mockReturnValue([]);
    document.body.innerHTML = '';
  });

  function open() {
    const anchorEl = document.createElement('button');
    document.body.appendChild(anchorEl);
    component = mount(QuickCollect, {
      target: document.body,
      props: {
        get save() {
          return rows.get(URL_) as any;
        },
        onSave,
        landingKey: URL_,
        anchorEl,
        onClose,
      },
    });
    flushSync();
  }
  const field = () => document.querySelector('input')!;
  const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')];
  const option = (name: string) => options().find((o) => o.textContent?.includes(name))!;
  function type(text: string) {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
  }
  function press(key: string) {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    flushSync();
  }

  it('saves nothing by being looked at', async () => {
    open();
    press('Escape');
    await settle();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('saves an unsaved piece once, and files it as ticked when it lands', async () => {
    open();
    option('Field notes').click();
    await settle();
    option('Course').click();
    await settle();
    option('Field notes').click();
    await settle();
    expect(onSave).toHaveBeenCalledOnce();
    expect(option('Course').getAttribute('aria-selected')).toBe('true');
    expect(option('Field notes').getAttribute('aria-selected')).toBe('false');
    expect(shelfStore.addItems).not.toHaveBeenCalled();
    rows.set(URL_, SAVE);
    await settle();
    expect(vi.mocked(shelfStore.addItems).mock.calls).toEqual([['c2', [SAVE]]]);
  });

  it('makes a collection by name and files the piece, though Enter closes it first', async () => {
    rows.set(URL_, SAVE);
    open();
    type('Rivers');
    expect(options().map((o) => o.textContent?.trim())).toEqual(['Make Rivers']);
    press('Enter');
    expect(onClose).toHaveBeenCalledOnce();
    unmount(component!);
    component = undefined;
    await settle();
    expect(shelfStore.create).toHaveBeenCalledWith('Rivers');
    expect(shelfStore.addItems).toHaveBeenCalledWith('c3', [SAVE]);
  });

  it('finds by name, offers no second one of the same name, and Enter takes the first', async () => {
    rows.set(URL_, SAVE);
    open();
    type('course');
    expect(options()).toHaveLength(1);
    press('Enter');
    await settle();
    expect(shelfStore.addItems).toHaveBeenCalledWith('c2', [SAVE]);
  });

  it('takes it out of one it is in, and leaves a full one alone', async () => {
    rows.set(URL_, SAVE);
    vi.mocked(shelfStore.collectionIdsFor).mockReturnValue(['c1']);
    open();
    option('Full one').click();
    await settle();
    expect(shelfStore.addItems).not.toHaveBeenCalled();
    option('Field notes').click();
    await settle();
    expect(shelfStore.removeItem).toHaveBeenCalledWith('c1', 'r1');
  });

  it('opened again while the save is on its way, keeps what was ticked and saves no second time', async () => {
    open();
    option('Field notes').click();
    await settle();
    unmount(component!);
    open();
    expect(option('Field notes').getAttribute('aria-selected')).toBe('true');
    option('Course').click();
    await settle();
    expect(onSave).toHaveBeenCalledOnce();
    rows.set(URL_, SAVE);
    await settle();
    expect(vi.mocked(shelfStore.addItems).mock.calls.map(([id]) => id)).toEqual(['c1', 'c2']);
  });

  it('asks for the save again when it was refused and the tick is made anew', async () => {
    open();
    for (let i = 0; i < 3; i++) {
      option('Course').click();
      await settle();
    }
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('files a second tick made while the first is being sent', async () => {
    rows.set(URL_, SAVE);
    let sent = () => {};
    vi.mocked(shelfStore.addItems).mockReturnValueOnce(new Promise((r) => (sent = () => r(true))));
    open();
    option('Field notes').click();
    option('Course').click();
    await settle();
    expect(shelfStore.addItems).toHaveBeenCalledTimes(1);
    sent();
    await settle();
    expect(vi.mocked(shelfStore.addItems).mock.calls.map(([id]) => id)).toEqual(['c1', 'c2']);
  });

  it('Enter takes it out only of one that was aimed at', async () => {
    rows.set(URL_, SAVE);
    vi.mocked(shelfStore.collectionIdsFor).mockReturnValue(['c1', 'c2']);
    open();
    press('Enter');
    await settle();
    expect(onClose).toHaveBeenCalledOnce();
    expect(shelfStore.removeItem).not.toHaveBeenCalled();
    press('ArrowDown');
    press('Enter');
    await settle();
    expect(shelfStore.removeItem).toHaveBeenCalledWith('c2', 'r1');
  });

  it('lists the pinned first, then the ones used last, then the others', () => {
    rows.set(URL_, SAVE);
    const few = shelfStore.collections;
    const of = (id: string, createdAt: number, pinned = false) =>
      ({ id, name: `Named ${id}`, createdAt, pinned, items: [] }) as any;
    const many = [of('a', 1), of('b', 9, true), of('c', 2), of('d', 5), of('e', 4), of('f', 3)];
    Object.assign(shelfStore, { collections: [...many, of('g', 1, true)] });
    const names = () => options().map((o) => o.querySelector('.name')!.textContent!.slice(-1));
    try {
      open();
      expect(names().join('')).toBe('bgdefac');
      expect([...document.querySelectorAll('.group')].map((g) => g.textContent)).toEqual([
        'Pinned',
        'Used last',
        'Others',
      ]);
      type('named');
      expect(names().slice(0, 2)).toEqual(['b', 'g']);
    } finally {
      Object.assign(shelfStore, { collections: few });
    }
  });
});
