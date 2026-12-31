import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import QuickCollect from './QuickCollect.svelte';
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
    rows.clear();
    vi.clearAllMocks();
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
    vi.mocked(shelfStore.collectionIdsFor).mockReturnValue([]);
  });
});
