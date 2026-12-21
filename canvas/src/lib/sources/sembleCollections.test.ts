import { describe, expect, it } from 'vitest';
import { cardRecord, plainExcerpt, collectionsHolding, inRepo, linkRecord, linksToRemove, sameRecord, yourCardFor, yourCardsOf } from './sembleCollections';
import type { CardSummary, CollectionSummary } from './semble';

const me = { did: 'did:plc:me', handle: 'me.test' };
const card = (rkey: string, url: string, createdAt = '2026-01-01T00:00:00Z', repo = me.did): CardSummary => ({
  uri: `at://${repo}/network.cosmik.card/${rkey}`,
  cid: `cid-${rkey}`,
  kind: 'url',
  url,
  title: url,
  createdAt,
});
const cards = (...cs: CardSummary[]) => new Map(cs.map((c) => [c.uri, c]));

describe('same record', () => {
  it('matches a handle-form address to its DID form by collection and key', () => {
    expect(sameRecord('at://me.test/network.cosmik.card/1', 'at://did:plc:me/network.cosmik.card/1')).toBe(true);
    expect(sameRecord('at://did:plc:x/network.cosmik.card/1', 'at://did:plc:me/network.cosmik.card/1')).toBe(false);
    expect(sameRecord('at://did:plc:me/network.cosmik.card/1', 'at://did:plc:me/network.cosmik.card/2')).toBe(false);
  });

  it('knows your repo by DID or handle', () => {
    expect(inRepo('at://did:plc:me/network.cosmik.collection/c', me)).toBe(true);
    expect(inRepo('at://me.test/network.cosmik.collection/c', me)).toBe(true);
    expect(inRepo('at://did:plc:x/network.cosmik.collection/c', me)).toBe(false);
  });
});

describe('which of your cards stands for a page', () => {
  const old = card('1', 'https://example.com/a', '2026-01-01T00:00:00Z');
  const later = card('2', 'https://example.com/a/', '2026-02-01T00:00:00Z');
  const other = card('3', 'https://example.com/b');

  it('is the card itself when it is yours', () => {
    expect(yourCardFor(cards(old, later), { cardUri: later.uri, url: later.url }, me)).toBe(later);
  });

  it('is your oldest card of the same address otherwise', () => {
    const theirs = 'at://did:plc:x/network.cosmik.card/9';
    expect(yourCardFor(cards(later, old, other), { cardUri: theirs, url: 'https://example.com/a' }, me)).toBe(old);
    expect(yourCardFor(cards(other), { url: 'https://example.com/a' }, me)).toBeUndefined();
  });

  it('lists every card of yours for the page, so all its collections show', () => {
    expect(yourCardsOf(cards(old, later, other), { url: 'https://example.com/a' }, me).sort()).toEqual([old.uri, later.uri].sort());
  });

  it('finds your collections holding any of them', () => {
    const cols: CollectionSummary[] = [
      { uri: 'at://did:plc:me/network.cosmik.collection/x', cid: 'c', name: 'X', cardUris: [later.uri] },
      { uri: 'at://did:plc:me/network.cosmik.collection/y', cid: 'c', name: 'Y', cardUris: [other.uri] },
    ];
    expect(collectionsHolding(cols, [old.uri, later.uri]).map((c) => c.name)).toEqual(['X']);
    expect(collectionsHolding(cols, [])).toEqual([]);
  });
});

describe('records Semble reads', () => {
  const now = '2026-12-21T00:00:00.000Z';

  it('a link names the collection and card by strong ref, and who added it', () => {
    expect(linkRecord({ uri: 'at://c', cid: 'cc' }, { uri: 'at://k', cid: 'kc' }, me.did, now)).toEqual({
      $type: 'network.cosmik.collectionLink',
      collection: { uri: 'at://c', cid: 'cc' },
      card: { uri: 'at://k', cid: 'kc' },
      addedBy: me.did,
      addedAt: now,
      createdAt: now,
    });
  });

  it('a new card carries the page and what is known of it, and names the card it was taken from', () => {
    const r = cardRecord({ url: 'https://example.com/a', title: ' A page ', imageUrl: 'javascript:alert(1)', siteName: '' }, now, { uri: 'at://o', cid: 'oc' });
    expect(r).toEqual({
      $type: 'network.cosmik.card',
      type: 'URL',
      url: 'https://example.com/a',
      content: {
        $type: 'network.cosmik.card#urlContent',
        url: 'https://example.com/a',
        metadata: { $type: 'network.cosmik.card#urlMetadata', retrievedAt: now, title: 'A page' },
      },
      originalCard: { uri: 'at://o', cid: 'oc' },
      createdAt: now,
    });
  });

  it('removing takes only your links that put those cards in that collection', () => {
    const col = 'at://did:plc:me/network.cosmik.collection/x';
    const links = [
      { uri: 'l1', value: { collection: { uri: col }, card: { uri: 'at://did:plc:me/network.cosmik.card/1' } } },
      { uri: 'l2', value: { collection: { uri: 'at://did:plc:me/network.cosmik.collection/y' }, card: { uri: 'at://did:plc:me/network.cosmik.card/1' } } },
      { uri: 'l3', value: { collection: { uri: col }, card: { uri: 'at://did:plc:me/network.cosmik.card/2' } } },
      { uri: 'l4', value: { collection: { uri: col } } },
    ];
    expect(linksToRemove(links, 'at://me.test/network.cosmik.collection/x', ['at://did:plc:me/network.cosmik.card/1']).map((l) => l.uri)).toEqual(['l1']);
  });
});

describe('a public description', () => {
  it('is plain text, short', () => {
    expect(plainExcerpt('<p>Hello &amp; <a href="x">world</a></p>\n\n  again')).toBe('Hello & world again');
    expect(plainExcerpt('x'.repeat(400))!.length).toBe(300);
    expect(plainExcerpt('<p> </p>')).toBeUndefined();
  });
});
