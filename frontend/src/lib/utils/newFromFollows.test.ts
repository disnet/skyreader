import { describe, expect, it } from 'vitest';
import type { Article, SocialDocument, Subscription } from '$lib/types';
import { pickNewFromFollows } from './newFromFollows';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function sub(id: number, extra: Partial<Subscription> = {}): Subscription {
  return {
    id,
    rkey: `rkey${id}`,
    feedUrl: `https://site${id}.test/feed`,
    title: `Site ${id}`,
    tags: [],
    createdAt: ago(100),
    localUpdatedAt: 0,
    ...extra,
  };
}

function article(guid: string, subscriptionId: number, publishedAt: string): Article {
  return {
    subscriptionId,
    guid,
    url: `https://site${subscriptionId}.test/${guid}`,
    title: guid,
    publishedAt,
    fetchedAt: 0,
  } as Article;
}

function doc(recordUri: string, authorDid: string, siteUri: string, publishedAt: string) {
  return {
    recordUri,
    authorDid,
    siteUri,
    title: recordUri,
    publishedAt,
    createdAt: publishedAt,
  } as SocialDocument;
}

const base = {
  documents: [] as SocialDocument[],
  isArticleRead: () => false,
  isDocumentRead: () => false,
  now: NOW,
};

describe('pickNewFromFollows', () => {
  it('takes the newest unread post per source, newest first', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1), sub(2)],
      articles: [article('a-old', 1, ago(3)), article('a-new', 1, ago(1)), article('b', 2, ago(2))],
    });
    expect(picks.map((p) => p.key)).toEqual(['a-new', 'b']);
  });

  it('skips read posts, falling back to that source’s next unread', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1)],
      articles: [article('newest', 1, ago(1)), article('older', 1, ago(2))],
      isArticleRead: (guid) => guid === 'newest',
    });
    expect(picks.map((p) => p.key)).toEqual(['older']);
  });

  it('keeps a post opened this session in place, even once read', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1)],
      articles: [article('opened', 1, ago(1)), article('older', 1, ago(2))],
      isArticleRead: (guid) => guid === 'opened',
      keep: new Set(['opened']),
    });
    expect(picks.map((p) => p.key)).toEqual(['opened']);
  });

  it('drops posts older than the window, undated ones and future-dated ones', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1), sub(2), sub(3)],
      articles: [
        article('stale', 1, ago(8)),
        article('undated', 2, ''),
        article('future', 3, new Date(NOW + DAY).toISOString()),
      ],
    });
    expect(picks).toEqual([]);
  });

  it('leaves out the reader’s own Bluesky likes and items with no subscription', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1, { feedUrl: 'bsky-likes:did:plc:me' })],
      articles: [article('liked', 1, ago(1)), article('orphan', 9, ago(1))],
    });
    expect(picks).toEqual([]);
  });

  it('shows a post once when two subscriptions carry it', () => {
    // The same site followed at two addresses: each feed delivers the post.
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1), sub(2), sub(3)],
      articles: [
        article('shared', 1, ago(1)),
        article('shared', 2, ago(1)),
        article('other', 3, ago(2)),
      ],
    });
    expect(picks.map((p) => p.key)).toEqual(['shared', 'other']);
    // The first subscription in the reader's list keeps it, whatever order the posts arrived in.
    expect(picks[0].sub.rkey).toBe('rkey1');
  });

  it('lets the subscription that lost a shared post fall back to its next one', () => {
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [sub(1), sub(2)],
      articles: [
        article('shared', 2, ago(1)),
        article('shared', 1, ago(1)),
        article('only-in-2', 2, ago(2)),
      ],
    });
    expect(picks.map((p) => [p.key, p.sub.rkey])).toEqual([
      ['shared', 'rkey1'],
      ['only-in-2', 'rkey2'],
    ]);
  });

  it('caps the lane', () => {
    const subs = Array.from({ length: 10 }, (_, i) => sub(i + 1));
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: subs,
      articles: subs.map((s, i) => article(`a${i}`, s.id!, ago(i / 10))),
      cap: 4,
    });
    expect(picks).toHaveLength(4);
  });

  it('matches Atmosphere posts to their publication, else to the author', () => {
    const pub = sub(5, {
      sourceType: 'atproto.documents',
      subjectDid: 'did:plc:alice',
      feedUrl: 'at://did:plc:alice/site.standard.publication/blog',
    });
    const author = sub(6, {
      sourceType: 'atproto.documents',
      subjectDid: 'did:plc:bob',
      feedUrl: undefined,
    });
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [pub, author],
      articles: [],
      documents: [
        doc(
          'at://alice/1',
          'did:plc:alice',
          'at://did:plc:alice/site.standard.publication/blog',
          ago(1)
        ),
        doc(
          'at://alice/other',
          'did:plc:alice',
          'at://did:plc:alice/site.standard.publication/notes',
          ago(0.5)
        ),
        doc('at://bob/1', 'did:plc:bob', 'at://did:plc:bob/site.standard.publication/x', ago(2)),
        doc('at://carol/1', 'did:plc:carol', 'at://carol', ago(1)),
      ],
    });
    expect(picks.map((p) => [p.key, p.sub.rkey])).toEqual([
      ['at://alice/1', 'rkey5'],
      ['at://bob/1', 'rkey6'],
    ]);
  });

  it('honours hidden content labels on Atmosphere posts', () => {
    const author = sub(6, {
      sourceType: 'atproto.documents',
      subjectDid: 'did:plc:bob',
      feedUrl: undefined,
    });
    const picks = pickNewFromFollows({
      ...base,
      subscriptions: [author],
      articles: [],
      documents: [doc('at://bob/1', 'did:plc:bob', 'at://x', ago(1))],
      isDocumentShown: () => false,
    });
    expect(picks).toEqual([]);
  });
});
