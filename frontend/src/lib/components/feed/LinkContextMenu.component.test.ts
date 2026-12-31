import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import LinkContextMenu from './LinkContextMenu.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { DeskEntry } from '$lib/utils/desk';
import { forgetPageTitles } from '$lib/utils/pageTitles';

const authState = { signedIn: true };
const openFor = vi.fn();
const savedUrls = new Set<string>();
const openPicker = vi.fn();
const memberships = vi.fn();
const pageTitles = vi.fn((_urls: string[]): Promise<unknown> =>
  Promise.resolve({ titles: {}, pending: false })
);
const scopeStatus = vi.fn(() => Promise.resolve({ scopeStatus: { semble: true, margin: true } }));
// Reactive, as the store's rows are: the panel picks the save up when it lands.
const savedRows = new SvelteMap<
  string,
  { rkey: string; url: string; uri?: string; title?: string }
>();
// The Desk's rows, by key: reactive, as the store's are.
type DeskRow = { key: string; source: string; progressKeys?: string[] };
const deskRows = new SvelteMap<string, DeskRow>();
const deskAdd = vi.fn((entry: DeskRow, _after?: DeskRow) => void deskRows.set(entry.key, entry));
const deskRemove = vi.fn((key: string) => deskRows.delete(key));
const openKeyInReader = vi.fn((_key: string) => true);
const goto = vi.fn();

const deleteSavesWithUndo = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('$lib/utils/deleteSaves', () => ({ deleteSavesWithUndo }));
vi.mock('$lib/utils/openInReader', () => ({
  openKeyInReader: (key: string) => openKeyInReader(key),
}));
vi.mock('$app/navigation', () => ({ goto: (...args: unknown[]) => goto(...args) }));

vi.mock('$lib/stores/savedWatches.svelte', () => ({
  // Online-only and unused here; the real store pulls in the sync store's Dexie.
  savedWatchesStore: {
    load: vi.fn(async () => {}),
    setWatching: vi.fn(async () => {}),
    isWatched: () => false,
    unseen: () => 0,
    markAllSeen: vi.fn(),
    withNews: [],
    count: 0,
    limit: 5,
    loaded: false,
  },
}));
vi.mock('$lib/stores/auth.svelte', () => ({
  auth: {
    get user() {
      return authState.signedIn ? { did: 'did:plc:reader' } : null;
    },
  },
}));

vi.mock('$lib/stores/sembleConnection.svelte', () => ({
  sembleConnectionStore: { openFor: (...args: unknown[]) => openFor(...args) },
}));

vi.mock('$lib/stores/saves.svelte', () => ({
  savesStore: {
    isSaved: (url: string) => savedUrls.has(url),
    find: (url: string) => savedRows.get(url),
    saveFromUrl: vi.fn(() => Promise.resolve({})),
  },
}));

vi.mock('$lib/stores/saveBacking.svelte', () => ({
  saveBackingStore: {
    backing: { provider: 'skyreader' },
    loaded: true,
    load: vi.fn(),
    loadIfOld: vi.fn(),
  },
}));
vi.mock('$lib/stores/sync.svelte', () => ({ syncStore: { isOnline: true } }));

vi.mock('$lib/stores/desk.svelte', () => ({
  deskStore: {
    get entries() {
      return [...deskRows.values()];
    },
    has: (key: string) => deskRows.has(key),
    add: (entry: DeskRow, after?: DeskRow) => deskAdd(entry, after),
    remove: (key: string) => deskRemove(key),
    entryForSave: (save: { rkey: string; url: string; uri?: string; itemGuid?: string }) =>
      [...deskRows.values()].find((e) =>
        [save.uri, save.itemGuid, save.url, save.rkey].some(
          (k) => k && (e.progressKeys ?? [e.key]).includes(k)
        )
      ),
  },
  deskEntryForSave: (save: { uri?: string; url: string; domain?: string }, source: string) => ({
    key: save.uri ?? save.url,
    title: 'title',
    source: save.domain?.replace(/^www\./, '') || source,
    progressKeys: [save.uri ?? save.url],
  }),
}));

vi.mock('$lib/stores/rooms.svelte', () => ({
  roomsStore: { rooms: [], load: vi.fn(async () => {}), noteAdded: vi.fn() },
}));
vi.mock('$lib/stores/shelf.svelte', () => ({
  shelfStore: {
    collections: [],
    canWrite: true,
    loading: false,
    load: () => Promise.resolve(),
    isDone: () => false,
    collectionIdsFor: () => [],
    roomIn: () => 10,
  },
}));

vi.mock('$lib/stores/integrationSave.svelte', () => ({
  integrationSaveStore: { openPicker: (...args: unknown[]) => openPicker(...args) },
}));

vi.mock('$lib/stores/toast.svelte', () => ({
  toastStore: { add: vi.fn(() => 'toast'), update: vi.fn(), remove: vi.fn() },
}));

vi.mock('$lib/services/api', () => ({
  UrlSaveLimitError: class extends Error {},
  api: {
    getIntegrationMemberships: (...args: unknown[]) => memberships(...args),
    getIntegrationStatus: () => scopeStatus(),
    pageTitles: (urls: string[]) => pageTitles(urls),
  },
}));

describe('LinkContextMenu', () => {
  let component: Record<string, any> | undefined;

  afterEach(() => {
    if (component) unmount(component);
    component = undefined;
    authState.signedIn = true;
    openFor.mockReset();
    savedUrls.clear();
    openPicker.mockReset();
    memberships.mockReset();
    pageTitles.mockReset();
    forgetPageTitles();
    vi.mocked(toastStore.update).mockClear();
    vi.mocked(toastStore.add).mockClear();
    vi.mocked(savesStore.saveFromUrl).mockClear();
    deleteSavesWithUndo.mockClear();
    savedRows.clear();
    deskRows.clear();
    deskAdd.mockClear();
    deskRemove.mockClear();
    openKeyInReader.mockReset();
    openKeyInReader.mockImplementation(() => true);
    goto.mockReset();
    vi.mocked(savesStore.saveFromUrl).mockImplementation(() => Promise.resolve({}) as never);
    document.body.innerHTML = '';
  });

  function open(
    url: string,
    linkText = 'A long enough link title',
    extra: {
      connectFrom?: { url: string; title?: string };
      savedFrom?: { url: string; title?: string };
      connectLabel?: string;
      onOpenBeside?: (save: unknown) => void;
      deskAfter?: DeskEntry;
    } = {}
  ) {
    const onClose = vi.fn();
    const target = document.createElement('div');
    document.body.appendChild(target);
    component = mount(LinkContextMenu, {
      target,
      props: { url, linkText, anchorRect: new DOMRect(10, 10, 100, 20), onClose, ...extra },
    });
    flushSync();
    return onClose;
  }

  function item(label: string): HTMLButtonElement | undefined {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('.menu-item')).find((b) =>
      (b.getAttribute('aria-label') ?? b.textContent)?.includes(label)
    );
  }

  it('leads with the host and the link text', () => {
    open('https://www.example.com/post/1', 'Why reading adds up');
    expect(document.querySelector('.link-host')?.textContent).toContain('example.com');
    expect(document.querySelector('.link-host')?.textContent).not.toContain('www.');
    expect(document.querySelector('.link-label')?.textContent).toBe('Why reading adds up');
  });

  const savedFrom = { url: 'https://example.com/the-article' };
  const shownTitle = () => document.querySelector('.link-label')?.textContent;

  it("shows the page's own title once it's read, and passes it on", async () => {
    const url = 'https://example.com/post/1';
    let answer!: (a: unknown) => void;
    pageTitles.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    open(url, 'useful post today', { savedFrom });
    // The link's words stand in, with room kept for a longer title.
    expect(shownTitle()).toBe('useful post today');
    expect(document.querySelector('.link-label.two-lines')).not.toBeNull();
    expect(pageTitles).toHaveBeenCalledWith([url]);

    answer({ titles: { [url]: 'The Real Title' }, pending: false });
    await vi.waitFor(() => expect(shownTitle()).toBe('The Real Title'));
    item('Save to Semble')!.click();
    expect(openPicker).toHaveBeenLastCalledWith('semble', { url, title: 'The Real Title' });
    unmount(component!);

    // Known from then on: there at once, and not asked for again.
    open(url, 'useful post today', { savedFrom });
    expect(shownTitle()).toBe('The Real Title');
    expect(document.querySelector('.link-label.two-lines')).toBeNull();
    expect(pageTitles).toHaveBeenCalledTimes(1);
  });

  it("shows a saved link's title without asking", () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url, title: 'Bread &amp; Roses' });
    open(url, 'useful post today', { savedFrom });
    expect(shownTitle()).toBe('Bread & Roses');
    expect(pageTitles).not.toHaveBeenCalled();
  });

  it('keeps the link text when the page names no title', async () => {
    pageTitles.mockResolvedValue({ titles: {}, pending: false });
    open('https://example.com/post/1', 'useful post today', { savedFrom });
    await vi.waitFor(() => expect(pageTitles).toHaveBeenCalled());
    await Promise.resolve();
    flushSync();
    expect(shownTitle()).toBe('useful post today');
  });

  it("doesn't have a newsletter's links fetched", () => {
    open('https://list.example/unsubscribe?u=1', 'Unsubscribe', { savedFrom: { url: '' } });
    expect(shownTitle()).toBe('Unsubscribe');
    expect(pageTitles).not.toHaveBeenCalled();
  });

  it("doesn't take a save's address for its title", () => {
    const url = 'https://www.example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url, title: 'example.com/post/1' });
    open(url, 'useful post today', { savedFrom });
    expect(shownTitle()).toBe('useful post today');
    expect(pageTitles).toHaveBeenCalledWith([url]);
  });

  it('asks for no title for a link that is not a web page', () => {
    open('mailto:someone@example.com', 'Email me', { savedFrom });
    expect(pageTitles).not.toHaveBeenCalled();
  });

  it('shows the raw path when it cannot be decoded', () => {
    open('https://example.com/100%-off', '');
    expect(document.querySelector('.link-label')?.textContent).toBe('/100%-off');
    expect(item('Open link')).toBeDefined();
  });

  it('opens the collection picker for Semble and Margin with the link', () => {
    const onClose = open('https://example.com/post/1');

    item('Save to Semble')!.click();
    expect(onClose).toHaveBeenCalled();
    expect(openPicker).toHaveBeenLastCalledWith('semble', {
      url: 'https://example.com/post/1',
      title: 'A long enough link title',
    });

    item('Save to Margin')!.click();
    expect(openPicker).toHaveBeenLastCalledWith('margin', {
      url: 'https://example.com/post/1',
      title: 'A long enough link title',
    });
  });

  // The hosts pass props that read through to their menu state, which closing
  // clears, so a prop read after onClose throws.
  function openThrowing(url: string) {
    let menu: { url: string; linkText: string } | null = {
      url,
      linkText: 'A long enough link title',
    };
    // As a host does: clear the state, and with it the menu.
    const onClose = vi.fn(() => {
      menu = null;
      if (component) unmount(component);
      component = undefined;
    });
    const target = document.createElement('div');
    document.body.appendChild(target);
    component = mount(LinkContextMenu, {
      target,
      props: {
        get url() {
          return menu!.url;
        },
        get linkText() {
          return menu!.linkText;
        },
        anchorRect: new DOMRect(10, 10, 100, 20),
        onClose,
      },
    });
    flushSync();
    return onClose;
  }

  it('saves the link, closes the menu and confirms with a toast', async () => {
    const url = 'https://example.com/post/1';
    let land!: () => void;
    vi.mocked(savesStore.saveFromUrl).mockImplementation(
      () => new Promise((resolve) => (land = () => resolve({} as never)))
    );
    const onClose = openThrowing(url);

    item('Save to Skyreader')!.click();
    flushSync();
    expect(savesStore.saveFromUrl).toHaveBeenLastCalledWith(url, {
      title: 'A long enough link title',
    });
    // No Save panel: the menu is gone, and the toast speaks for the save.
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.save-panel')).toBeNull();
    expect(toastStore.add).toHaveBeenCalledWith('Saving to your Queue…', 'queue');

    land();
    await vi.waitFor(() =>
      expect(toastStore.update).toHaveBeenLastCalledWith(
        'toast',
        'success',
        'Saved to your Queue',
        undefined
      )
    );
  });

  it('says so when the save fails, props or not', async () => {
    vi.mocked(savesStore.saveFromUrl).mockImplementation(() => Promise.reject(new Error('x')));
    const onClose = openThrowing('https://example.com/post/1');
    item('Save to Skyreader')!.click();
    await vi.waitFor(() =>
      expect(toastStore.update).toHaveBeenLastCalledWith('toast', 'error', 'Failed to save article')
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows where a saved link is kept, and Edit save… opens the panel on it', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url });
    const onClose = open(url);
    // A quiet status line, and nothing that unsaves in one tap.
    expect(document.querySelector('.link-kept')?.textContent).toContain('In your Queue');
    expect(item('Save to Skyreader')).toBeUndefined();

    item('Edit save…')!.click();
    flushSync();
    expect(savesStore.saveFromUrl).not.toHaveBeenCalled();
    expect(document.querySelector('.save-panel')?.textContent).toContain('In your Queue');

    (document.querySelector('.save-panel .unsave') as HTMLButtonElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deleteSavesWithUndo).toHaveBeenCalledWith(['r1']);
  });

  it('opens a saved link in the reader', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url, uri: 'at://did:plc:reader/saved/r1' });
    const onClose = open(url);
    item('Open in Skyreader')!.click();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(openKeyInReader).toHaveBeenCalledWith('at://did:plc:reader/saved/r1');
    expect(goto).not.toHaveBeenCalled();
  });

  it('opens a saved link under the Queue where there is no reader to push onto', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url, uri: 'at://did:plc:reader/saved/r1' });
    openKeyInReader.mockImplementation(() => false);
    open(url);
    item('Open in Skyreader')!.click();
    expect(goto).toHaveBeenCalledWith(
      '/saved?read=' + encodeURIComponent('at://did:plc:reader/saved/r1')
    );
  });

  it('hands a saved link to a host that opens it beside the page', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url });
    const onOpenBeside = vi.fn();
    open(url, 'A long enough link title', { onOpenBeside });
    expect(item('Save and open')).toBeUndefined();
    item('Open in Skyreader')!.click();
    expect(onOpenBeside).toHaveBeenCalledWith(savedRows.get(url));
    expect(openKeyInReader).not.toHaveBeenCalled();
  });

  it('saves an unsaved link and opens it once it is here', async () => {
    const url = 'https://example.com/save-and-open';
    let land!: (save: unknown) => void;
    vi.mocked(savesStore.saveFromUrl).mockImplementation(
      () => new Promise((done) => (land = done)) as never
    );
    const onOpenBeside = vi.fn();
    const onClose = open(url, 'A long enough link title', { onOpenBeside });
    item('Save and open')!.click();
    flushSync();
    expect(item('Saving, then opening')?.disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    const save = { rkey: 'r9', url };
    land(save);
    await vi.waitFor(() => expect(onOpenBeside).toHaveBeenCalledWith(save));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not open a link whose page could not be fetched', async () => {
    const url = 'https://example.com/blocked';
    vi.mocked(savesStore.saveFromUrl).mockImplementation(
      () => Promise.resolve({ rkey: 'r9', url, fetchFailed: 'blocked' }) as never
    );
    const onOpenBeside = vi.fn();
    open(url, 'A long enough link title', { onOpenBeside });
    item('Save and open')!.click();
    await vi.waitFor(() => expect(item('Save and open')?.disabled).toBe(false));
    expect(onOpenBeside).not.toHaveBeenCalled();
  });

  it('does not offer to open the article the link sits in', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url });
    open(url, 'A long enough link title', { savedFrom: { url: url + '#top' } });
    expect(item('Open in Skyreader')).toBeUndefined();
  });

  it('offers to open only a link in the Library', () => {
    open('https://example.com/post/1');
    expect(item('Open in Skyreader')).toBeUndefined();
  });

  it('goes back to the link actions from the panel, keeping the save', () => {
    const url = 'https://example.com/post/1';
    savedUrls.add(url);
    savedRows.set(url, { rkey: 'r1', url });
    const onClose = open(url);
    item('Edit save…')!.click();
    flushSync();
    (document.querySelector('.save-panel .back') as HTMLButtonElement).click();
    flushSync();
    expect(document.querySelector('.save-panel')).toBeNull();
    expect(item('Open link')).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteSavesWithUndo).not.toHaveBeenCalled();
  });

  it('says when the link is already in Semble or Margin', async () => {
    memberships.mockImplementation((kind: string) =>
      Promise.resolve(
        kind === 'semble'
          ? {
              items: [{}],
              memberships: [{ collectionUri: 'at://a' }, { collectionUri: 'at://b' }],
              truncated: false,
            }
          : { items: [], memberships: [], truncated: false }
      )
    );
    open('https://example.com/post/1');
    await vi.waitFor(() => {
      expect(memberships).toHaveBeenCalledWith('semble', 'https://example.com/post/1');
      expect(memberships).toHaveBeenCalledWith('margin', 'https://example.com/post/1');
    });
    await vi.waitFor(() => {
      flushSync();
      expect(item('Saved to Semble')?.getAttribute('aria-label')).toContain('2 collections');
    });
    expect(item('Saved to Semble')?.classList.contains('done')).toBe(true);
    expect(item('Save to Margin…')).toBeDefined();

    item('Saved to Semble')!.click();
    expect(openPicker).toHaveBeenLastCalledWith('semble', {
      url: 'https://example.com/post/1',
      title: 'A long enough link title',
    });
  });

  // The status is asked once a page load, so this file's later tests see the
  // first answer: scope for both.
  it('reads memberships only for the integrations the session may read', async () => {
    open('https://example.com/post/1');
    await vi.waitFor(() => expect(memberships).toHaveBeenCalledTimes(2));
    expect(scopeStatus).toHaveBeenCalledTimes(1);
  });

  it('offers to save to Semble and Margin when it cannot tell', async () => {
    memberships.mockImplementation(() => Promise.reject(new Error('no scope')));
    open('https://example.com/post/1');
    await Promise.resolve();
    flushSync();
    expect(item('Save to Semble…')).toBeDefined();
    expect(item('Save to Margin…')).toBeDefined();
  });

  it('offers only open and copy for a non-web link', () => {
    open('mailto:someone@example.com', 'Email me');
    expect(item('Copy link')).toBeDefined();
    expect(item('Save to Skyreader')).toBeUndefined();
    expect(item('Save to Semble')).toBeUndefined();
  });

  // A cited link is the likeliest other end of a connection from the article
  // it's cited in, so the dialog opens with it filled.
  it('connects the page it sits in to the link on Semble', () => {
    const from = { url: 'https://example.com/the-article', title: 'The Article' };
    const onClose = open('https://cited.example/source', 'The cited source', { connectFrom: from });
    // With Save and Desk, ahead of the Semble/Margin chips that close the menu.
    const order = Array.from(document.querySelectorAll('.menu-item')).map(
      (b) => b.getAttribute('aria-label') ?? b.textContent?.trim()
    );
    const desk = order.indexOf('Pin to your Desk');
    expect(desk).toBeGreaterThanOrEqual(0);
    expect(order[desk + 1]).toBe('Connect on Semble…');
    item('Connect on Semble…')!.click();
    expect(onClose).toHaveBeenCalled();
    expect(openFor).toHaveBeenCalledWith(from, {
      target: { url: 'https://cited.example/source', title: 'The cited source' },
    });
  });

  it('words the item as the host asks', () => {
    open('https://cited.example/source', '', {
      connectFrom: { url: 'https://example.com/my-save' },
      connectLabel: 'Connect back on Semble…',
    });
    expect(item('Connect back on Semble…')).toBeDefined();
  });

  it('offers no connection without a page to connect from, an account, or a web link', () => {
    open('https://cited.example/source');
    expect(item('Connect on Semble')).toBeUndefined();
    unmount(component!);

    authState.signedIn = false;
    open('https://cited.example/source', 'x', { connectFrom: { url: 'https://example.com/a' } });
    expect(item('Connect on Semble')).toBeUndefined();
    unmount(component!);

    authState.signedIn = true;
    open('mailto:someone@example.com', 'x', { connectFrom: { url: 'https://example.com/a' } });
    expect(item('Connect on Semble')).toBeUndefined();
    unmount(component!);

    // A document with no web address falls back to its bare path.
    open('https://cited.example/source', 'x', { connectFrom: { url: '/posts/foo' } });
    expect(item('Connect on Semble')).toBeUndefined();
  });

  it('never offers to connect a page to itself', () => {
    open('https://example.com/a/#notes', 'x', { connectFrom: { url: 'https://example.com/a' } });
    expect(item('Connect on Semble')).toBeUndefined();
  });

  describe('Pin to your Desk', () => {
    const url = 'https://www.example.com/post/1';

    it('puts a saved link on the Desk under its save key', () => {
      savedUrls.add(url);
      savedRows.set(url, { rkey: 'r1', url, uri: 'at://did:plc:reader/saved/r1' });
      const onClose = open(url);
      item('Pin to your Desk')!.click();
      expect(savesStore.saveFromUrl).not.toHaveBeenCalled();
      expect(deskAdd).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'at://did:plc:reader/saved/r1', source: 'example.com' }),
        undefined
      );
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(toastStore.update).toHaveBeenLastCalledWith('toast', 'success', 'Pinned to your Desk');
    });

    it('saves an unsaved link first, then puts it on the Desk', async () => {
      vi.mocked(savesStore.saveFromUrl).mockImplementation(() => {
        savedRows.set(url, { rkey: 'r2', url, uri: 'at://did:plc:reader/saved/r2' });
        return Promise.resolve({ url } as never);
      });
      const onClose = openThrowing(url);
      item('Pin to your Desk')!.click();
      // The menu goes at once; the toast follows the save.
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(toastStore.add).toHaveBeenLastCalledWith('Saving, then pinning to your Desk…', 'home');
      expect(savesStore.saveFromUrl).toHaveBeenLastCalledWith(url, {
        title: 'A long enough link title',
      });
      await vi.waitFor(() =>
        expect(toastStore.update).toHaveBeenLastCalledWith(
          'toast',
          'success',
          'Saved and pinned to your Desk',
          undefined
        )
      );
      expect(deskAdd).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'at://did:plc:reader/saved/r2' }),
        undefined
      );
    });

    it('puts nothing on the Desk when the save fails', async () => {
      vi.mocked(savesStore.saveFromUrl).mockImplementation(() => Promise.reject(new Error('x')));
      open(url);
      item('Pin to your Desk')!.click();
      await vi.waitFor(() =>
        expect(toastStore.update).toHaveBeenLastCalledWith(
          'toast',
          'error',
          'Failed to save article'
        )
      );
      expect(deskAdd).not.toHaveBeenCalled();
    });

    it('names the save cap when it stops the save', async () => {
      const { UrlSaveLimitError } = await import('$lib/services/api');
      vi.mocked(savesStore.saveFromUrl).mockImplementation(() =>
        Promise.reject(
          Object.assign(new UrlSaveLimitError('cap', 50, 50, '2026-12-01T00:00:00Z'), {
            limit: 50,
            current: 50,
            resetsAt: '2026-12-01T00:00:00Z',
          })
        )
      );
      open(url);
      item('Pin to your Desk')!.click();
      await vi.waitFor(() =>
        expect(toastStore.update).toHaveBeenLastCalledWith(
          'toast',
          'error',
          expect.any(String),
          expect.objectContaining({ href: '/supporter' })
        )
      );
      expect(deskAdd).not.toHaveBeenCalled();
    });

    it('says when the link is on the Desk, and takes it off', () => {
      const key = 'at://did:plc:reader/saved/r1';
      savedUrls.add(url);
      savedRows.set(url, { rkey: 'r1', url, uri: key });
      deskRows.set(key, { key, source: 'example.com' });
      const onClose = open(url);
      const row = item('Pinned to your Desk')!;
      expect(row.classList.contains('done')).toBe(true);
      expect(item('Pin to your Desk')).toBeUndefined();
      row.click();
      expect(deskRemove).toHaveBeenCalledWith(key);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('puts it right after the piece it is in, however many are there', () => {
      for (let i = 0; i < 9; i++) deskRows.set(`k${i}`, { key: `k${i}`, source: '' });
      savedUrls.add(url);
      savedRows.set(url, { rkey: 'r1', url, uri: 'at://did:plc:reader/saved/r1' });
      const deskAfter = { key: 'k3', title: 'K3', source: '', progressKeys: ['k3'] };
      open(url, undefined, { deskAfter });
      item('Pin to your Desk')!.click();
      expect(deskAdd).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'at://did:plc:reader/saved/r1' }),
        deskAfter
      );
    });

    it('waits on a save already under way instead of starting another', async () => {
      let land!: () => void;
      vi.mocked(savesStore.saveFromUrl).mockImplementation(
        () =>
          new Promise((resolve) => {
            land = () => {
              savedRows.set(url, { rkey: 'r3', url, uri: 'at://did:plc:reader/saved/r3' });
              resolve({ url } as never);
            };
          })
      );
      open(url);
      item('Save to Skyreader')!.click();
      flushSync();
      unmount(component!);
      document.body.innerHTML = '';
      // The link tapped again while the save is on its way.
      open(url);
      expect(item('Saving…')).toBeDefined();
      item('Saving…')!.click();
      expect(savesStore.saveFromUrl).toHaveBeenCalledTimes(1);
      unmount(component!);
      document.body.innerHTML = '';
      open(url);
      item('Pin to your Desk')!.click();
      expect(savesStore.saveFromUrl).toHaveBeenCalledTimes(1);
      land();
      await vi.waitFor(() =>
        expect(toastStore.update).toHaveBeenCalledWith(
          'toast',
          'success',
          'Saved and pinned to your Desk',
          undefined
        )
      );
      expect(deskAdd).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'at://did:plc:reader/saved/r3' }),
        undefined
      );
    });

    it('knows the page is on the Desk under another of its keys', () => {
      savedUrls.add(url);
      savedRows.set(url, {
        rkey: 'r1',
        url,
        uri: 'at://did:plc:reader/saved/r1',
        itemGuid: 'feed-guid',
      } as never);
      deskRows.set('feed-guid', { key: 'feed-guid', source: 'A feed' });
      open(url);
      item('Pinned to your Desk')!.click();
      expect(deskRemove).toHaveBeenCalledWith('feed-guid');
      expect(deskAdd).not.toHaveBeenCalled();
    });

    it('is not offered for a non-web link', () => {
      open('mailto:someone@example.com', 'Email me');
      expect(item('Pin to your Desk')).toBeUndefined();
    });
  });
});
