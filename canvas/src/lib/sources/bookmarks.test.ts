// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inboxItems } from '../inbox';
import { library } from '../library.svelte';
import { libraryEntries } from '../libraryItems';
import { classify } from './backlinks';
import { bookmarkTitle, getBookmark, loadBookmarks, summarizeBookmark, tagCounts } from './bookmarks';

let n = 0;
const uri = (rkey: string, did = 'did:plc:me') => `at://${did}/community.lexicon.bookmarks.bookmark/${rkey}`;
const rec = (value: Record<string, unknown>, rkey = `r${++n}`) => ({ uri: uri(rkey), cid: 'cid', value });

describe('summarizeBookmark', () => {
  it('reads a bare bookmark, as Margin and Skyreader write it', () => {
    const b = summarizeBookmark(rec({ subject: 'https://www.example.com/a/', createdAt: '2026-12-01T00:00:00Z' }));
    expect(b).toMatchObject({ url: 'https://www.example.com/a/', site: 'example.com', tags: [], title: undefined });
    expect(bookmarkTitle(b)).toBe('example.com/a');
  });

  it('takes what kipclip keeps beside it, and only an https picture', () => {
    const about = { title: ' A page ', description: 'About', note: 'Read this', image: 'http://example.com/i.png' };
    expect(summarizeBookmark(rec({ subject: 'https://example.com/' }), about)).toMatchObject({ title: 'A page', description: 'About', note: 'Read this', image: undefined });
    expect(summarizeBookmark(rec({ subject: 'https://example.com/', $enriched: { title: 'Older' } })).title).toBe('Older');
  });

  it('keeps each tag once whatever its case, and survives values of the wrong type', () => {
    expect(summarizeBookmark(rec({ subject: 'https://e.com', tags: ['ToRead', '#toread', 7, ' ', 'atproto'] })).tags).toEqual(['ToRead', 'atproto']);
    expect(summarizeBookmark(rec({ subject: 3, tags: 'x' }))).toMatchObject({ subject: '', url: undefined, tags: [] });
  });

  it('caps how many tags it takes, and how long', () => {
    const tags = summarizeBookmark(rec({ subject: 'https://e.com', tags: ['x'.repeat(65), ...Array.from({ length: 900 }, (_, i) => `t${i}`)] })).tags;
    expect(tags).toHaveLength(50);
    expect(tags[0]).toBe('t0');
  });

  it('gives no link for a subject that is not a web address', () => {
    for (const subject of ['javascript:alert(1)', 'https:evil.example/x', 'at://did:plc:x/app.bsky.feed.post/1', 'words']) {
      const b = summarizeBookmark(rec({ subject }));
      expect(b.url).toBeUndefined();
      expect(bookmarkTitle(b)).toBe(subject);
    }
  });
});

it('counts tags without case, most used first', () => {
  const list = [['b'], ['A', 'b'], ['B']].map((tags) => summarizeBookmark(rec({ subject: 'https://e.com', tags })));
  expect(tagCounts(list)).toEqual([
    { key: 'b', name: 'b', count: 3 },
    { key: 'a', name: 'A', count: 1 },
  ]);
});

it('counts a public bookmark of a page as a backlink to it', () => {
  expect(classify('community.lexicon.bookmarks.bookmark', '.subject')).toEqual({ group: 'bookmark', relation: 'card' });
  expect(classify('community.lexicon.bookmarks.bookmark', '.tags[]')).toBeNull();
});

describe('reading them', () => {
  const did = 'did:plc:reader';
  const bookmark = (rkey: string, createdAt: string) => ({ uri: uri(rkey, did), cid: 'c', value: { subject: `https://e.com/${rkey}`, createdAt } });
  let annotations = 200;
  beforeEach(() => {
    annotations = 200;
    vi.stubGlobal('fetch', async (input: string) => {
      const u = new URL(input);
      if (u.host === 'plc.directory') return Response.json({ service: [{ id: '#atproto_pds', type: '', serviceEndpoint: 'https://pds.example' }] });
      const kipclip = u.searchParams.get('collection') === 'com.kipclip.annotation';
      if (kipclip && annotations !== 200) return new Response('', { status: annotations });
      const note = { uri: `at://${did}/com.kipclip.annotation/one`, cid: 'c', value: { title: 'One' } };
      if (u.pathname.endsWith('getRecord')) return Response.json(kipclip ? note : bookmark('one', '2026-01-01T00:00:00Z'));
      return Response.json({ records: kipclip ? [note] : [bookmark('one', '2026-01-01T00:00:00Z'), bookmark('two', '2026-02-01T00:00:00Z')] });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists them newest first, each with its annotation by record key', async () => {
    expect((await loadBookmarks(did)).map(bookmarkTitle)).toEqual(['e.com/two', 'One']);
    expect((await getBookmark(uri('one', did))).title).toBe('One');
  });

  it('still lists them when the annotations can’t be read', async () => {
    annotations = 500;
    expect((await loadBookmarks(did)).map(bookmarkTitle)).toEqual(['e.com/two', 'e.com/one']);
    expect((await getBookmark(uri('one', did))).title).toBeUndefined();
  });
});

describe('a page kept in several places', () => {
  const page = 'https://example.com/a';
  const save = { uri: 'at:space/s1', rkey: 's1', value: { savedAt: '2026-12-15T10:00:00Z', title: 'Saved', url: page } };
  const cardUri = 'at://did:plc:me/network.cosmik.card/1';
  const semble = { collections: [], loose: [], cards: new Map([[cardUri, { uri: cardUri, cid: 'c', kind: 'url' as const, url: page, title: 'Card' }]]) };
  const marks = () => [
    summarizeBookmark(rec({ subject: `${page}/?utm_source=x`, createdAt: '2026-12-20T00:00:00Z', tags: ['toread'] }, 'b1')),
    summarizeBookmark(rec({ subject: page, createdAt: '2026-12-10T00:00:00Z' }, 'b2')),
    summarizeBookmark(rec({ subject: 'https://example.com/other', createdAt: '2026-12-01T00:00:00Z' }, 'b3')),
  ];
  const base = { highlights: [], likes: [], posts: [] };

  it('shows once in the inbox: as the save, else the card, else the newest bookmark', () => {
    const show = (saves: (typeof save)[], s: typeof semble | null) => inboxItems({ ...base, saves, semble: s, bookmarks: marks() });
    const both = show([save], semble);
    expect(both.map((i) => i.kind)).toEqual(['save', 'bookmark']);
    expect(both[0]).toMatchObject({ at: '2026-12-20T00:00:00Z', sub: 'also on Semble · also bookmarked', also: [cardUri, uri('b1'), uri('b2')] });
    // A search still finds the save by the bookmark's tag.
    expect(both[0].terms).toContain('#toread');
    expect(show([], semble).map((i) => [i.kind, i.sub])).toEqual([['card', 'also bookmarked'], ['bookmark', 'example.com']]);
    expect(show([], null).map((i) => i.uri)).toEqual([uri('b1'), uri('b3')]);
    // Asked for by name, they're all there but the copy.
    expect(inboxItems({ ...base, saves: [save], semble, bookmarks: marks() }, 'bookmark').map((i) => i.uri)).toEqual([uri('b1'), uri('b3')]);
  });

  it('shows once in search, which its tags still find', () => {
    library.saves = [save];
    library.semble = semble;
    library.bookmarks = marks();
    const all = libraryEntries();
    expect(all.map((e) => e.uri)).toEqual([save.uri, uri('b3')]);
    expect(all[0].also).toEqual([cardUri, uri('b1'), uri('b2')]);
    expect(all[0].terms).toContain('#toread');
    library.saves = [];
    expect(libraryEntries().map((e) => e.uri)).toEqual([cardUri, uri('b3')]);
    library.semble = null;
    expect(libraryEntries().map((e) => e.uri)).toEqual([uri('b1'), uri('b3')]);
    library.bookmarks = null;
  });
});
