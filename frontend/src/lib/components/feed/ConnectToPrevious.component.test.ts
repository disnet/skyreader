import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { recentReadsStore } from '$lib/stores/recentReads.svelte';
import SectionFixture from './ConnectToPreviousClosing.fixture.svelte';
import ReaderFixture from './ReaderDiscussionClosing.fixture.svelte';

vi.mock('$lib/stores/auth.svelte', () => ({
  auth: { isAuthenticated: true, user: { did: 'did:plc:me', handle: 'me.test' } },
}));
// Counts its queue in IndexedDB on import, which jsdom doesn't have.
vi.mock('$lib/stores/sync.svelte', () => ({ syncStore: { isOnline: true } }));
vi.mock('$lib/utils/openInReader', () => ({ openKeyInReader: vi.fn() }));

let instance: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (instance) unmount(instance);
  instance = null;
  document.body.innerHTML = '';
});

/** Mounts a fixture open, checks the section is there, then closes it. */
function openThenClose(fixture: Component<any>, props: Record<string, unknown> = {}) {
  const state = new SvelteMap([['closing', false]]);
  instance = mount(fixture, {
    target: document.body,
    props: {
      ...props,
      get closing() {
        return state.get('closing')!;
      },
    },
  });
  flushSync();
  expect(document.querySelectorAll('.read-card')).toHaveLength(1);

  state.set('closing', true);
  flushSync();
}

describe('ConnectToPrevious', () => {
  it('goes away quietly when the article closes as its reads change', () => {
    openThenClose(SectionFixture);
    expect(document.querySelector('.connect-previous')).toBeNull();
    expect(document.querySelector('article')).toBeNull();
  });

  it('goes away quietly when the full reader closes as its reads change', () => {
    recentReadsStore.record('https://a.example/', 'A');
    const item = {
      type: 'article',
      key: 'g1',
      item: {
        guid: 'g1',
        subscriptionId: 1,
        url: 'https://open.example/',
        title: 'Open',
        publishedAt: '2026-12-01T00:00:00Z',
      },
    } as unknown as FeedDisplayItem;
    openThenClose(ReaderFixture, { item });
    expect(document.querySelector('.connect-previous')).toBeNull();
  });
});
