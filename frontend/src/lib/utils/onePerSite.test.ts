import { describe, expect, it } from 'vitest';
import type { Article, CombinedFeedItem, FollowLink, SocialDocument } from '$lib/types';
import { foldOnePerSite } from './onePerSite';

const art = (guid: string, subscriptionId: number): CombinedFeedItem => ({
  type: 'article',
  item: { guid, subscriptionId } as Article,
  date: '',
});
const doc = (recordUri: string, authorDid: string, siteUri: string): CombinedFeedItem => ({
  type: 'document',
  item: { recordUri, authorDid, siteUri } as SocialDocument,
  date: '',
});
const link = (url: string): CombinedFeedItem => ({
  type: 'link',
  item: { url } as FollowLink,
  date: '',
});

describe('foldOnePerSite', () => {
  it("keeps each source's first row in order and counts the rest", () => {
    const { rows, more } = foldOnePerSite([
      art('a1', 1),
      art('b1', 2),
      art('a2', 1),
      art('a3', 1),
      art('c1', 3),
    ]);
    expect(rows.map((r) => (r.item as Article).guid)).toEqual(['a1', 'b1', 'c1']);
    expect(Object.fromEntries(more)).toEqual({ a1: 2 });
  });

  it("folds an author's publications separately", () => {
    const { rows, more } = foldOnePerSite([
      doc('p1', 'did:a', 'at://a/pub/blog'),
      doc('n1', 'did:a', 'at://a/pub/notes'),
      doc('p2', 'did:a', 'at://a/pub/blog'),
    ]);
    expect(rows).toHaveLength(2);
    expect(Object.fromEntries(more)).toEqual({ p1: 1 });
  });

  it('never folds shared links', () => {
    const { rows, more } = foldOnePerSite([link('https://x.test/1'), link('https://x.test/2')]);
    expect(rows).toHaveLength(2);
    expect(more.size).toBe(0);
  });

  it('leaves the subscriptions it is told to alone', () => {
    const { rows, more } = foldOnePerSite([art('l1', 7), art('l2', 7)], new Set([7]));
    expect(rows).toHaveLength(2);
    expect(more.size).toBe(0);
  });
});
