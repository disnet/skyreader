import { describe, expect, it } from 'vitest';
import { orderItems, stars, statusLabel, summarizeListItem, summarizeReview, workType } from './popfeed';

const did = 'did:plc:abc';

describe('summarizeReview', () => {
  it('reads the work, rating and text, and links to the review on Popfeed', () => {
    const uri = `at://${did}/social.popfeed.feed.review/3k`;
    const w = summarizeReview(
      {
        uri,
        cid: 'c',
        value: {
          title: 'Arrival',
          creativeWorkType: 'movie',
          releaseDate: '2016-11-11T00:00:00Z',
          mainCredit: 'Denis Villeneuve',
          rating: 9,
          text: 'Language as time.',
          containsSpoilers: true,
          posterUrl: 'https://image.tmdb.org/t/p/w500/x.jpg',
          createdAt: '2026-12-01T00:00:00Z',
        },
      },
      'https://pds.example',
    );
    expect(w).toMatchObject({
      kind: 'review',
      title: 'Arrival',
      type: 'Movie',
      year: '2016',
      credit: 'Denis Villeneuve',
      rating: 9,
      spoilers: true,
      poster: 'https://image.tmdb.org/t/p/w500/x.jpg',
      href: `https://popfeed.social/review/${uri}`,
    });
  });

  it('prefers the poster blob from the PDS, and drops non-http poster addresses', () => {
    const blob = { $type: 'blob', ref: { $link: 'bafkrei123' } };
    const rec = { uri: `at://${did}/social.popfeed.feed.review/1`, cid: 'c', value: { poster: blob, posterUrl: 'https://x/y.jpg' } };
    expect(summarizeReview(rec, 'https://pds.example').poster).toBe(
      `https://pds.example/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=bafkrei123`,
    );
    expect(summarizeReview(rec).poster).toBe('https://x/y.jpg');
    expect(summarizeReview({ ...rec, value: { posterUrl: 'javascript:alert(1)' } }).poster).toBeUndefined();
  });

  it('treats a missing or zero rating as no rating', () => {
    const rec = { uri: `at://${did}/social.popfeed.feed.review/1`, cid: 'c', value: { rating: 0 } };
    expect(summarizeReview(rec).rating).toBeUndefined();
    expect(summarizeReview(rec).title).toBe('Untitled');
    expect(summarizeReview({ ...rec, value: { rating: 1000 } }).rating).toBe(10);
    expect(summarizeReview({ ...rec, value: { rating: 7.3 } }).rating).toBe(7);
  });
});

describe('summarizeListItem', () => {
  it('reads the status and links to its list', () => {
    const list = `at://${did}/social.popfeed.feed.list/l1`;
    const w = summarizeListItem({
      uri: `at://${did}/social.popfeed.feed.listItem/i1`,
      cid: 'c',
      value: { title: 'Dune', creativeWorkType: 'book', status: 'social.popfeed.feed.listItem#in_progress', listUri: list },
    });
    expect(w).toMatchObject({ kind: 'item', type: 'Book', status: 'In progress', href: `https://popfeed.social/list/${list}` });
  });
});

describe('orderItems', () => {
  it('follows itemOrder, then adds the rest oldest first, each once', () => {
    const items = [
      { uri: 'a', addedAt: '2026-01-03' },
      { uri: 'b', addedAt: '2026-01-01' },
      { uri: 'c', addedAt: '2026-01-02' },
    ];
    expect(orderItems({ itemOrder: ['c', 'gone', 'c'] }, items)).toEqual(['c', 'b', 'a']);
    expect(orderItems({}, items)).toEqual(['b', 'c', 'a']);
  });
});

describe('labels', () => {
  it('names work types and statuses', () => {
    expect(workType('video_game')).toBe('Game');
    expect(workType('radio_play')).toBe('Radio play');
    expect(statusLabel('#finished')).toBe('Finished');
  });
  it('draws ratings out of 10 as five stars to the half', () => {
    expect(stars(10)).toBe('★★★★★');
    expect(stars(7)).toBe('★★★½☆');
    expect(stars(0)).toBe('☆☆☆☆☆');
  });
});
