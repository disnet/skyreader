import { describe, it, expect } from 'vitest';
import {
  findFollowing,
  followSiteKey,
  foundSourceFrom,
  pickWebFeed,
  readFoundSource,
  writeFoundSource,
  FOUND_TTL_MS,
  NONE_TTL_MS,
  MAX_ENTRIES,
} from './followSource';
import type { Subscription } from '$lib/types';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, v),
  };
}

function sub(fields: Partial<Subscription>): Subscription {
  return { id: 1, rkey: 'abc', title: 'A source', ...fields } as Subscription;
}

describe('followSiteKey', () => {
  it('keys a page by its host, without www', () => {
    expect(followSiteKey('https://www.Example.com/2026/essay?x=1')).toBe('example.com');
  });

  it('keeps a writer apart on a platform that hosts many', () => {
    expect(followSiteKey('https://medium.com/@ada/some-post')).toBe('medium.com/@ada');
    expect(followSiteKey('https://medium.com/')).toBeNull();
  });

  it('has no key for what is not a web page', () => {
    expect(followSiteKey(null)).toBeNull();
    expect(followSiteKey('')).toBeNull();
    expect(followSiteKey('mailto:a@b.c')).toBeNull();
    expect(followSiteKey('at://did:plc:x/site.standard.document/1')).toBeNull();
    expect(followSiteKey('http://localhost/thing')).toBeNull();
    expect(followSiteKey('not a url')).toBeNull();
  });
});

describe('pickWebFeed', () => {
  it('skips a comments feed and a private-looking feed', () => {
    expect(
      pickWebFeed([
        'https://example.com/post/comments/feed/',
        'https://example.com/feed?token=abcdef0123456789abcdef',
        'https://example.com/feed/',
      ])
    ).toBe('https://example.com/feed/');
  });

  it('offers nothing when nothing is left', () => {
    expect(pickWebFeed([])).toBeNull();
    expect(pickWebFeed(['https://example.com/?feed=comments-rss2'])).toBeNull();
  });
});

describe('foundSourceFrom', () => {
  it('keeps the publication and the first usable feed', () => {
    const found = foundSourceFrom({
      feeds: ['https://example.com/feed'],
      standardSite: {
        did: 'did:plc:ada',
        publicationUri: 'at://did:plc:ada/site.standard.publication/self',
        name: 'Ada Writes',
        url: 'https://example.com',
      },
    });
    expect(found.publication?.name).toBe('Ada Writes');
    expect(found.feedUrl).toBe('https://example.com/feed');
  });

  it('copes with a bare answer', () => {
    expect(foundSourceFrom({ feeds: [] })).toEqual({ publication: null, feedUrl: null });
  });
});

describe('findFollowing', () => {
  it('finds a source on the same site', () => {
    const s = sub({ feedUrl: 'https://example.com/feed', siteUrl: 'https://www.example.com' });
    expect(findFollowing([s], 'example.com')).toBe(s);
  });

  it('finds the feed discovery found, wherever it is hosted', () => {
    const s = sub({ feedUrl: 'https://feeds.feedburner.com/example' });
    expect(findFollowing([s], 'example.com')).toBeUndefined();
    expect(
      findFollowing([s], 'example.com', {
        publication: null,
        feedUrl: 'https://feeds.feedburner.com/example',
      })
    ).toBe(s);
  });

  it('finds the publication discovery found', () => {
    const uri = 'at://did:plc:ada/site.standard.publication/self';
    const s = sub({ feedUrl: uri, sourceType: 'atproto.documents', subjectDid: 'did:plc:ada' });
    expect(
      findFollowing([s], 'ada.blog', {
        publication: { did: 'did:plc:ada', publicationUri: uri, name: 'Ada' },
        feedUrl: null,
      })
    ).toBe(s);
  });

  it("doesn't take one writer on a shared platform for another", () => {
    const s = sub({ siteUrl: 'https://medium.com/@bob' });
    expect(findFollowing([s], 'medium.com/@ada')).toBeUndefined();
  });
});

describe('found-source memory', () => {
  const found = { publication: null, feedUrl: 'https://example.com/feed' };
  const none = { publication: null, feedUrl: null };

  it('remembers a find, and forgets it once stale', () => {
    const storage = memoryStorage();
    writeFoundSource('example.com', found, 1000, storage);
    expect(readFoundSource('example.com', 2000, storage)).toEqual(found);
    expect(readFoundSource('example.com', 1000 + FOUND_TTL_MS + 1, storage)).toBeUndefined();
  });

  it('remembers finding nothing for less long', () => {
    const storage = memoryStorage();
    writeFoundSource('nofeed.example', none, 0, storage);
    expect(readFoundSource('nofeed.example', NONE_TTL_MS - 1, storage)).toEqual(none);
    expect(readFoundSource('nofeed.example', NONE_TTL_MS + 1, storage)).toBeUndefined();
  });

  it('keeps only the newest sites', () => {
    const storage = memoryStorage();
    for (let i = 0; i <= MAX_ENTRIES; i++) writeFoundSource(`s${i}.example`, found, i, storage);
    expect(readFoundSource('s0.example', MAX_ENTRIES, storage)).toBeUndefined();
    expect(readFoundSource(`s${MAX_ENTRIES}.example`, MAX_ENTRIES, storage)).toEqual(found);
  });

  it('survives junk in storage, and no storage at all', () => {
    const storage = memoryStorage();
    storage.setItem('skyreader-follow-source:v1', '[not json');
    expect(readFoundSource('example.com', 0, storage)).toBeUndefined();
    expect(readFoundSource('example.com', 0, undefined)).toBeUndefined();
    expect(() => writeFoundSource('example.com', found, 0, undefined)).not.toThrow();
  });
});
