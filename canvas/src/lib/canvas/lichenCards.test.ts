import { expect, it, vi } from 'vitest';
import type { ArticleSummary } from '../sources/longform';

const WIKI = 'at://did:plc:a/wiki.lichen.wiki/w';
const [N1, N2, N3] = ['1', '2', '3'].map((k) => `at://did:plc:b/wiki.lichen.note/${k}`);
let notes = [N1, N2, N3];
let edited = '';

vi.mock('../sources/lichen', async (orig) => ({
  ...(await orig<typeof import('../sources/lichen')>()),
  readWiki: async () => ({
    wiki: { uri: WIKI, name: 'W', url: 'https://lichen.wiki/@a/w', noteCount: 3 },
    notes: notes.map((uri) => ({ uri, title: `Note ${uri.slice(-1)}`, url: `https://lichen.wiki/@a/w/${uri.slice(-1)}`, revision: uri === edited ? 'new' : 'old' })),
    partial: false,
  }),
}));

import { collectionMembers, refreshCollection } from './collections.svelte';
import { refLabel } from './label';
import { peekResolved, seed } from './resolve.svelte';

const settle = () => new Promise((r) => setTimeout(r, 0));
const article = (uri: string): ArticleSummary => ({ uri, cid: '', title: 'T', paragraphs: [], blocks: [], words: 0, wiki: { uri: WIKI, name: 'W', revision: 'old' } });

it('lists a wiki without reading its notes, and re-reads the cards of ones edited or gone', async () => {
  expect(collectionMembers(WIKI)).toEqual({ state: 'loading' });
  await settle();
  const m = collectionMembers(WIKI);
  expect(m).toMatchObject({ state: 'ok', uris: [N1, N2, N3] });
  expect(m.state === 'ok' && m.rows?.get(N2)?.title).toBe('Note 2');
  expect(peekResolved(N1)).toBeUndefined();
  expect(refLabel(WIKI)).toMatchObject({ kind: 'lichen', title: 'W' });

  for (const u of notes) seed(u, { type: 'article', article: article(u) });
  expect(refLabel(N1)).toMatchObject({ kind: 'lichen', sub: 'Lichen · W' });
  edited = N2;
  notes = [N1, N2];
  refreshCollection(WIKI);
  await settle();
  expect([N1, N2, N3].map((u) => peekResolved(u)?.state)).toEqual(['ok', undefined, undefined]);
});
