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
  FAILED_TTL_MS,
  MAX_ENTRIES,
  isPageKey,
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

  it('keys a page on a host shared by everyone by the page itself', () => {
    const a = followSiteKey('https://www.youtube.com/watch?v=one');
    const b = followSiteKey('https://www.youtube.com/watch?v=two');
    expect(a).not.toBe(b);
    expect(isPageKey(a!)).toBe(true);
    expect(isPageKey(followSiteKey('https://substack.com/home/post/p-123')!)).toBe(true);
    expect(isPageKey(followSiteKey('https://medium.com/p/abc123')!)).toBe(true);
    expect(isPageKey(followSiteKey('https://example.com/a')!)).toBe(false);
  });

  it('never groups links that only pass through: shorteners and newsletter click tracking', () => {
    for (const url of [
      'https://link.mail.beehiiv.com/ss/c/u001.abc/4uh/xyz',
      'https://elink835.www.garbageday.email/ss/c/u001.Qr6/4uh/a3R',
      'https://email.mg1.substack.com/c/eJxVkM1',
      'https://click.convertkit-mail2.com/abc/def',
      'https://example.us5.list-manage.com/track/click?u=1&id=2',
      'https://abc.r.us-east-1.awstrack.me/L0/https:%2F%2Fexample.com/1/2',
      'https://news.example.com/CL0/https:%2F%2Fexample.com%2Fpost/1/abc',
      'https://substack.com/redirect/2/eyJlIjoiaHR0cHM6',
      'https://substack.com/app-link/post?publication_id=1&post_id=2',
      'https://substack.com/profile/12345-ada',
      'https://t.co/AbC123',
      'https://bit.ly/3xyz',
      'https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com',
      'https://www.google.com/url?q=https://example.com/a',
      'https://urldefense.com/v3/__https://example.com__;!!abc',
      'https://example.createsend1.com/t/d-l-abc/',
      'https://cl.exct.net/?qs=abc',
      'https://click.example.com/abc',
    ]) {
      expect(isPageKey(followSiteKey(url)!), url).toBe(true);
    }
    expect(followSiteKey('https://link.mail.beehiiv.com/ss/c/one')).not.toBe(
      followSiteKey('https://link.mail.beehiiv.com/ss/c/two')
    );
    // A publication on beehiiv itself is a site.
    expect(followSiteKey('https://ada.beehiiv.com/p/a-post')).toBe('ada.beehiiv.com');
    expect(followSiteKey('https://blog.example.com/a')).toBe('blog.example.com');
    // Real sites whose first label looks like tracking: a country suffix, or a
    // plain name on a three-label host.
    for (const [url, key] of [
      ['https://mg.co.za/politics/a-story/', 'mg.co.za'],
      ['https://link.springer.com/article/10.1007/x', 'link.springer.com'],
      ['https://e.vnexpress.net/news/a', 'e.vnexpress.net'],
      ['https://links.substack.com/p/roundup', 'links.substack.com'],
      ['https://t.substack.com/p/x', 't.substack.com'],
    ]) {
      expect(followSiteKey(url), url).toBe(key);
    }
  });

  it('reads a Substack share link as the publication it names', () => {
    expect(
      followSiteKey('https://open.substack.com/pub/sentinelteam/p/consider-cyberarmageddon?r=qos5')
    ).toBe('sentinelteam.substack.com');
    expect(isPageKey(followSiteKey('https://open.substack.com/home')!)).toBe(true);
    expect(followSiteKey('https://substack.com/@ada/note/c-1')).toBe('substack.com/@ada');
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

  it('matches the found feed however its scheme or host is spelled', () => {
    const s = sub({ feedUrl: 'http://Feeds.Example.net/blog' });
    expect(
      findFollowing([s], 'example.com', {
        publication: null,
        feedUrl: 'https://feeds.example.net/blog',
      })
    ).toBe(s);
  });

  it("doesn't take one channel on a shared host for the host", () => {
    const s = sub({
      feedUrl: 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1',
      siteUrl: 'https://www.youtube.com/channel/UC1',
    });
    expect(findFollowing([s], followSiteKey('https://www.youtube.com/watch?v=x')!)).toBeUndefined();
    const bsky = sub({ feedUrl: 'https://bsky.app/profile/did:plc:alice/rss' });
    expect(
      findFollowing([bsky], followSiteKey('https://bsky.app/profile/bob.com/post/1')!)
    ).toBeUndefined();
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

  it('remembers a failed lookup for a few hours', () => {
    const storage = memoryStorage();
    writeFoundSource('blocked.example', 'failed', 0, storage);
    expect(readFoundSource('blocked.example', FAILED_TTL_MS - 1, storage)).toEqual(none);
    expect(readFoundSource('blocked.example', FAILED_TTL_MS + 1, storage)).toBeUndefined();
  });

  it('drops a junk entry rather than failing on it', () => {
    const storage = memoryStorage();
    storage.setItem('skyreader-follow-source:v1', JSON.stringify({ 'bad.example': null }));
    for (let i = 0; i <= MAX_ENTRIES; i++) writeFoundSource(`s${i}.example`, found, i, storage);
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
