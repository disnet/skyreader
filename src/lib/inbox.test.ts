import { describe, expect, it } from 'vitest';
import { inboxCutoff, inboxItems } from './inbox';
import type { PostSummary } from './sources/bluesky';

const post = (uri: string, createdAt: string, text = 'hi'): PostSummary => ({
  uri,
  cid: 'c',
  url: '',
  text,
  createdAt,
  author: { did: 'did:plc:x', handle: 'x.test' },
  images: [],
});

describe('inboxItems', () => {
  it('mixes every source newest first, by actual time not string order', () => {
    const items = inboxItems({
      highlights: [{ uri: 'at:space/h1', rkey: 'h1', value: { createdAt: '2026-12-16T10:00:00Z', target: { title: 'Essay', selector: { exact: 'a passage' } } } }],
      saves: [{ uri: 'at:space/s1', rkey: 's1', value: { savedAt: '2026-12-15T10:00:00Z', title: 'Saved' } }],
      semble: {
        collections: [],
        loose: [],
        cards: new Map([['at://did:plc:x/network.cosmik.card/1', { uri: 'at://did:plc:x/network.cosmik.card/1', cid: 'c', kind: 'url' as const, title: 'Card', createdAt: '2026-12-16T09:00:00-08:00' }]]),
      },
      likes: [{ likedAt: '2026-12-16T12:00:00Z', post: post('at://did:plc:y/app.bsky.feed.post/1', '2026-01-01T00:00:00Z') }],
      posts: [post('at://did:plc:x/app.bsky.feed.post/2', 'not a date')],
    });
    // 09:00-08:00 is 17:00Z, the newest.
    expect(items.map((i) => i.kind)).toEqual(['card', 'like', 'highlight', 'save', 'post']);
    expect(items[2]).toMatchObject({ title: 'a passage', sub: 'Essay', payload: { kind: 'space', uri: 'at:space/h1' } });
  });

  it('shows a post you liked and wrote once, at its newest', () => {
    const p = post('at://did:plc:x/app.bsky.feed.post/3', '2026-12-01T00:00:00Z');
    const items = inboxItems({ highlights: [], saves: [], semble: null, likes: [{ likedAt: '2026-12-10T00:00:00Z', post: p }], posts: [p] });
    expect(items.map((i) => i.kind)).toEqual(['like']);
  });
});

describe('inboxItems articles', () => {
  it('lists your long-form posts under Articles, marking drafts', () => {
    const article = (uri: string, publishedAt: string, draft?: boolean) => ({
      uri,
      cid: 'c',
      title: 'Essay',
      site: 'My Blog',
      publishedAt,
      paragraphs: [],
      blocks: [],
      words: 0,
      draft,
    });
    const items = inboxItems(
      {
        highlights: [],
        saves: [],
        semble: null,
        likes: [],
        posts: [post('at://did:plc:x/app.bsky.feed.post/1', '2026-12-02T00:00:00Z')],
        articles: [
          article('at://did:plc:x/site.standard.document/1', '2026-12-03T00:00:00Z'),
          article('at://did:plc:x/com.whtwnd.blog.entry/2', '2026-12-01T00:00:00Z', true),
        ],
      },
      'article',
    );
    expect(items.map((i) => [i.kind, i.sub])).toEqual([
      ['article', 'My Blog'],
      ['article', 'Draft · My Blog'],
    ]);
  });
});

describe('inboxCutoff', () => {
  it('stops at the newest of the oldest loaded items among sources with more to load', () => {
    const cut = inboxCutoff([
      { times: ['2026-12-16T00:00:00Z', '2026-12-10T00:00:00Z'], more: true },
      { times: ['2026-12-01T00:00:00Z'], more: true },
      { times: ['2026-12-15T00:00:00Z'], more: false },
    ]);
    expect(cut).toBe(Date.parse('2026-12-10T00:00:00Z'));
    expect(inboxCutoff([{ times: [], more: true }])).toBe(-Infinity);
  });

  it('keeps your own posts under the Posts filter even when you liked them', () => {
    const p = post('at://did:plc:x/app.bsky.feed.post/3', '2026-12-01T00:00:00Z');
    const src = { highlights: [], saves: [], semble: null, likes: [{ likedAt: '2026-12-10T00:00:00Z', post: p }], posts: [p] };
    expect(inboxItems(src, 'post').map((i) => i.kind)).toEqual(['post']);
  });
});

describe('inboxItems with Margin', () => {
  it('adds public Margin highlights, leaving out copies of Skyreader ones', () => {
    const note = (exact: string, createdAt: string) => ({ createdAt, target: { source: 'https://example.com/a', selector: { exact } } });
    const items = inboxItems({
      highlights: [{ uri: 'at:space/h1', rkey: 'h1', value: note('Same passage', '2026-12-16T10:00:00Z') }],
      margin: [
        { uri: 'at://did:plc:x/at.margin.note/1', note: note('same  passage', '2026-12-16T10:00:01Z') },
        { uri: 'at://did:plc:x/at.margin.note/2', note: note('only on Margin', '2026-12-16T11:00:00Z') },
      ],
      saves: [],
      semble: null,
      likes: [],
      posts: [],
    });
    expect(items.map((i) => i.uri)).toEqual(['at://did:plc:x/at.margin.note/2', 'at:space/h1']);
    expect(items[0]).toMatchObject({ kind: 'highlight', sub: 'Margin', payload: { kind: 'record', uri: 'at://did:plc:x/at.margin.note/2' } });
  });
});

describe('inboxItems with Popfeed', () => {
  it('lists reviews and list items, naming the list an item is in', () => {
    const w = (uri: string, kind: 'review' | 'item', at: string) => ({ uri, cid: 'c', kind, title: uri, at, href: '' });
    const items = inboxItems({
      highlights: [],
      saves: [],
      semble: null,
      likes: [],
      posts: [],
      popfeed: {
        reviews: [{ ...w('r1', 'review', '2026-12-02T00:00:00Z'), rating: 8 }],
        lists: [{ uri: 'l1', cid: 'c', name: 'Watchlist', itemUris: ['i1'] }],
        items: new Map([['i1', w('i1', 'item', '2026-12-03T00:00:00Z')]]),
      },
    });
    expect(items.map((i) => [i.uri, i.kind, i.sub])).toEqual([
      ['i1', 'popfeed', 'Watchlist'],
      ['r1', 'popfeed', 'Review · ★★★★☆'],
    ]);
  });
});
