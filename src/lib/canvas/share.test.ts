import { describe, expect, it } from 'vitest';
import { clipBytes, semblePlain } from './share.svelte';

describe('clipBytes', () => {
  it('keeps short text and cuts long text on a character boundary', () => {
    expect(clipBytes('hello', 10)).toBe('hello');
    expect(clipBytes('日本語', 7)).toBe('日本');
    expect(clipBytes('a😀b', 4)).toBe('a');
    expect(new TextEncoder().encode(clipBytes('字'.repeat(400), 1000)).length).toBeLessThanOrEqual(1000);
  });
});

describe('semblePlain', () => {
  it('turns mentions into names and keeps web addresses', () => {
    expect(semblePlain('see [My card](#card-abc) and [Post](at://did:plc:x/app.bsky.feed.post/1)')).toBe('see My card and Post');
    expect(semblePlain('[paper](https://x.org/p) and [https://y.org](https://y.org)')).toBe('paper (https://x.org/p) and https://y.org');
  });
  it("drops the editor's escapes", () => {
    expect(semblePlain('a\\_b \\- c \\# d')).toBe('a_b - c # d');
  });
});
