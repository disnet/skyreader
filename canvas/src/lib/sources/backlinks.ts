/**
 * Backlinks: the public records, of the kinds Canvas can show as cards, that
 * point at a card's page or record. Read from the network's backlink index
 * (Constellation): first which collections and fields link to the address at
 * all (`/links/all`), then the newest records for each field we care about.
 *
 * Bluesky posts that quote, reply to, link or mention it; Semble cards and
 * notes of it, and the Semble collections a card is in; public bookmarks of it; Margin highlights on
 * the page; standard.site articles that link it; Tangled issues and pulls on a
 * repo; and Popfeed, Bookhive and calendar records when they point at it.
 * Semble connections are found apart (sembleConnections.ts), with their kind
 * and note, so they aren't counted here.
 */

import { parseAtUri } from '../atproto/uri';
import {
  BOOKHIVE_BOOK,
  BOOKMARK,
  BSKY_POST,
  CALENDAR_EVENT,
  MARGIN_QUOTES,
  POPFEED_LIST,
  POPFEED_LIST_ITEM,
  POPFEED_REVIEW,
  SEMBLE_CARD,
  SEMBLE_COLLECTION,
  SEMBLE_COLLECTION_LINK,
  STANDARD_DOCUMENT,
  TANGLED_COLLECTIONS,
  WHTWND_ENTRY,
} from '../nsid';
import type { StyledKind } from '../kinds';
import { CONSTELLATION, getRecord, json, limited, profiles } from './sembleCardConnections';

/** How a record points at the card. */
export type Relation = 'quote' | 'reply' | 'link' | 'mention' | 'card' | 'note' | 'collection' | 'highlight' | 'issue' | 'pull';

export const RELATION_NAME: Record<Relation, string> = {
  quote: 'Quotes it',
  reply: 'Replies',
  link: 'Links it',
  mention: 'Mentions',
  card: 'Saved it',
  note: 'Note on it',
  collection: 'In collection',
  highlight: 'Highlight',
  issue: 'Issue',
  pull: 'Pull request',
};

export interface BacklinkGroup {
  id: string;
  name: string;
  kind: StyledKind;
}

/** The groups the panel shows, in order. */
export const GROUPS: BacklinkGroup[] = [
  { id: 'post', name: 'Bluesky posts', kind: 'bluesky' },
  { id: 'card', name: 'Semble cards', kind: 'semble' },
  { id: 'collection', name: 'Semble collections', kind: 'semble' },
  { id: 'bookmark', name: 'Bookmarks', kind: 'bookmark' },
  { id: 'highlight', name: 'Highlights', kind: 'highlight' },
  { id: 'article', name: 'Articles', kind: 'article' },
  { id: 'tangled', name: 'Tangled', kind: 'tangled' },
  { id: 'popfeed', name: 'Popfeed', kind: 'popfeed' },
  { id: 'book', name: 'Books', kind: 'book' },
  { id: 'event', name: 'Events', kind: 'event' },
];

/**
 * Which group a field of a collection belongs to, and how it points, or
 * nothing for fields that aren't a backlink worth a card (a thread's root,
 * an embedded author's verification, likes, follows, …).
 */
export function classify(collection: string, path: string): { group: string; relation: Relation } | null {
  if (collection === BSKY_POST) {
    if (/^\.reply\.parent\.uri$/.test(path)) return { group: 'post', relation: 'reply' };
    if (/^\.embed(\.media)?\.record(\.record)?\.uri$/.test(path)) return { group: 'post', relation: 'quote' };
    if (/^\.embed(\.media)?\.external\.uri$/.test(path) || /#link\]\.uri$/.test(path)) return { group: 'post', relation: 'link' };
    if (/#mention\]\.did$/.test(path)) return { group: 'post', relation: 'mention' };
    return null;
  }
  if (collection === SEMBLE_CARD) {
    if (/^\.parentCard\.uri$/.test(path)) return { group: 'card', relation: 'note' };
    if (/^\.(content\.)?url$/.test(path)) return { group: 'card', relation: 'card' };
    return null;
  }
  if (collection === SEMBLE_COLLECTION_LINK) return /^\.card\.uri$/.test(path) ? { group: 'collection', relation: 'collection' } : null;
  if (collection === BOOKMARK) return path === '.subject' ? { group: 'bookmark', relation: 'card' } : null;
  if (MARGIN_QUOTES.includes(collection)) return { group: 'highlight', relation: 'highlight' };
  if (collection === STANDARD_DOCUMENT || collection === WHTWND_ENTRY) {
    // Links in the text, not the publication a post belongs to (`.site`) or its tags: a publication card would list every post in it.
    return /#link\]\.uri$/.test(path) || /\.(href|url|uri)$/.test(path) && !/^\.(site|tags\[\])/.test(path) ? { group: 'article', relation: 'link' } : null;
  }
  if (TANGLED_COLLECTIONS.includes(collection)) {
    if (collection.endsWith('.issue')) return { group: 'tangled', relation: 'issue' };
    if (collection.endsWith('.pull')) return { group: 'tangled', relation: 'pull' };
    return { group: 'tangled', relation: 'link' };
  }
  if (collection === POPFEED_REVIEW || collection === POPFEED_LIST || collection === POPFEED_LIST_ITEM) return { group: 'popfeed', relation: 'link' };
  if (collection === BOOKHIVE_BOOK) return { group: 'book', relation: 'link' };
  if (collection === CALENDAR_EVENT) return { group: 'event', relation: 'link' };
  return null;
}

/** One record that points at the card. */
export interface Backlink {
  /** The record to show: for a collection link, the collection itself. */
  uri: string;
  group: string;
  relations: Relation[];
  /** Who wrote it, when the appview knows them. */
  author?: { did: string; handle?: string; name?: string; avatar?: string };
}

export interface BacklinksResult {
  items: Backlink[];
  /** Groups where the index holds more than were read. */
  more: string[];
}

/** Records read per field and address; the index keeps the newest first. */
const PER_SOURCE = 25;
/** Fields read at most, so an address linked from many odd places stays bounded. */
const MAX_SOURCES = 24;
const PARALLEL = 8;
export const BACKLINK_LOOKUP_MS = 8_000;

type LinkCounts = { links?: Record<string, Record<string, { records?: number }>> };
type Raw = { records?: { did?: unknown; collection?: unknown; rkey?: unknown }[]; total?: number };

/** Newest first, by record key when both are TIDs (13 sortable base32 characters); otherwise as found. */
function newestFirst(a: Backlink, b: Backlink): number {
  const ka = a.uri.split('/').pop() ?? '';
  const kb = b.uri.split('/').pop() ?? '';
  const tid = /^[2-7a-z]{13}$/;
  return tid.test(ka) && tid.test(kb) ? kb.localeCompare(ka) : 0;
}

/**
 * Everything that points at any of `subjects` (a page's spellings, a record's
 * at:// address, an account's DID). `exclude` is the card's own record, which
 * links its own page. Best effort: what fails or runs out of time is left out.
 */
export async function fetchBacklinks(
  subjects: string[],
  exclude: string[] = [],
  fetch_: typeof fetch = fetch,
  ms = BACKLINK_LOOKUP_MS,
): Promise<BacklinksResult> {
  const fetcher = limited(fetch_, PARALLEL, AbortSignal.timeout(ms));
  const counts = await Promise.all(
    subjects.map((s) => json<LinkCounts>(fetcher, `${CONSTELLATION}/links/all?${new URLSearchParams({ target: s })}`).catch(() => ({}) as LinkCounts)),
  );
  // Every first answer failed: say so, rather than "nothing links here".
  if (subjects.length && counts.every((c) => !c.links)) throw new Error('Couldn’t reach the backlink index');

  const sources: { subject: string; collection: string; path: string; records: number; group: string; relation: Relation }[] = [];
  subjects.forEach((subject, i) => {
    for (const [collection, paths] of Object.entries(counts[i].links ?? {})) {
      for (const [path, n] of Object.entries(paths ?? {})) {
        const c = classify(collection, path);
        if (c && (n?.records ?? 0) > 0) sources.push({ subject, collection, path, records: n.records ?? 0, ...c });
      }
    }
  });
  // The groups shown first get their fields read first, when there are too many.
  const order = new Map(GROUPS.map((g, i) => [g.id, i]));
  sources.sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99) || b.records - a.records);

  const skip = new Set(exclude);
  const byUri = new Map<string, Backlink>();
  const more = new Set<string>();
  const collectionLinks: { uri: string; relation: Relation }[] = [];
  const read = await Promise.all(
    sources.slice(0, MAX_SOURCES).map(async (src) => {
      const q = new URLSearchParams({ subject: src.subject, source: `${src.collection}:${src.path.replace(/^\./, '')}`, limit: String(PER_SOURCE) });
      try {
        return { src, body: await json<Raw>(fetcher, `${CONSTELLATION}/xrpc/blue.microcosm.links.getBacklinks?${q}`) };
      } catch {
        // What couldn't be read counts as more to find.
        more.add(src.group);
        return { src, body: null };
      }
    }),
  );
  if (sources.length > MAX_SOURCES) for (const s of sources.slice(MAX_SOURCES)) more.add(s.group);
  // The index said there were links but none could be read (refused or timed out): an error to retry, not "nothing links here".
  if (read.length && read.every((r) => !r.body)) throw new Error('Couldn’t read the backlink index');

  for (const { src, body } of read) {
    if (!body) continue;
    const recs = Array.isArray(body.records) ? body.records : [];
    if ((body.total ?? recs.length) > recs.length) more.add(src.group);
    for (const r of recs) {
      if (typeof r?.did !== 'string' || typeof r.rkey !== 'string' || !r.did.startsWith('did:')) continue;
      const uri = `at://${r.did}/${src.collection}/${r.rkey}`;
      if (!parseAtUri(uri) || skip.has(uri)) continue;
      if (src.collection === SEMBLE_COLLECTION_LINK) {
        collectionLinks.push({ uri, relation: src.relation });
        continue;
      }
      const hit = byUri.get(uri);
      if (hit) {
        if (!hit.relations.includes(src.relation)) hit.relations.push(src.relation);
      } else byUri.set(uri, { uri, group: src.group, relations: [src.relation] });
    }
  }

  // A collection link stands for its collection: show that, once.
  const collections = await Promise.all(
    collectionLinks.map(async (l) => {
      try {
        const v = await getRecord<{ collection?: { uri?: unknown } }>(fetcher, l.uri);
        const c = typeof v.collection?.uri === 'string' ? v.collection.uri : undefined;
        // Anyone can write a link: only a Semble collection counts as one.
        return c && parseAtUri(c)?.collection === SEMBLE_COLLECTION ? c : null;
      } catch {
        return null;
      }
    }),
  );
  for (const uri of collections) {
    if (uri && !byUri.has(uri) && !skip.has(uri)) byUri.set(uri, { uri, group: 'collection', relations: ['collection'] });
  }

  const items = [...byUri.values()].sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99) || newestFirst(a, b));
  // Who wrote each, for the rows that don't say (a post's card names its author already).
  const dids = [...new Set(items.map((b) => parseAtUri(b.uri)!.repo))].slice(0, 100);
  const names = dids.length ? await profiles(fetcher, dids).catch(() => new Map()) : new Map();
  for (const b of items) {
    const did = parseAtUri(b.uri)!.repo;
    b.author = { did, ...names.get(did) };
  }
  return { items, more: [...more] };
}
