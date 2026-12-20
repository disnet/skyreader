/**
 * Bookhive (bookhive.buzz) books. Each book on your shelves is a public
 * `buzz.bookhive.book` record in your repo, with your reading status, a rating
 * out of 10 (shown as five stars), a review and the reading dates. The cover is
 * a blob in the same repo. Lexicon: github.com/nperez0111/bookhive, lexicons/book.json.
 */

import { listPublicRecords, resolvePds, type PublicRecord } from '../atproto/identity';
import { parseAtUri } from '../atproto/uri';
import { BOOKHIVE_BOOK } from '../nsid';

export interface BookValue {
  title?: string;
  /** Tab separated. */
  authors?: string;
  hiveId?: string;
  createdAt?: string;
  startedAt?: string;
  finishedAt?: string;
  cover?: { ref?: { $link?: string } };
  status?: string;
  /** 1 to 10; half stars on a five-star scale. */
  stars?: number;
  review?: string;
  bookProgress?: { percent?: number; currentPage?: number; totalPages?: number };
}

export type BookStatus = 'finished' | 'reading' | 'wantToRead' | 'abandoned';

export interface BookSummary {
  uri: string;
  cid: string;
  title: string;
  authors: string[];
  status?: BookStatus;
  /** Out of 5, in halves. */
  rating?: number;
  review?: string;
  /** How far through, 0 to 100, while reading. */
  percent?: number;
  cover?: string;
  /** The book's page on bookhive.buzz. */
  url?: string;
  createdAt?: string;
  startedAt?: string;
  finishedAt?: string;
}

export const STATUS_LABEL: Record<BookStatus, string> = {
  finished: 'Read',
  reading: 'Reading',
  wantToRead: 'Want to read',
  abandoned: 'Abandoned',
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function status(raw: unknown): BookStatus | undefined {
  const s = str(raw)?.split('#').pop();
  return s && Object.hasOwn(STATUS_LABEL, s) ? (s as BookStatus) : undefined;
}

/** A blob in a repo, as a URL an <img> can load straight from the PDS. */
export function blobUrl(pds: string, did: string, cid: string): string {
  return `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`;
}

/** `pds` is the repo's PDS, for the cover; without it the card draws without one. */
export function summarizeBook(rec: PublicRecord<BookValue>, pds?: string): BookSummary {
  const v = rec.value;
  const did = parseAtUri(rec.uri)?.repo;
  const coverCid = str(v.cover?.ref?.$link);
  const stars = typeof v.stars === 'number' && v.stars >= 1 ? Math.min(10, Math.round(v.stars)) : undefined;
  const progress = v.bookProgress;
  // Bookhive keeps a percent, or only pages read; either fills the bar.
  const percent =
    typeof progress?.percent === 'number'
      ? progress.percent
      : typeof progress?.currentPage === 'number' && typeof progress.totalPages === 'number' && progress.totalPages > 0
        ? (100 * progress.currentPage) / progress.totalPages
        : undefined;
  const hiveId = str(v.hiveId);
  return {
    uri: rec.uri,
    cid: rec.cid,
    title: str(v.title) ?? 'Untitled book',
    authors: (str(v.authors) ?? '').split('\t').map((a) => a.trim()).filter(Boolean),
    status: status(v.status),
    rating: stars ? stars / 2 : undefined,
    review: str(v.review),
    percent: percent !== undefined && percent >= 0 && percent <= 100 ? Math.round(percent) : undefined,
    cover: pds && did?.startsWith('did:') && coverCid ? blobUrl(pds, did, coverCid) : undefined,
    url: hiveId ? `https://bookhive.buzz/books/${encodeURIComponent(hiveId)}` : undefined,
    createdAt: str(v.createdAt),
    startedAt: str(v.startedAt),
    finishedAt: str(v.finishedAt),
  };
}

/** When the book last moved on your shelves: added, started or finished. */
export function bookActivity(b: BookSummary): string {
  const times = [b.createdAt, b.startedAt, b.finishedAt].filter((t): t is string => !!t && !Number.isNaN(Date.parse(t)));
  return times.sort((x, y) => Date.parse(y) - Date.parse(x))[0] ?? '';
}

/** Five stars, with a half where the rating has one: "★★★½☆". */
export function starText(rating: number): string {
  const full = Math.floor(rating);
  const half = rating - full >= 0.5;
  return '★'.repeat(full) + (half ? '½' : '') + '☆'.repeat(5 - full - (half ? 1 : 0));
}

/** One line for a list: authors, status and rating. */
export function bookLine(b: BookSummary): string {
  return [b.authors.join(', '), b.status && STATUS_LABEL[b.status], b.rating && starText(b.rating)].filter(Boolean).join(' · ');
}

/** Every book on your Bookhive shelves, most recently active first. */
export async function listBooks(did: string): Promise<BookSummary[]> {
  // Up to 5,000 books: a Goodreads import can be well past the default 1,000.
  const [recs, pds] = await Promise.all([listPublicRecords<BookValue>(did, BOOKHIVE_BOOK, 50), resolvePds(did)]);
  return recs
    .map((r) => summarizeBook(r, pds))
    .sort((a, b) => (Date.parse(bookActivity(b)) || 0) - (Date.parse(bookActivity(a)) || 0));
}
