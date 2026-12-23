import { describe, expect, it } from 'vitest';
import { atUriCandidates, embeddedAtUri, isLinkLike, normalizeLink } from './fromUrl';

describe('atUriCandidates', () => {
  it('passes an at:// URI through', () => {
    expect(atUriCandidates(' at://did:plc:abc/app.bsky.feed.post/3k ')).toEqual(['at://did:plc:abc/app.bsky.feed.post/3k']);
  });

  it('reads Bluesky posts, feeds, lists and starter packs', () => {
    expect(atUriCandidates('https://bsky.app/profile/alice.test/post/3abc?x=1')).toEqual(['at://alice.test/app.bsky.feed.post/3abc']);
    expect(atUriCandidates('https://bsky.app/profile/did:plc:abc/feed/hot')).toEqual(['at://did:plc:abc/app.bsky.feed.generator/hot']);
    expect(atUriCandidates('https://bsky.app/profile/alice.test/lists/3l')).toEqual(['at://alice.test/app.bsky.graph.list/3l']);
    expect(atUriCandidates('https://bsky.app/starter-pack/alice.test/3s')).toEqual(['at://alice.test/app.bsky.graph.starterpack/3s']);
    expect(atUriCandidates('https://deer.social/profile/alice.test/post/3abc')).toEqual(['at://alice.test/app.bsky.feed.post/3abc']);
  });

  it('finds an at:// URI written into the link, encoded or not', () => {
    expect(atUriCandidates('https://pdsls.dev/at://did:plc:abc/sh.tangled.repo/epsilon')).toEqual(['at://did:plc:abc/sh.tangled.repo/epsilon']);
    expect(
      atUriCandidates('https://popfeed.social/review/at%3A%2F%2Fdid%3Aplc%3Aabc%2Fsocial.popfeed.feed.review%2F3r'),
    ).toEqual(['at://did:plc:abc/social.popfeed.feed.review/3r']);
  });

  it('reads WhiteWind, Tangled and Smoke Signal links', () => {
    expect(atUriCandidates('https://whtwnd.com/alice.test/3w')).toEqual(['at://alice.test/com.whtwnd.blog.entry/3w']);
    expect(atUriCandidates('https://whtwnd.com/alice.test/entries/Hello?rkey=3w')).toEqual(['at://alice.test/com.whtwnd.blog.entry/3w']);
    expect(atUriCandidates('https://tangled.org/@alice.test/epsilon')).toEqual([
      'at://alice.test/org.tangled.repo.declaration/epsilon',
      'at://alice.test/sh.tangled.repo/epsilon',
    ]);
    expect(atUriCandidates('https://smokesignal.events/did:plc:abc/3e')).toEqual(['at://did:plc:abc/community.lexicon.calendar.event/3e']);
    expect(atUriCandidates('https://skyboard.dev/board/did:plc:abc/3m')).toEqual(['at://did:plc:abc/dev.skyboard.board/3m']);
  });

  it('leaves other pages alone', () => {
    expect(atUriCandidates('https://example.com/a/b')).toEqual([]);
    // Another site's link that merely mentions a record isn't that record.
    expect(atUriCandidates('https://example.com/?next=at://did:plc:x/app.bsky.feed.post/abc')).toEqual([]);
    // A Tangled issue or file page isn't the repo.
    expect(atUriCandidates('https://tangled.org/@alice.test/epsilon/issues/3')).toEqual([]);
    expect(atUriCandidates('https://whtwnd.com/about/team')).toEqual([]);
    expect(atUriCandidates('not a link')).toEqual([]);
    expect(atUriCandidates('ftp://example.com/x')).toEqual([]);
  });
});

describe('embeddedAtUri', () => {
  it('stops at the record key', () => {
    expect(embeddedAtUri('https://x.test/?u=at://did:plc:a/app.bsky.feed.post/3k&v=2')).toBe('at://did:plc:a/app.bsky.feed.post/3k');
  });
  it('survives a bad escape', () => {
    expect(embeddedAtUri('https://x.test/at%3A%E0%A4%A')).toBeNull();
  });
});

describe('isLinkLike', () => {
  it('accepts web links and at:// URIs, not prose', () => {
    expect(isLinkLike('https://example.com')).toBe(true);
    expect(isLinkLike('at://did:plc:a/app.bsky.feed.post/3k')).toBe(true);
    expect(isLinkLike('see https://example.com')).toBe(false);
    expect(isLinkLike('javascript:alert(1)')).toBe(false);
    expect(isLinkLike('')).toBe(false);
  });

  it('takes a bare address only when it plainly is one', () => {
    for (const s of ['www.example.com', 'example.com/page', 'example.com?q=1', 'example.com:8080', 'bsky.app/profile/a.test/post/3k']) {
      expect(isLinkLike(s), s).toBe(true);
    }
    for (const s of ['example.com', 'README.md', 'Node.js', 'console.log', 'Mr.Smith']) {
      expect(isLinkLike(s), s).toBe(false);
    }
  });
});

describe('normalizeLink', () => {
  it('assumes https for a bare address', () => {
    expect(normalizeLink('example.com')).toBe('https://example.com/');
    expect(normalizeLink(' www.example.com/a/b?c=1#d ')).toBe('https://www.example.com/a/b?c=1#d');
    expect(normalizeLink('bsky.app/profile/alice.test/post/3abc')).toBe('https://bsky.app/profile/alice.test/post/3abc');
    expect(normalizeLink('//example.com/x')).toBe('https://example.com/x');
    expect(normalizeLink('example.com:8080/x')).toBe('https://example.com:8080/x');
    expect(normalizeLink('<example.com>')).toBe('https://example.com/');
  });

  it('keeps an explicit scheme and at:// URIs as they are', () => {
    expect(normalizeLink('http://example.com/a')).toBe('http://example.com/a');
    expect(normalizeLink('HTTPS://Example.com/A')).toBe('HTTPS://Example.com/A');
    expect(normalizeLink('<https://example.com/a>')).toBe('https://example.com/a');
    expect(normalizeLink('at://did:plc:a/app.bsky.feed.post/3k')).toBe('at://did:plc:a/app.bsky.feed.post/3k');
  });

  it('turns down what only looks a bit like an address', () => {
    for (const s of ['e.g.', 'i.e.', '3.14', '1.2.3.4', 'localhost', 'hello', 'a@b.com', '@alice', '@3.14', 'DID:PLC:EWVI7NXZYOUN6ZHXRHS64OIZ', 'mailto:a@b.com', 'javascript:alert(1)', 'ftp://example.com', 'example.com.', 'see example.com', '']) {
      expect(normalizeLink(s), s).toBeNull();
    }
  });
});

describe('profiles', () => {
  it('reads @handles and DIDs as Bluesky profiles', () => {
    expect(normalizeLink('@Alice.bsky.social')).toBe('at://alice.bsky.social/app.bsky.actor.profile/self');
    expect(normalizeLink('did:plc:ewvi7nxzyoun6zhxrhs64oiz')).toBe('at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.actor.profile/self');
    expect(isLinkLike('@alice.bsky.social')).toBe(true);
    // Without the @ it's the handle's own website.
    expect(normalizeLink('alice.bsky.social')).toBe('https://alice.bsky.social/');
  });

  it('reads a Bluesky profile link', () => {
    expect(atUriCandidates('https://bsky.app/profile/alice.test')).toEqual(['at://alice.test/app.bsky.actor.profile/self']);
    expect(atUriCandidates('https://bsky.app/profile/did:plc:abc')).toEqual(['at://did:plc:abc/app.bsky.actor.profile/self']);
  });
});
