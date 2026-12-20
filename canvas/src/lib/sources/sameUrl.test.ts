import { describe, expect, it } from 'vitest';
import { urlKey } from './sameUrl';

describe('urlKey', () => {
  it('treats spellings of one page alike', () => {
    const k = urlKey('https://www.Example.com/post/?utm_source=x&b=2&a=1#top');
    expect(k).toBe('example.com/post?a=1&b=2');
    expect(urlKey('http://example.com/post?a=1&b=2')).toBe(k);
  });

  it('keeps what names the page', () => {
    expect(urlKey('https://youtube.com/watch?v=abc&si=xyz')).toBe('youtube.com/watch?v=abc');
    expect(urlKey('https://example.com/a')).not.toBe(urlKey('https://example.com/b'));
    expect(urlKey('https://example.com/?si=1')).not.toBe(urlKey('https://example.com/?si=2'));
    expect(urlKey('https://app.example/#/post/1')).not.toBe(urlKey('https://app.example/#/post/2'));
  });

  it('ignores what is not a web address', () => {
    expect(urlKey(undefined)).toBeUndefined();
    expect(urlKey('not a url')).toBeUndefined();
    expect(urlKey('at://did:plc:x/app.bsky.feed.post/1')).toBeUndefined();
  });
});
