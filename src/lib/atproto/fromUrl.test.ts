import { describe, expect, it } from 'vitest';
import { atUriCandidates, embeddedAtUri, isLinkLike } from './fromUrl';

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
  });

  it('leaves other pages alone', () => {
    expect(atUriCandidates('https://example.com/a/b')).toEqual([]);
    // Another site's link that merely mentions a record isn't that record.
    expect(atUriCandidates('https://example.com/?next=at://did:plc:x/app.bsky.feed.post/abc')).toEqual([]);
    // A Tangled issue or file page isn't the repo.
    expect(atUriCandidates('https://tangled.org/@alice.test/epsilon/issues/3')).toEqual([]);
    expect(atUriCandidates('https://whtwnd.com/about/team')).toEqual([]);
    expect(atUriCandidates('https://bsky.app/profile/alice.test')).toEqual([]);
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
});
