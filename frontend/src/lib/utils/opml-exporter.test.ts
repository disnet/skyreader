import { describe, it, expect } from 'vitest';
import type { Subscription } from '$lib/types';
import { generateOPML, inOPML } from './opml-exporter';

const sub = (feedUrl: string, sourceType: string) =>
  ({ feedUrl, sourceType, title: feedUrl }) as Subscription;

describe('inOPML', () => {
  it('leaves out what no other reader could fetch', () => {
    const feed = sub('https://example.com/feed.xml', 'rss');
    const letter = sub('newsletter:abc', 'newsletter');
    expect([feed, letter].map(inOPML)).toEqual([true, false]);
    const xml = generateOPML([feed, letter]);
    expect(xml).toContain('https://example.com/feed.xml');
    expect(xml).not.toContain('newsletter:');
  });
});
