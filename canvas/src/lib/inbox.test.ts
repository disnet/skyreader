import { describe, expect, it } from 'vitest';
import { inboxCutoff, inboxItems } from './inbox';
import type { PostSummary } from './sources/bluesky';
import { copiesByUrl } from './sources/semble';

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

describe('inboxItems with kinds hidden', () => {
  it('leaves out the hidden kinds, but not when one is asked for by name', () => {
    const own = post('at://did:plc:x/app.bsky.feed.post/3', '2026-12-01T00:00:00Z');
    const other = post('at://did:plc:y/app.bsky.feed.post/4', '2026-12-02T00:00:00Z');
    const likes = [own, other].map((p) => ({ likedAt: '2026-12-10T00:00:00Z', post: p }));
    const src = { highlights: [], saves: [], semble: null, likes, posts: [own] };
    // Your own post stays, as a post, though you also liked it.
    expect(inboxItems(src, 'all', ['like']).map((i) => [i.kind, i.uri])).toEqual([['post', own.uri]]);
    expect(inboxItems(src, 'like', ['like']).map((i) => i.kind)).toEqual(['like', 'like']);
  });

  it('treats a page that is a save and a Semble card as the save, whichever is hidden', () => {
    const uri = 'at://did:plc:x/network.cosmik.card/1';
    const card = { uri, cid: 'c', kind: 'url' as const, url: 'https://example.com/a', title: 'Card' };
    const src = {
      highlights: [],
      saves: [{ uri: 'at:space/s1', rkey: 's1', value: { savedAt: '2026-12-15T10:00:00Z', title: 'Saved', url: 'https://example.com/a' } }],
      semble: { collections: [], loose: [], cards: new Map([[uri, card]]) },
      likes: [],
      posts: [],
    };
    expect(inboxItems(src, 'all', ['save'])).toEqual([]);
    // Still known as the card too, so it counts as placed when the card is on the canvas.
    expect(inboxItems(src, 'all', ['card'])).toMatchObject([{ kind: 'save', also: [uri] }]);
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

describe('inboxItems with one page in several places', () => {
  const card = (n: string, url: string, createdAt: string) => ({ uri: `at://did:plc:x/network.cosmik.card/${n}`, cid: 'c', kind: 'url' as const, url, title: 'Essay', site: 'example.com', createdAt });
  const cards = [card('1', 'https://example.com/essay', '2026-12-01T00:00:00Z'), card('2', 'https://example.com/essay/', '2026-12-05T00:00:00Z'), card('3', 'https://other.com/', '2026-12-02T00:00:00Z')];
  const semble = {
    collections: [
      { uri: 'at://did:plc:x/network.cosmik.collection/a', cid: 'c', name: 'A', cardUris: [cards[0].uri] },
      { uri: 'at://did:plc:x/network.cosmik.collection/b', cid: 'c', name: 'B', cardUris: [cards[1].uri, cards[2].uri] },
    ],
    loose: [],
    cards: new Map(cards.map((c) => [c.uri, c])),
    copies: copiesByUrl(cards),
  };

  it('shows a Semble card that is in several collections once', () => {
    const items = inboxItems({ highlights: [], saves: [], semble, likes: [], posts: [] });
    // Dated by its newest copy: putting it in collection B counts as capturing it again.
    expect(items.map((i) => i.uri)).toEqual([cards[0].uri, cards[2].uri]);
    expect(items[0]).toMatchObject({ at: '2026-12-05T00:00:00Z', sub: 'example.com · in 2 collections', also: [cards[1].uri] });
  });

  it('folds the cards of a page you saved in Skyreader into the save', () => {
    const save = { uri: 'at:space/s1', rkey: 's1', value: { savedAt: '2026-12-03T00:00:00Z', title: 'Essay', url: 'https://www.example.com/essay?utm_source=rss', domain: 'example.com' } };
    const items = inboxItems({ highlights: [], saves: [save], semble, likes: [], posts: [] });
    expect(items.map((i) => i.kind)).toEqual(['save', 'card']);
    expect(items[0]).toMatchObject({ uri: 'at:space/s1', at: '2026-12-05T00:00:00Z', sub: 'example.com · also on Semble', also: [cards[0].uri, cards[1].uri] });
    // Asked for Semble cards alone, the card is still there.
    expect(inboxItems({ highlights: [], saves: [save], semble, likes: [], posts: [] }, 'card').map((i) => i.uri)).toEqual([cards[0].uri, cards[2].uri]);
  });

  it('keeps two saves of one page apart', () => {
    const save = (rkey: string) => ({ uri: `at:space/${rkey}`, rkey, value: { savedAt: '2026-12-03T00:00:00Z', url: 'https://example.com/essay' } });
    const items = inboxItems({ highlights: [], saves: [save('s1'), save('s2')], semble: null, likes: [], posts: [] });
    expect(items.map((i) => i.uri)).toEqual(['at:space/s1', 'at:space/s2']);
  });
});
