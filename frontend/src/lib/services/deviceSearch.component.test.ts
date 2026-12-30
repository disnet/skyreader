import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight, SavedItem } from '$lib/types';

const state = vi.hoisted(() => ({
  saves: [] as unknown[],
  highlights: [] as unknown[],
  articles: [] as unknown[],
  texts: {} as Record<string, string>,
}));

vi.mock('$lib/services/db', () => ({
  db: { saved: { get: async (rkey: string) => ({ content: state.texts[rkey] }) } },
}));
vi.mock('$lib/stores/saves.svelte', () => ({
  savesStore: {
    get articles() {
      return state.saves;
    },
  },
}));
vi.mock('$lib/stores/itemLabels.svelte', () => ({
  itemLabelsStore: {
    get allHighlights() {
      return state.highlights;
    },
  },
}));
vi.mock('$lib/stores/articles.svelte', () => ({
  articlesStore: {
    get allArticles() {
      return state.articles;
    },
  },
}));
vi.mock('$lib/stores/social.svelte', () => ({ socialStore: { documents: [] } }));
vi.mock('$lib/stores/subscriptions.svelte', () => ({ subscriptionsStore: { subscriptions: [] } }));
vi.mock('$lib/stores/feedView.svelte', () => ({
  searchHaystack: ({ item }: { item: SavedItem }) => `${item.title} ${item.domain}`.toLowerCase(),
}));
vi.mock('$lib/stores/savedSearch.svelte', () => ({
  savedSearchStore: {
    matchBodies: async (terms: string[]) =>
      new Map(
        Object.entries(state.texts).map(([key, text]) => [
          key,
          new Set(terms.filter((t) => text.toLowerCase().includes(t))),
        ])
      ),
  },
}));

import { deviceTerms, searchDevice } from './deviceSearch';

const save = (rkey: string, title: string, more: Partial<SavedItem> = {}) =>
  ({
    rkey,
    title,
    url: `https://a.example/${rkey}`,
    domain: 'a.example',
    savedAt: 1,
    ...more,
  }) as unknown;
const mark = (
  itemKey: string,
  exact: string,
  more: Partial<Highlight> = {},
  itemType = 'saved'
) => ({
  itemKey,
  itemType,
  highlight: { id: exact, selector: { exact }, createdAt: 5, ...more },
});
const search = async (query: string, kind: 'saved' | 'highlighted' | null = null, limit = 20) =>
  (await searchDevice(query, kind, limit, () => false))!;
const titles = async (...args: Parameters<typeof search>) =>
  (await search(...args)).results.map((r) => r.title);

describe('searchDevice', () => {
  beforeEach(() => {
    state.saves = [save('tides', 'How Tides Work'), save('bread', 'Bread &amp; Salt')];
    state.highlights = [
      mark('tides', 'The moon pulls', { note: 'Ask about estuaries', tags: ['sea'] }),
      mark('tides', 'It glows'),
    ];
    state.articles = [];
    state.texts = { tides: 'A phosphorescent sea', bread: 'Flour and the moon' };
  });

  it('finds words wherever in a piece each of them is', async () => {
    for (const query of ['tides estuaries', 'phosphorescent estuaries', 'estuaries glows', 'sea']) {
      expect(await titles(query)).toEqual(['How Tides Work']);
    }
    expect(await titles('tides flour')).toEqual([]);
  });

  it('shows the passage, or where the word is in the text, and titles as they read', async () => {
    const { results } = await search('moon');
    expect(results.map((r) => r.title)).toEqual(['How Tides Work', 'Bread & Salt']);
    expect(results.map((r) => r.snippet.find((s) => s.match)?.text)).toEqual(['moon', 'moon']);
    expect(results[0].snippet.map((s) => s.text).join('')).toBe(
      'The moon pulls · Ask about estuaries'
    );
  });

  it('knows a saved feed article as a save, whatever its highlight is filed under', async () => {
    state.saves = [save('r1', 'From a feed', { itemGuid: 'guid-1' })];
    state.articles = [{ guid: 'guid-1', title: 'From a feed', url: 'https://a.example/r1' }];
    state.highlights = [mark('guid-1', 'xylophone', {}, 'article')];
    expect(await titles('xylophone', 'saved')).toEqual(['From a feed']);
    expect((await search('xylophone')).total).toBe(1);
  });

  it('finds what was marked and never saved, but not under Saved', async () => {
    state.articles = [{ guid: 'g2', title: 'Only marked', url: 'https://b.example/2' }];
    state.highlights = [mark('g2', 'a lone passage', {}, 'article')];
    expect(await titles('lone', 'highlighted')).toEqual(['Only marked']);
    expect(await titles('lone', 'saved')).toEqual([]);
    expect(await titles('bread', 'highlighted')).toEqual([]);
  });

  it('takes the signs full search has', async () => {
    expect(deviceTerms('"moon pulls" phos* -bread')).toEqual({
      terms: ['moon', 'pulls', 'phos'],
      without: ['bread'],
    });
    expect(await titles('moon -flour')).toEqual(['How Tides Work']);
    expect(await titles('-flour')).toEqual([]);
  });

  it('counts all of them and returns as many as asked, and nothing once stale', async () => {
    const found = await search('moon', null, 1);
    expect([found.results.length, found.total]).toEqual([1, 2]);
    expect(await searchDevice('moon', null, 1, () => true)).toBeNull();
  });
});
