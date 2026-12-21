/**
 * Semble collections and Popfeed lists on a canvas: a card that lists what's
 * in one, read live from its owner's repo. Where a card sits never says what's
 * in a collection; your own Semble collections change only by asking (Add to
 * collection, Remove from collection), and each change can be undone.
 *
 * Also which of your collections, and anyone's, a card's page is in, for the
 * chips under Semble cards.
 */

import { SvelteMap } from 'svelte/reactivity';
import { auth, connectCollections, requireSession } from '../atproto/auth.svelte';
import { getPublicRecord, listPublicRecords, resolveHandle } from '../atproto/identity';
import { parseAtUri } from '../atproto/uri';
import { xrpcPost } from '../atproto/xrpc';
import { ensureLoaded, library, loadPopfeed, loadSemble } from '../library.svelte';
import { POPFEED_LIST, SEMBLE_CARD, SEMBLE_COLLECTION, SEMBLE_COLLECTION_LINK } from '../nsid';
import { loadPopfeedLibrary } from '../sources/popfeed';
import { loadSembleLibrary, summarizeCard, type CollectionSummary, type SembleCardValue, type SembleLinkValue } from '../sources/semble';
import { backlinks, getRecord } from '../sources/sembleCardConnections';
import {
  cardRecord,
  collectionsHolding,
  inRepo,
  linkRecord,
  linksToRemove,
  sameRecord,
  yourCardFor,
  yourCardsOf,
  type PageInfo,
  type StrongRef,
} from '../sources/sembleCollections';
import { cardFor, collectionGroup, freeSpot } from './insert';
import { gridLayout, isRef, LINK, recordRef, RECORD_REF, SPACE_RECORD_REF, type CanvasNode, type NodeContent } from './model';
import { peekLink, resolved, seed } from './resolve.svelte';
import { addNodes, board, findNode, updateNode } from './store.svelte';
import { focusOn } from './view.svelte';
import { notify } from '../notice.svelte';

type Me = { did: string; handle: string };

/** Run after the current read: what's asked for while drawing can't change state there and then. */
const later = (fn: () => void) => queueMicrotask(fn);

function me(): Me | null {
  const s = auth.current;
  return s.status === 'signedIn' ? { did: s.did, handle: s.handle } : null;
}

export const isSembleCollection = (uri: string) => parseAtUri(uri)?.collection === SEMBLE_COLLECTION;

/** Whether a collection is yours, so it can be changed here. Popfeed lists never are. */
export function isYours(uri: string): boolean {
  const m = me();
  return !!m && isSembleCollection(uri) && inRepo(uri, m);
}

// --- what's in a collection -----------------------------------------------------

export type Members = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; uris: string[] };

/** Someone else's Semble library or Popfeed lists, read once per session (or when asked again), by their DID. */
type Owned = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; lists: { uri: string; uris: string[] }[] };
const owners = new SvelteMap<string, Owned>();
const ownerKey = (repo: string, kind: string) => `${kind} ${repo}`;

/** Ask for an owner's lists, from a template or derived: the reading starts after, as state can't change there. */
function loadOwner(repo: string, kind: string) {
  const key = ownerKey(repo, kind);
  if (owners.has(key) || asked.has(key)) return;
  asked.add(key);
  queueMicrotask(() => {
    asked.delete(key);
    if (!owners.has(key)) readOwner(key, repo, kind);
  });
}

const asked = new Set<string>();

function readOwner(key: string, repo: string, kind: string) {
  owners.set(key, { state: 'loading' });
  void (async () => {
    try {
      const did = repo.startsWith('did:') ? repo : await resolveHandle(repo);
      if (kind === SEMBLE_COLLECTION) {
        const lib = await loadSembleLibrary(did);
        for (const [uri, card] of lib.cards) seed(uri, { type: 'card', card });
        owners.set(key, { state: 'ok', lists: lib.collections.map((c) => ({ uri: c.uri, uris: c.cardUris })) });
      } else {
        const lib = await loadPopfeedLibrary(did);
        for (const [uri, work] of lib.items) seed(uri, { type: 'popfeed', work });
        owners.set(key, { state: 'ok', lists: lib.lists.map((l) => ({ uri: l.uri, uris: l.itemUris })) });
      }
    } catch (err) {
      owners.set(key, { state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  })();
}

/** What's in a Semble collection or Popfeed list, newest reading of it. */
export function collectionMembers(uri: string): Members {
  const at = parseAtUri(uri);
  if (!at) return { state: 'error', message: 'Not a collection' };
  const m = me();
  if (m && inRepo(uri, m)) {
    if (at.collection === SEMBLE_COLLECTION) {
      later(() => ensureLoaded('semble'));
      if (library.sembleError && !library.semble) return { state: 'error', message: library.sembleError };
      const c = library.semble?.collections.find((x) => sameRecord(x.uri, uri));
      if (c) return { state: 'ok', uris: c.cardUris };
      return library.semble ? { state: 'error', message: 'This collection is gone' } : { state: 'loading' };
    }
    later(() => ensureLoaded('popfeed'));
    if (library.popfeedError && !library.popfeed) return { state: 'error', message: library.popfeedError };
    const l = library.popfeed?.lists.find((x) => sameRecord(x.uri, uri));
    if (l) return { state: 'ok', uris: l.itemUris };
    return library.popfeed ? { state: 'error', message: 'This list is gone' } : { state: 'loading' };
  }
  loadOwner(at.repo, at.collection);
  const o = owners.get(ownerKey(at.repo, at.collection));
  if (!o || o.state === 'loading') return { state: 'loading' };
  if (o.state === 'error') return o;
  const l = o.lists.find((x) => sameRecord(x.uri, uri));
  return l ? { state: 'ok', uris: l.uris } : { state: 'error', message: 'This collection is gone' };
}

/** Read a collection again from its owner's repo. */
export function refreshCollection(uri: string) {
  const at = parseAtUri(uri);
  if (!at) return;
  const m = me();
  if (m && inRepo(uri, m)) {
    if (at.collection === SEMBLE_COLLECTION) void loadSemble();
    else if (at.collection === POPFEED_LIST) void loadPopfeed();
    return;
  }
  owners.delete(ownerKey(at.repo, at.collection));
  chips.clear();
}

export function membersLoading(uri: string): boolean {
  const m = me();
  if (m && inRepo(uri, m)) return isSembleCollection(uri) ? library.sembleLoading : library.popfeedLoading;
  return collectionMembers(uri).state === 'loading';
}

// --- putting things on the canvas -------------------------------------------------

/** The card on this canvas that shows this record, if there is one. */
function cardOf(uri: string): CanvasNode | undefined {
  return board.canvas?.nodes.find((n) => isRef(n.content) && sameRecord(n.content.uri, uri));
}

/** Beside a card, to its right, where nothing is. */
function besideOf(host: CanvasNode, size: { w: number; h: number }) {
  return freeSpot({ x: host.x + host.w + 24, y: host.y }, size, board.canvas?.nodes ?? []);
}

function select(n: CanvasNode) {
  board.selected = [n.id];
  focusOn(n, 0.5);
}

/**
 * Show a collection's item on the canvas: the card already there, or a new
 * one beside the collection. Always a copy: the collection doesn't change.
 */
export function placeItem(hostId: string, uri: string) {
  const host = findNode(hostId);
  if (!host || !board.canvas) return;
  const there = cardOf(uri);
  if (there) return select(there);
  const { content, size } = cardFor({ kind: 'record', uri });
  const [id] = addNodes([{ content, ...besideOf(host, size), ...size }]);
  board.selected = [id];
}

/** Show a collection's own card: the one on the canvas, or a new one beside the card asking. */
export const placeCollection = placeItem;

/** Lay a collection's cards out beside it as a plain group: a copy, which you're free to rearrange. */
export function copyAsGroup(hostId: string) {
  const host = findNode(hostId);
  if (!host || host.content.$type !== RECORD_REF) return;
  const uri = host.content.uri;
  const list = collectionMembers(uri);
  if (list.state !== 'ok') return;
  const r = resolved(uri);
  const name = r.state === 'ok' ? (r.view.type === 'collection' ? r.view.name : r.view.type === 'popfeedList' ? r.view.list.name : '') : '';
  const box = { w: 260, h: 170 };
  const size = gridLayout(list.uris.length, { x: 0, y: 0 }, box).frame;
  const origin = besideOf(host, size);
  const { positions, frame } = gridLayout(list.uris.length, origin, box);
  const ids = addNodes([
    { content: collectionGroup(name), ...frame },
    ...list.uris.map((u, i) => ({ content: recordRef(u) as NodeContent, ...positions[i], ...box })),
  ]);
  for (const id of ids.slice(1)) updateNode(id, { parent: ids[0] });
  board.selected = ids.slice(0, 1);
  // It can land out of sight, past what's beside the collection: go to it.
  focusOn(frame, 0.7);
}

// --- which collections a card's page is in ---------------------------------------

/** What a card is of, as Semble would collect it: a Semble card, or a web page. Null when it can't be collected. */
export function collectable(n: CanvasNode | undefined): { cardUri?: string; page?: PageInfo } | null {
  if (!n) return null;
  const c = n.content;
  if (c.$type === LINK) {
    if (!/^https?:\/\//i.test(c.url)) return null;
    const meta = peekLink(c.url);
    return { page: { url: c.url, title: meta?.title, description: meta?.description, siteName: meta?.siteName, imageUrl: meta?.image } };
  }
  if (c.$type !== RECORD_REF && c.$type !== SPACE_RECORD_REF) return null;
  if (c.$type === RECORD_REF && parseAtUri(c.uri)?.collection === SEMBLE_CARD) {
    const r = resolved(c.uri);
    const card = r.state === 'ok' && r.view.type === 'card' ? r.view.card : null;
    if (card?.kind === 'note') return null;
    return {
      cardUri: c.uri,
      page: card?.url ? { url: card.url, title: card.title, description: card.description, siteName: card.site, imageUrl: card.image } : undefined,
    };
  }
  const r = resolved(c.uri);
  if (r.state !== 'ok') return null;
  const v = r.view;
  if (v.type === 'save' && v.save.url && /^https?:\/\//i.test(v.save.url)) {
    return { page: { url: v.save.url, title: v.save.title, description: v.save.description, siteName: v.save.domain, imageUrl: v.save.image } };
  }
  if (v.type === 'article' && v.article.url) {
    return { page: { url: v.article.url, title: v.article.title, description: v.article.description, siteName: v.article.site, imageUrl: v.article.cover } };
  }
  return null;
}

/** What a card is, for finding the collections it's in: a Semble card (notes too), or a page. */
function chipTarget(n: CanvasNode): { cardUri?: string; url?: string } | null {
  if (n.content.$type === RECORD_REF && parseAtUri(n.content.uri)?.collection === SEMBLE_CARD) {
    const r = resolved(n.content.uri);
    return { cardUri: n.content.uri, url: r.state === 'ok' && r.view.type === 'card' ? r.view.card.url : undefined };
  }
  const what = collectable(n);
  return what ? { url: what.page?.url } : null;
}

/** Your collections that hold this card's page (or the card itself, for a note). */
export function yourCollectionsOf(n: CanvasNode): CollectionSummary[] {
  const m = me();
  const target = chipTarget(n);
  if (!m || !target || !library.semble) return [];
  return collectionsHolding(library.semble.collections, yourCardsOf(library.semble.cards, target, m));
}

/** Anyone's collections that hold a Semble card, from the backlink index (links in other repos than yours). */
type Chips = { state: 'loading' } | { state: 'ok'; uris: string[] } | { state: 'error' };
const chips = new SvelteMap<string, Chips>();
/** Bounds on one card's lookup: a much-collected card can be in hundreds. */
const MAX_LINKS = 12;

function othersCollections(cardUri: string): string[] {
  const hit = chips.get(cardUri);
  if (hit) return hit.state === 'ok' ? hit.uris : [];
  if (asked.has(cardUri)) return [];
  asked.add(cardUri);
  queueMicrotask(() => {
    asked.delete(cardUri);
    if (!chips.has(cardUri)) lookUp(cardUri);
  });
  return [];
}

function lookUp(cardUri: string) {
  chips.set(cardUri, { state: 'loading' });
  void (async () => {
    try {
      const at = parseAtUri(cardUri);
      const did = at && !at.repo.startsWith('did:') ? await resolveHandle(at.repo) : at?.repo;
      const subject = at && did ? `at://${did}/${at.collection}/${at.rkey}` : cardUri;
      const links = await backlinks(fetch, subject, `${SEMBLE_COLLECTION_LINK}:card.uri`, MAX_LINKS);
      const found = await Promise.all(
        links.map(async (l) => {
          try {
            const v = await getRecord<SembleLinkValue>(fetch, l);
            const c = v.collection?.uri;
            return c && parseAtUri(c)?.collection === SEMBLE_COLLECTION ? c : null;
          } catch {
            return null;
          }
        }),
      );
      chips.set(cardUri, { state: 'ok', uris: [...new Set(found.filter((u): u is string => !!u))] });
    } catch {
      chips.set(cardUri, { state: 'error' });
    }
  })();
}

/**
 * The collections a card is in, for its chips: yours that hold its page,
 * then anyone else's that hold the card itself. Addresses only; each chip
 * reads its own name.
 */
export function collectionsOf(n: CanvasNode): string[] {
  const target = chipTarget(n);
  if (!target) return [];
  later(() => ensureLoaded('semble'));
  const m = me();
  const out = yourCollectionsOf(n).map((c) => c.uri);
  // Links in your repo come from your library (fresher than the index, and changed here); the rest from the index.
  if (target.cardUri) {
    for (const u of othersCollections(target.cardUri)) {
      if (m && inRepo(u, m)) continue;
      if (!out.some((x) => sameRecord(x, u))) out.push(u);
    }
  }
  return out;
}

// --- changing your collections ------------------------------------------------------

/** Collections with a change under way, so a second click can't race the first. */
export const busy = new SvelteMap<string, true>();

function needsGrant(): boolean {
  const s = auth.current;
  if (s.status !== 'signedIn' || s.collections) return false;
  notify('Canvas needs your permission to change your Semble collections.', { label: 'Allow', run: () => void connectCollections() });
  return true;
}

async function yourLibrary() {
  if (!library.semble) await loadSemble();
  if (!library.semble) throw new Error(library.sembleError ?? 'Couldn’t read your Semble library');
  return library.semble;
}

function yourCollection(lib: { collections: CollectionSummary[] }, uri: string): CollectionSummary {
  const c = lib.collections.find((x) => sameRecord(x.uri, uri));
  if (!c) throw new Error('Only your own Semble collections can be changed here');
  return c;
}

const rkeyOf = (uri: string) => parseAtUri(uri)!.rkey;

async function run(collectionUri: string, work: () => Promise<void>) {
  if (busy.has(collectionUri)) return;
  busy.set(collectionUri, true);
  try {
    await work();
  } catch (err) {
    notify(`Couldn’t change the collection: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    busy.delete(collectionUri);
  }
}

/** Your card for a page, made if you have none: Semble collects only cards in your own library. */
async function cardToCollect(what: { cardUri?: string; page?: PageInfo }): Promise<{ card: StrongRef; made: boolean }> {
  const m = requireSession();
  const lib = await yourLibrary();
  const have = yourCardFor(lib.cards, { cardUri: what.cardUri, url: what.page?.url }, m);
  if (have) return { card: { uri: have.uri, cid: have.cid }, made: false };
  let page = what.page;
  let original: StrongRef | undefined;
  if (what.cardUri) {
    // Someone else's card: yours copies it and names it as the original.
    const theirs = await getPublicRecord<SembleCardValue>(what.cardUri);
    original = { uri: theirs.uri, cid: theirs.cid };
    const s = summarizeCard(theirs);
    if (s.kind === 'url' && s.url) page = { url: s.url, title: s.title, description: s.description, siteName: s.site, imageUrl: s.image };
  }
  if (!page?.url) throw new Error('Semble collects web pages; this card has no address');
  const now = new Date().toISOString();
  const record = cardRecord(page, now, original);
  const res = await xrpcPost<{ uri: string; cid: string }>(m.session, 'com.atproto.repo.createRecord', { repo: m.did, collection: SEMBLE_CARD, record });
  const summary = summarizeCard({ uri: res.uri, cid: res.cid, value: record as SembleCardValue });
  lib.cards.set(res.uri, summary);
  seed(res.uri, { type: 'card', card: summary });
  return { card: { uri: res.uri, cid: res.cid }, made: true };
}

/** Put a card's page in one of your collections. */
export function addToCollection(collectionUri: string, nodeId: string): Promise<void> {
  if (needsGrant()) return Promise.resolve();
  return run(collectionUri, async () => {
    const what = collectable(findNode(nodeId));
    if (!what) throw new Error('Semble can’t collect this card');
    const m = requireSession();
    const lib = await yourLibrary();
    const col = yourCollection(lib, collectionUri);
    const { card, made } = await cardToCollect(what);
    if (col.cardUris.some((u) => sameRecord(u, card.uri))) return;
    const now = new Date().toISOString();
    const res = await xrpcPost<{ uri: string }>(m.session, 'com.atproto.repo.createRecord', {
      repo: m.did,
      collection: SEMBLE_COLLECTION_LINK,
      record: linkRecord(col, card, m.did, now),
    });
    col.cardUris.push(card.uri);
    notify(`Added to ${col.name}`, { label: 'Undo', run: () => void undoAdd(col.uri, res.uri, card.uri, made) });
  });
}

function undoAdd(collectionUri: string, linkUri: string, cardUri: string, made: boolean) {
  return run(collectionUri, async () => {
    const m = requireSession();
    await xrpcPost(m.session, 'com.atproto.repo.deleteRecord', { repo: m.did, collection: SEMBLE_COLLECTION_LINK, rkey: rkeyOf(linkUri) });
    const lib = await yourLibrary();
    if (made) {
      await xrpcPost(m.session, 'com.atproto.repo.deleteRecord', { repo: m.did, collection: SEMBLE_CARD, rkey: rkeyOf(cardUri) });
      lib.cards.delete(cardUri);
    }
    const col = yourCollection(lib, collectionUri);
    col.cardUris = col.cardUris.filter((u) => !sameRecord(u, cardUri));
    notify('Undone');
  });
}

/**
 * Take a page out of one of your collections: every link of yours that puts
 * one of `cardUris` in it goes. The cards stay in your Semble library.
 */
export function removeFromCollection(collectionUri: string, cardUris: string[]): Promise<void> {
  if (needsGrant()) return Promise.resolve();
  return run(collectionUri, async () => {
    const m = requireSession();
    const lib = await yourLibrary();
    const col = yourCollection(lib, collectionUri);
    const mine = await listPublicRecords<SembleLinkValue>(m.did, SEMBLE_COLLECTION_LINK);
    const gone = linksToRemove(mine, col.uri, cardUris);
    for (const l of gone) {
      await xrpcPost(m.session, 'com.atproto.repo.deleteRecord', { repo: m.did, collection: SEMBLE_COLLECTION_LINK, rkey: rkeyOf(l.uri) });
    }
    const before = col.cardUris;
    col.cardUris = col.cardUris.filter((u) => !cardUris.some((c) => sameRecord(u, c)));
    notify(`Removed from ${col.name}`, {
      label: 'Undo',
      run: () =>
        void run(collectionUri, async () => {
          for (const l of gone) {
            await xrpcPost(m.session, 'com.atproto.repo.putRecord', { repo: m.did, collection: SEMBLE_COLLECTION_LINK, rkey: rkeyOf(l.uri), record: l.value });
          }
          const now = yourCollection(await yourLibrary(), collectionUri);
          now.cardUris = [...new Set([...now.cardUris, ...before.filter((u) => cardUris.some((c) => sameRecord(u, c)))])];
          notify('Undone');
        }),
    });
  });
}

/** Your Semble collections, for Add to collection, loading them if they aren't yet. */
export function yourCollections(): CollectionSummary[] {
  later(() => ensureLoaded('semble'));
  return library.semble?.collections ?? [];
}

