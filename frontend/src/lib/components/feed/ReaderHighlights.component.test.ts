// Mounted component test (jsdom) — see the "component" project in vitest.config.ts.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync, tick } from 'svelte';
import { SvelteSet } from 'svelte/reactivity';
import ReaderHighlights from './ReaderHighlights.svelte';
import type { Highlight } from '$lib/types';

const mounted: Record<string, unknown>[] = [];

const highlight = (id: string) =>
  ({
    id,
    selector: { type: 'TextQuoteSelector', exact: `passage ${id}` },
    createdAt: 0,
  }) as Highlight;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function render(props: {
  onpublic?: (ids: string[]) => Promise<unknown>;
  onprivate?: (ids: string[]) => Promise<unknown>;
  pub: SvelteSet<string>;
}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const component = mount(ReaderHighlights, {
    target,
    props: {
      highlights: [highlight('a'), highlight('b')],
      oncopy: () => {},
      onremove: () => {},
      isPublic: (h: Highlight) => props.pub.has(h.id),
      onpublic: props.onpublic,
      onprivate: props.onprivate,
    },
  });
  flushSync();
  mounted.push(component);
  return [...target.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
}

async function settle() {
  await tick();
  await Promise.resolve();
  flushSync();
}

describe('ReaderHighlights Public switch', () => {
  afterEach(() => {
    for (const component of mounted.splice(0)) unmount(component);
    document.body.innerHTML = '';
  });

  it('shows the choice while publishing, then the published state', async () => {
    const pub = new SvelteSet<string>();
    const call = deferred();
    const asked: string[][] = [];
    const [a] = render({
      pub,
      onpublic: async (ids) => {
        asked.push(ids);
        await call.promise;
        ids.forEach((id) => pub.add(id));
      },
      onprivate: async () => {},
    });
    a.click();
    flushSync();
    expect(asked).toEqual([['a']]);
    expect(a.checked).toBe(true);
    expect(a.title).toMatch(/^Public on Margin/);
    call.resolve();
    await settle();
    expect(a.checked).toBe(true);
  });

  it('falls back when the change does not happen', async () => {
    const pub = new SvelteSet<string>();
    const call = deferred();
    const [, b] = render({
      pub,
      onpublic: () => call.promise,
      onprivate: async () => {},
    });
    b.click();
    flushSync();
    expect(b.checked).toBe(true);
    call.resolve();
    await settle();
    expect(b.checked).toBe(false);
  });

  it('follows a change made elsewhere, such as Undo or a bulk action', () => {
    const pub = new SvelteSet<string>();
    const [a] = render({ pub, onpublic: async () => {}, onprivate: async () => {} });
    expect(a.checked).toBe(false);
    pub.add('a');
    flushSync();
    expect(a.checked).toBe(true);
  });

  it('says why it cannot be turned on without a web link', () => {
    const pub = new SvelteSet<string>();
    const [a] = render({ pub, onprivate: async () => {} });
    expect(a.disabled).toBe(true);
    expect(a.title).toMatch(/web link/);
  });
});
