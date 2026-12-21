/**
 * Semble (cosmik.network) cards and collections. They are public records in the
 * owner's repo: a card is a URL or a note, a collection is a named list, and a
 * collectionLink puts a card in a collection.
 */

import { listPublicRecords, type PublicRecord } from '../atproto/identity';
import { parseAtUri } from '../atproto/uri';
import { SEMBLE_CARD, SEMBLE_COLLECTION, SEMBLE_COLLECTION_LINK } from '../nsid';
import { urlKey } from './sameUrl';

export interface SembleCardValue {
  type?: 'URL' | 'NOTE' | string;
  url?: string;
  content?: {
    url?: string;
    text?: string;
    metadata?: Record<string, unknown>;
  };
  parentCard?: { uri: string };
  createdAt?: string;
}

export interface SembleCollectionValue {
  name?: string;
  description?: string;
  createdAt?: string;
}

export interface SembleLinkValue {
  collection?: { uri: string };
  card?: { uri: string };
}

export interface CardSummary {
  uri: string;
  cid: string;
  kind: 'url' | 'note';
  url?: string;
  title: string;
  description?: string;
  image?: string;
  site?: string;
  text?: string;
  createdAt?: string;
}

export interface CollectionSummary {
  uri: string;
  cid: string;
  name: string;
  description?: string;
  cardUris: string[];
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

export function summarizeCard(rec: PublicRecord<SembleCardValue>): CardSummary {
  const v = rec.value;
  const meta = v.content?.metadata ?? {};
  const url = str(v.content?.url) ?? str(v.url);
  if (v.type === 'NOTE' || (!url && v.content?.text)) {
    return { uri: rec.uri, cid: rec.cid, kind: 'note', title: 'Note', text: v.content?.text ?? '', createdAt: str(v.createdAt) };
  }
  let host: string | undefined;
  try {
    host = url ? new URL(url).hostname.replace(/^www\./, '') : undefined;
  } catch {
    host = undefined;
  }
  return {
    uri: rec.uri,
    cid: rec.cid,
    kind: 'url',
    url,
    title: str(meta.title) ?? url ?? 'Untitled card',
    description: str(meta.description),
    image: str(meta.imageUrl) ?? str(meta.image),
    site: str(meta.siteName) ?? host,
    createdAt: str(v.createdAt),
  };
}

export interface SembleLibrary {
  collections: CollectionSummary[];
  cards: Map<string, CardSummary>;
  /** Cards in no collection, newest first. */
  loose: string[];
  /**
   * Semble writes a separate card for each collection a URL is put in. For a
   * card with copies: every card of that URL, oldest first (the first is the
   * one shown in the inbox and search). Cards without copies aren't listed.
   */
  copies?: Map<string, string[]>;
}

/** Group URL cards that are the same page; see `SembleLibrary.copies`. */
export function copiesByUrl(cards: Iterable<CardSummary>): Map<string, string[]> {
  const groups = new Map<string, CardSummary[]>();
  for (const c of cards) {
    const k = c.kind === 'url' ? urlKey(c.url) : undefined;
    if (!k) continue;
    const g = groups.get(k);
    if (g) g.push(c);
    else groups.set(k, [c]);
  }
  const time = (c: CardSummary) => {
    const t = Date.parse(c.createdAt ?? '');
    return Number.isNaN(t) ? Infinity : t;
  };
  const out = new Map<string, string[]>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const uris = g.sort((a, b) => time(a) - time(b)).map((c) => c.uri);
    for (const u of uris) out.set(u, uris);
  }
  return out;
}

/** Every card of the same URL as this one, oldest first (just itself when it has no copies). */
export function cardCopies(lib: SembleLibrary | null | undefined, uri: string): string[] {
  return lib?.copies?.get(uri) ?? [uri];
}

/** Whether a card is shown on its own, or is a later copy of another card of the same URL. */
export function isFirstCopy(lib: SembleLibrary | null | undefined, uri: string): boolean {
  return cardCopies(lib, uri)[0] === uri;
}

/** Everything Semble keeps in one repo. Notes attached to a URL card aren't listed on their own. */
export async function loadSembleLibrary(did: string): Promise<SembleLibrary> {
  const [cardRecs, collectionRecs, linkRecs] = await Promise.all([
    listPublicRecords<SembleCardValue>(did, SEMBLE_CARD),
    listPublicRecords<SembleCollectionValue>(did, SEMBLE_COLLECTION),
    listPublicRecords<SembleLinkValue>(did, SEMBLE_COLLECTION_LINK),
  ]);
  const cards = new Map<string, CardSummary>();
  for (const rec of cardRecs) {
    if (rec.value.parentCard) continue;
    cards.set(rec.uri, summarizeCard(rec));
  }
  const members = new Map<string, string[]>();
  const linked = new Set<string>();
  for (const link of linkRecs) {
    const c = link.value.collection?.uri;
    const card = link.value.card?.uri;
    if (!c || !card) continue;
    const list = members.get(c) ?? [];
    if (!list.includes(card)) list.push(card);
    members.set(c, list);
    linked.add(card);
  }
  const collections = collectionRecs.map((rec) => ({
    uri: rec.uri,
    cid: rec.cid,
    name: rec.value.name ?? 'Untitled collection',
    description: rec.value.description,
    cardUris: members.get(rec.uri) ?? [],
  }));
  const loose = [...cards.keys()].filter((u) => !linked.has(u));
  return { collections, cards, loose, copies: copiesByUrl(cards.values()) };
}

/** A collection's card URIs, read from the collection owner's repo (links can be by collaborators too, but v1 reads the owner's). */
export async function collectionCardUris(collectionUri: string): Promise<string[]> {
  const p = parseAtUri(collectionUri);
  if (!p) return [];
  const links = await listPublicRecords<SembleLinkValue>(p.repo, SEMBLE_COLLECTION_LINK);
  return links.filter((l) => l.value.collection?.uri === collectionUri).map((l) => l.value.card!.uri);
}
