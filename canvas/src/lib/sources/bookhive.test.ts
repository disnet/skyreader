import { describe, expect, it } from 'vitest';
import { bookActivity, bookLine, starText, summarizeBook } from './bookhive';
import { inboxItems } from '../inbox';

const rec = (value: Record<string, unknown>) => ({ uri: 'at://did:plc:me/buzz.bookhive.book/3abc', cid: 'bafyrec', value });

describe('summarizeBook', () => {
  it('reads status, rating, authors, review, cover and link', () => {
    const b = summarizeBook(
      rec({
        title: 'The Dispossessed',
        authors: 'Ursula K. Le Guin\tSomeone Else',
        hiveId: 'bk_123',
        createdAt: '2026-01-01T00:00:00Z',
        status: 'buzz.bookhive.defs#finished',
        stars: 9,
        review: '  Anarres!  ',
        cover: { $type: 'blob', ref: { $link: 'bafycover' }, mimeType: 'image/jpeg', size: 10 },
      }),
      'https://pds.example',
    );
    expect(b).toMatchObject({
      title: 'The Dispossessed',
      authors: ['Ursula K. Le Guin', 'Someone Else'],
      status: 'finished',
      rating: 4.5,
      review: 'Anarres!',
      url: 'https://bookhive.buzz/books/bk_123',
      cover: 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Ame&cid=bafycover',
    });
    expect(bookLine(b)).toBe('Ursula K. Le Guin, Someone Else · Read · ★★★★½');
  });

  it('copes with a bare record', () => {
    const b = summarizeBook(rec({ status: 'something#new', stars: 0, bookProgress: { percent: 140 } }));
    expect(b).toMatchObject({ title: 'Untitled book', authors: [], status: undefined, rating: undefined, percent: undefined, cover: undefined, url: undefined });
    expect(bookLine(b)).toBe('');
  });

  it('survives odd field types and status names', () => {
    const b = summarizeBook(rec({ authors: ['A'], status: 'buzz.bookhive.defs#toString' }));
    expect(b.authors).toEqual([]);
    expect(b.status).toBeUndefined();
  });

  it('works out progress from pages when there is no percent', () => {
    expect(summarizeBook(rec({ bookProgress: { currentPage: 50, totalPages: 200, updatedAt: 'x' } })).percent).toBe(25);
  });

  it('keeps reading progress', () => {
    expect(summarizeBook(rec({ status: 'buzz.bookhive.defs#reading', bookProgress: { percent: 42, updatedAt: 'x' } })).percent).toBe(42);
  });
});

describe('starText', () => {
  it('draws whole and half stars out of five', () => {
    expect(starText(5)).toBe('★★★★★');
    expect(starText(3.5)).toBe('★★★½☆');
    expect(starText(0.5)).toBe('½☆☆☆☆');
  });
});

describe('bookActivity', () => {
  it('is the latest of added, started and finished', () => {
    const b = summarizeBook(rec({ createdAt: '2026-01-01T00:00:00Z', startedAt: '2026-03-01T00:00:00Z', finishedAt: 'bad' }));
    expect(bookActivity(b)).toBe('2026-03-01T00:00:00Z');
  });

  it('puts books in the inbox by that time', () => {
    const b = summarizeBook(rec({ title: 'Book', createdAt: '2026-12-01T00:00:00Z', finishedAt: '2026-12-16T00:00:00Z' }));
    const items = inboxItems({ highlights: [], saves: [], semble: null, likes: [], posts: [], books: [b] }, 'book');
    expect(items).toMatchObject([{ kind: 'book', title: 'Book', at: '2026-12-16T00:00:00Z', payload: { kind: 'record', uri: b.uri, cid: 'bafyrec' } }]);
  });
});
