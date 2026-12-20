/**
 * Popfeed (popfeed.social): reviews and lists of movies, TV, books, games and
 * music. They are public records in the owner's repo. A review rates one work;
 * a list is a named list, and each listItem puts one work in a list by its URI.
 *
 * Shapes from the lexicons as other apps copy them (bookhive's
 * lexicons/popfeedList.json and popfeedListItem.json; review fields as sill and
 * blento read them). Every field is optional here, so a record from a newer
 * Popfeed still draws.
 */

import { listPublicRecords, resolvePds, type PublicRecord } from '../atproto/identity';
import { parseAtUri } from '../atproto/uri';
import { POPFEED_LIST, POPFEED_LIST_ITEM, POPFEED_REVIEW } from '../nsid';

interface BlobRef {
  $type?: string;
  ref?: { $link?: string };
}

/** What reviews and list items share: the work itself. */
interface WorkFields {
  title?: string;
  creativeWorkType?: string;
  mainCredit?: string;
  mainCreditRole?: string;
  releaseDate?: string;
  poster?: BlobRef;
  posterUrl?: string;
  genres?: string[];
}

export interface PopfeedReviewValue extends WorkFields {
  text?: string;
  /** 0 to 10, in half stars. */
  rating?: number;
  containsSpoilers?: boolean;
  isRevisit?: boolean;
  createdAt?: string;
}

export interface PopfeedListValue {
  name?: string;
  description?: string;
  listType?: string;
  ordered?: boolean;
  /** Item URIs in list order, kept apart from the items so reordering is one write. */
  itemOrder?: string[];
  createdAt?: string;
}

export interface PopfeedListItemValue extends WorkFields {
  listUri?: string;
  /** '#finished', '#in_progress', '#backlog', '#abandoned' (maybe with the NSID in front). */
  status?: string;
  description?: string;
  addedAt?: string;
  completedAt?: string;
}

/** A work as a card shows it, from a review or a list item. */
export interface PopfeedWork {
  uri: string;
  cid: string;
  kind: 'review' | 'item';
  title: string;
  /** 'Movie', 'TV show', 'Book'… */
  type?: string;
  year?: string;
  credit?: string;
  poster?: string;
  /** The record's own poster address, if the blob above doesn't load. */
  posterFallback?: string;
  /** Out of 10, reviews only. */
  rating?: number;
  /** The review text, or the list item's note. */
  text?: string;
  spoilers?: boolean;
  revisit?: boolean;
  /** 'Finished', 'In progress'… for list items. */
  status?: string;
  /** When it was reviewed or added. */
  at?: string;
  /** Its page on popfeed.social. */
  href: string;
}

export interface PopfeedListSummary {
  uri: string;
  cid: string;
  name: string;
  description?: string;
  itemUris: string[];
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

const TYPES: Record<string, string> = {
  movie: 'Movie',
  tv_show: 'TV show',
  tv_season: 'TV season',
  tv_episode: 'TV episode',
  episode: 'Episode',
  video_game: 'Game',
  book: 'Book',
  book_series: 'Book series',
  album: 'Album',
  ep: 'EP',
  track: 'Track',
};

export function workType(t: unknown): string | undefined {
  const s = str(t);
  if (!s) return undefined;
  return TYPES[s] ?? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function statusLabel(s: unknown): string | undefined {
  const raw = str(s)?.split('#').pop();
  if (!raw) return undefined;
  return raw.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** A rating out of 10 as five stars, to the nearest half: 7 → ★★★½☆. */
export function stars(rating: number): string {
  const half = Math.round(Math.max(0, Math.min(10, rating))) / 2;
  const full = Math.floor(half);
  const hasHalf = half > full;
  return '★'.repeat(full) + (hasHalf ? '½' : '') + '☆'.repeat(5 - full - (hasHalf ? 1 : 0));
}

/** Only http(s) image addresses; a record could hold anything. */
function safeUrl(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** The poster: the record's own blob from its PDS when we know the PDS, else its stored address. */
function posterOf(v: WorkFields, did: string | undefined, pds: string | undefined): string | undefined {
  const cid = v.poster?.ref?.$link;
  if (did && pds && typeof cid === 'string' && /^[a-z0-9]+$/i.test(cid)) {
    return `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`;
  }
  return safeUrl(v.posterUrl);
}

function work(rec: PublicRecord<WorkFields>, pds?: string) {
  const v = rec.value;
  const did = parseAtUri(rec.uri)?.repo;
  return {
    uri: rec.uri,
    cid: rec.cid,
    title: str(v.title) ?? 'Untitled',
    type: workType(v.creativeWorkType),
    year: /^(\d{4})/.exec(str(v.releaseDate) ?? '')?.[1],
    credit: str(v.mainCredit),
    poster: posterOf(v, did?.startsWith('did:') ? did : undefined, pds),
    posterFallback: safeUrl(v.posterUrl),
  };
}

export function summarizeReview(rec: PublicRecord<PopfeedReviewValue>, pds?: string): PopfeedWork {
  const v = rec.value;
  // To the half star, within 0–10, so the stars and their label agree whatever the record says.
  const rating =
    typeof v.rating === 'number' && Number.isFinite(v.rating) && v.rating > 0 ? Math.round(Math.min(10, v.rating)) : undefined;
  return {
    ...work(rec, pds),
    kind: 'review',
    rating,
    text: str(v.text),
    spoilers: v.containsSpoilers === true,
    revisit: v.isRevisit === true,
    at: str(v.createdAt),
    href: `https://popfeed.social/review/${rec.uri}`,
  };
}

export function summarizeListItem(rec: PublicRecord<PopfeedListItemValue>, pds?: string): PopfeedWork {
  const v = rec.value;
  const list = str(v.listUri);
  return {
    ...work(rec, pds),
    kind: 'item',
    text: str(v.description),
    status: statusLabel(v.status),
    at: str(v.addedAt),
    href: list ? `https://popfeed.social/list/${list}` : 'https://popfeed.social',
  };
}

export function summarizeList(rec: PublicRecord<PopfeedListValue>, itemUris: string[] = []): PopfeedListSummary {
  return {
    uri: rec.uri,
    cid: rec.cid,
    name: str(rec.value.name) ?? 'Untitled list',
    description: str(rec.value.description),
    itemUris,
  };
}

/**
 * A list's items in order: those the list's itemOrder names first, in that
 * order, then any others oldest added first (itemOrder can lag behind).
 */
export function orderItems(list: PopfeedListValue, items: { uri: string; addedAt?: string }[]): string[] {
  const have = new Set(items.map((i) => i.uri));
  const order = (Array.isArray(list.itemOrder) ? list.itemOrder : []).filter((u) => typeof u === 'string' && have.has(u));
  const named = new Set(order);
  const rest = items
    .filter((i) => !named.has(i.uri))
    .sort((a, b) => (a.addedAt ?? '').localeCompare(b.addedAt ?? ''))
    .map((i) => i.uri);
  return [...new Set(order), ...rest];
}

export interface PopfeedLibrary {
  reviews: PopfeedWork[];
  lists: PopfeedListSummary[];
  /** Every list item, by URI. */
  items: Map<string, PopfeedWork>;
}

/** Your Popfeed reviews (newest first) and lists, with each list's items. */
export async function loadPopfeedLibrary(did: string): Promise<PopfeedLibrary> {
  const [pds, reviewRecs, listRecs, itemRecs] = await Promise.all([
    resolvePds(did),
    // One record per list entry, so heavy users (and imports) run past the usual 1,000.
    listPublicRecords<PopfeedReviewValue>(did, POPFEED_REVIEW, 50),
    listPublicRecords<PopfeedListValue>(did, POPFEED_LIST),
    listPublicRecords<PopfeedListItemValue>(did, POPFEED_LIST_ITEM, 50),
  ]);
  const time = (iso?: string) => {
    const t = Date.parse(iso ?? '');
    return Number.isNaN(t) ? -Infinity : t;
  };
  const reviews = reviewRecs.map((r) => summarizeReview(r, pds)).sort((a, b) => time(b.at) - time(a.at));
  const byList = new Map<string, { uri: string; addedAt?: string }[]>();
  for (const r of itemRecs) {
    const list = str(r.value.listUri);
    if (!list) continue;
    const members = byList.get(list) ?? [];
    members.push({ uri: r.uri, addedAt: str(r.value.addedAt) });
    byList.set(list, members);
  }
  const lists = listRecs.map((r) => summarizeList(r, orderItems(r.value, byList.get(r.uri) ?? [])));
  // Only items in one of your lists: one whose list is gone has nowhere to show in the Popfeed tab.
  const listed = new Set(lists.flatMap((l) => l.itemUris));
  const items = new Map(itemRecs.filter((r) => listed.has(r.uri)).map((r) => [r.uri, summarizeListItem(r, pds)]));
  return { reviews, lists, items };
}
