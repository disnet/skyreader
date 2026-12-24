import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import Fixture from './ConnectToPreviousClosing.fixture.svelte';

let instance: ReturnType<typeof mount> | null = null;

afterEach(() => {
  if (instance) unmount(instance);
  instance = null;
  document.body.innerHTML = '';
});

describe('ConnectToPrevious', () => {
  it('goes away quietly when the article closes as its reads change', () => {
    const state = new SvelteMap([['closing', false]]);
    instance = mount(Fixture, {
      target: document.body,
      props: {
        get closing() {
          return state.get('closing')!;
        },
      },
    });
    flushSync();
    expect(document.querySelectorAll('.read-card')).toHaveLength(1);

    state.set('closing', true);
    flushSync();
    expect(document.querySelector('.connect-previous')).toBeNull();
    expect(document.querySelector('article')).toBeNull();
  });
});
