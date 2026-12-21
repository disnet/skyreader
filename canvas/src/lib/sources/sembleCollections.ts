/**
 * Changing a Semble collection: the records Semble reads. A card is in a
 * collection when a network.cosmik.collectionLink in your repo says so, and
 * that link must name a card in your own library. So adding a page you have
 * no Semble card of first makes one, as Semble does, and adding someone
 * else's card makes your own card of the same page that names theirs as its
 * original. Pure, so it's tested without a network.
 */

import { parseAtUri } from '../atproto/uri';
import { SEMBLE_CARD, SEMBLE_COLLECTION_LINK } from '../nsid';
import { urlKey } from './sameUrl';
import type { CardSummary, CollectionSummary, SembleLinkValue } from './semble';

export interface StrongRef {
  uri: string;
  cid: string;
}

/** What a canvas card says about the page it's of, for making a Semble card of it. */
export interface PageInfo {
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  imageUrl?: string;
}

/**
 * Whether two at:// addresses name the same record. A card may hold a record
 * under its owner's handle rather than DID, so the collection and record key
 * decide when either repo is a handle.
 */
export function sameRecord(a: string, b: string): boolean {
  if (a === b) return true;
  const x = parseAtUri(a);
  const y = parseAtUri(b);
  if (!x || !y || x.collection !== y.collection || x.rkey !== y.rkey) return false;
  return x.repo === y.repo || !x.repo.startsWith('did:') || !y.repo.startsWith('did:');
}

/** Whether an address is in a repo: its DID, or the handle it was written with. */
export function inRepo(uri: string, me: { did: string; handle?: string }): boolean {
  const repo = parseAtUri(uri)?.repo;
  return !!repo && (repo === me.did || (!!me.handle && repo === me.handle));
}

const clip = (s: string | undefined, max: number) => {
  const t = s?.trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

/**
 * A description as plain, short text: a save's can be its article's own HTML,
 * and a card is public, so no more than an excerpt goes (as the backend's
 * publicExcerpt does for Semble).
 */
export function plainExcerpt(text: string | undefined, max = 300): string | undefined {
  if (!text) return undefined;
  const plain = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return clip(plain, max);
}

const webUrl = (s: string | undefined) => (s && /^https?:\/\//i.test(s) ? s : undefined);

/** A new URL card in your library, of the page, naming the card it was taken from if it's someone else's. */
export function cardRecord(page: PageInfo, now: string, original?: StrongRef) {
  const metadata: Record<string, string> = { $type: `${SEMBLE_CARD}#urlMetadata`, retrievedAt: now };
  const title = clip(page.title, 300);
  const description = plainExcerpt(page.description);
  const siteName = clip(page.siteName, 100);
  const imageUrl = webUrl(page.imageUrl);
  if (title) metadata.title = title;
  if (description) metadata.description = description;
  if (siteName) metadata.siteName = siteName;
  if (imageUrl) metadata.imageUrl = imageUrl;
  return {
    $type: SEMBLE_CARD,
    type: 'URL',
    url: page.url,
    content: { $type: `${SEMBLE_CARD}#urlContent`, url: page.url, metadata },
    ...(original ? { originalCard: original } : {}),
    createdAt: now,
  };
}

/** The link that puts one of your cards in one of your collections. */
export function linkRecord(collection: StrongRef, card: StrongRef, did: string, now: string, original?: StrongRef) {
  return {
    $type: SEMBLE_COLLECTION_LINK,
    collection: { uri: collection.uri, cid: collection.cid },
    card: { uri: card.uri, cid: card.cid },
    ...(original ? { originalCard: original } : {}),
    addedBy: did,
    addedAt: now,
    createdAt: now,
  };
}

/**
 * Which of your cards stands for a page: the card itself when it's yours,
 * else one of yours of the same address (the oldest, as the library shows).
 * Undefined when you have none and one has to be made.
 */
export function yourCardFor(
  cards: Map<string, CardSummary>,
  target: { cardUri?: string; url?: string },
  me: { did: string; handle?: string },
): CardSummary | undefined {
  if (target.cardUri && inRepo(target.cardUri, me)) {
    for (const c of cards.values()) if (sameRecord(c.uri, target.cardUri)) return c;
  }
  const key = urlKey(target.url);
  if (!key) return undefined;
  const same = [...cards.values()].filter((c) => c.kind === 'url' && urlKey(c.url) === key);
  const time = (c: CardSummary) => {
    const t = Date.parse(c.createdAt ?? '');
    return Number.isNaN(t) ? Infinity : t;
  };
  return same.sort((a, b) => time(a) - time(b))[0];
}

/** Your cards that stand for a page: the card itself when it's yours, and every one of yours of its address. */
export function yourCardsOf(
  cards: Map<string, CardSummary>,
  target: { cardUri?: string; url?: string },
  me: { did: string; handle?: string },
): string[] {
  const key = urlKey(target.url);
  const out: string[] = [];
  for (const c of cards.values()) {
    if ((target.cardUri && inRepo(target.cardUri, me) && sameRecord(c.uri, target.cardUri)) || (key && c.kind === 'url' && urlKey(c.url) === key)) {
      out.push(c.uri);
    }
  }
  return out;
}

/** Your collections that hold the page: any of your cards of it is in them. */
export function collectionsHolding(collections: CollectionSummary[], yourCards: string[]): CollectionSummary[] {
  if (!yourCards.length) return [];
  return collections.filter((c) => c.cardUris.some((u) => yourCards.some((y) => sameRecord(u, y))));
}

/** Of your links, the ones that put any of these cards in this collection. */
export function linksToRemove<T extends { value: SembleLinkValue }>(links: T[], collectionUri: string, cardUris: string[]): T[] {
  return links.filter(
    (l) =>
      !!l.value.collection?.uri &&
      !!l.value.card?.uri &&
      sameRecord(l.value.collection.uri, collectionUri) &&
      cardUris.some((u) => sameRecord(u, l.value.card!.uri)),
  );
}
