/**
 * Semble collections, Popfeed lists, Skyboard boards and Lichen wikis on a canvas: a card that
 * lists what's in one, read live. Where a card sits never says what's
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
import { LICHEN_WIKI, POPFEED_LIST, SEMBLE_CARD, SEMBLE_COLLECTION, SEMBLE_COLLECTION_LINK, SKYBOARD_BOARD } from '../nsid';
import { loadPopfeedLibrary } from '../sources/popfeed';
import { loadSembleLibrary, summarizeCard, type CollectionSummary, type SembleCardValue, type SembleLinkValue } from '../sources/semble';
import { readBoard } from '../sources/skyboard';
import { readWiki } from '../sources/lichen';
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
import { GROUP, gridLayout, isRef, LINK, recordRef, RECORD_REF, SPACE_RECORD_REF, type CanvasNode, type NodeContent } from './model';
import { forget, peekLink, peekResolved, resolved, seed } from './resolve.svelte';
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

/** Whether a collection is yours, so it can be changed here. Nothing else ever is. */
export function isYours(uri: string): boolean {
  const m = me();
  return !!m && isSembleCollection(uri) && inRepo(uri, m);
}

// --- what's in a collection -----------------------------------------------------

export type Members = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; uris: string[]; sections?: Section[]; partial?: boolean; rows?: Map<string, Row> };
/** What to call something in the list before it's been read: a wiki's notes are listed without their text. */
export type Row = { title: string; href: string };
/** A board's column: its name and what's in it. `uris` holds every section's, in order. */
export type Section = { name: string; uris: string[] };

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

/** Skyboard boards and Lichen wikis by address, yours too: what's in one can be in several people's repos. */
const spread = new SvelteMap<string, Members>();
/** Each one's latest read, so a slower earlier one can't replace it, and what it last listed. */
const spreadReads = new Map<string, symbol>();
const spreadListed = new Map<string, string[]>();

const isSpread = (collection: string | undefined) => collection === SKYBOARD_BOARD || collection === LICHEN_WIKI;

function loadSpread(uri: string, fresh = false) {
  const read = Symbol();
  spreadReads.set(uri, read);
  const latest = () => spreadReads.get(uri) === read;
  spread.set(uri, { state: 'loading' });
  (parseAtUri(uri)?.collection === LICHEN_WIKI ? readNotes(uri) : readTasks(uri, fresh)).then(
    ({ show, members }) => {
      if (!latest()) return;
      show();
      // Something that has left it: its card is read again, to say what it is now.
      const now = new Set(members.uris);
      for (const u of spreadListed.get(uri) ?? []) if (!now.has(u)) forget(u);
      spreadListed.set(uri, members.uris);
      spread.set(uri, members);
    },
    (err) => {
      if (latest()) spread.set(uri, { state: 'error', message: err instanceof Error ? err.message : String(err) });
    },
  );
}

/** What was read, and `show`, which gives the cards on the canvas what's new in it. */
type Spread = { show: () => void; members: Extract<Members, { state: 'ok' }> };

async function readTasks(uri: string, fresh: boolean): Promise<Spread> {
  const { board: b, columns, tasks, partial } = await readBoard(uri, fresh);
  return {
    show() {
      seed(uri, { type: 'skyboardBoard', board: b });
      for (const [u, task] of tasks) seed(u, { type: 'skyboard', task });
    },
    members: { state: 'ok', uris: columns.flatMap((c) => c.uris), sections: columns, partial },
  };
}

async function readNotes(uri: string): Promise<Spread> {
  const { wiki, notes, partial } = await readWiki(uri);
  return {
    show() {
      seed(uri, { type: 'lichenWiki', wiki });
      // A note edited since its card was read, or whose card couldn't be, is read again.
      for (const n of notes) {
        const r = peekResolved(n.uri);
        if (r?.state === 'error' || (r?.state === 'ok' && r.view.type === 'article' && r.view.article.wiki?.revision !== n.revision)) forget(n.uri);
      }
    },
    members: { state: 'ok', uris: notes.map((n) => n.uri), partial, rows: new Map(notes.map((n) => [n.uri, { title: n.title, href: n.url }])) },
  };
}

/** What's in a Semble collection, Popfeed list, Skyboard board or Lichen wiki, newest reading of it. */
export function collectionMembers(uri: string): Members {
  const at = parseAtUri(uri);
  if (!at) return { state: 'error', message: 'Not a collection' };
  if (isSpread(at.collection)) {
    const hit = spread.get(uri);
    if (!hit) later(() => spread.has(uri) || loadSpread(uri));
    return hit ?? { state: 'loading' };
  }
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

/** Read a collection again. */
export function refreshCollection(uri: string) {
  const at = parseAtUri(uri);
  if (!at) return;
  if (isSpread(at.collection)) return loadSpread(uri, true);
  const m = me();
  if (m && inRepo(uri, m)) {
    if (at.collection === SEMBLE_COLLECTION) void loadSemble();
    else if (at.collection === POPFEED_LIST) void loadPopfeed();
    return;
  }
  owners.delete(ownerKey(at.repo, at.collection));
}

export function membersLoading(uri: string): boolean {
  const m = me();
  if (m && inRepo(uri, m) && !isSpread(parseAtUri(uri)?.collection)) return isSembleCollection(uri) ? library.sembleLoading : library.popfeedLoading;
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

/**
 * Give a group that was once a collection's frame (migrateCollectionFrames)
 * the collection's name, once it's known, so the name is stored with the next
 * save. Not an edit of yours: nothing to undo, and nothing saved by itself.
 */
export function nameMigratedGroup(id: string, name: string) {
  const n = findNode(id);
  if (!n || n.content.$type !== GROUP || n.content.label || !n.fromCollection) return;
  n.content = collectionGroup(name);
  delete n.fromCollection;
}

/** Lay a collection's cards out beside it as a plain group: a copy, which you're free to rearrange. */
export function copyAsGroup(hostId: string) {
  const host = findNode(hostId);
  if (!host || host.content.$type !== RECORD_REF) return;
  const uri = host.content.uri;
  const list = collectionMembers(uri);
  if (list.state !== 'ok') return;
  const r = resolved(uri);
  const name = r.state === 'ok' ? (r.view.type === 'collection' ? r.view.name : r.view.type === 'popfeedList' ? r.view.list.name : r.view.type === 'skyboardBoard' ? r.view.board.name : r.view.type === 'lichenWiki' ? r.view.wiki.name : '') : '';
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
  if (v.type === 'bookmark' && v.bookmark.url) {
    const { url, title, description, site, image } = v.bookmark;
    const meta = peekLink(url);
    return { page: { url, title: title ?? meta?.title, description: description ?? meta?.description, siteName: meta?.siteName ?? site, imageUrl: image ?? meta?.image } };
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

/** Requests to the public indexes in flight at once, across every card: a canvas of many cards mustn't set off a burst. */
const indexSlots = { active: 0, waiting: [] as (() => void)[] };
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (indexSlots.active >= 6) await new Promise<void>((go) => indexSlots.waiting.push(go));
  indexSlots.active++;
  try {
    return await work();
  } finally {
    indexSlots.active--;
    indexSlots.waiting.shift()?.();
  }
}
const slotted = ((input: RequestInfo | URL, init?: RequestInit) => slot(() => fetch(input, init))) as typeof fetch;

/**
 * The collections whose links name this card, as Semble writes them: the card
 * in the collector's own library (`card`), or, when someone collected a copy of
 * it, the card it was copied from (`originalCard`). Only a link written by the
 * collection's owner counts: anyone can write a link, but Semble honours only
 * the owner's (and collaborators', which this leaves out).
 */
function lookUp(cardUri: string) {
  chips.set(cardUri, { state: 'loading' });
  void (async () => {
    try {
      const at = parseAtUri(cardUri);
      const did = at && !at.repo.startsWith('did:') ? await resolveHandle(at.repo) : at?.repo;
      const subject = at && did ? `at://${did}/${at.collection}/${at.rkey}` : cardUri;
      const [direct, copied] = await Promise.all([
        backlinks(slotted, subject, `${SEMBLE_COLLECTION_LINK}:card.uri`, MAX_LINKS),
        backlinks(slotted, subject, `${SEMBLE_COLLECTION_LINK}:originalCard.uri`, MAX_LINKS).catch(() => [] as string[]),
      ]);
      const links = [...new Set([...direct, ...copied])].slice(0, MAX_LINKS);
      const found = await Promise.all(
        links.map(async (l) => {
          try {
            const v = await getRecord<SembleLinkValue>(slotted, l);
            const c = v.collection?.uri;
            const owner = c ? parseAtUri(c) : null;
            if (!owner || owner.collection !== SEMBLE_COLLECTION) return null;
            return owner.repo === parseAtUri(l)?.repo ? c! : null;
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

/** A collection's key for `busy`: its kind and record key (only your own are changed, so the repo is yours). */
const busyKey = (uri: string) => {
  const at = parseAtUri(uri);
  return at ? `${at.collection}/${at.rkey}` : uri;
};
/** Collections with a change under way or waiting, for their spinners and to keep their buttons still. */
const busy = new SvelteMap<string, number>();
export const isBusy = (uri: string) => (busy.get(busyKey(uri)) ?? 0) > 0;

function needsGrant(): boolean {
  const s = auth.current;
  if (s.status !== 'signedIn' || s.collections) return false;
  notify('Canvas needs your permission to change your Semble collections. Try again once it has it.', { label: 'Allow', run: () => void connectCollections() });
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

/**
 * Every change to your collections runs one at a time, in order, Undo
 * included: two quick adds of the same page can't each make a card of it,
 * and an Undo waits for the change before it rather than being dropped.
 */
let queue: Promise<void> = Promise.resolve();
function run(collectionUri: string, work: () => Promise<void>): Promise<void> {
  const key = busyKey(collectionUri);
  busy.set(key, (busy.get(key) ?? 0) + 1);
  const next = queue.then(async () => {
    try {
      await work();
    } catch (err) {
      notify(`Couldn’t change the collection: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      const left = (busy.get(key) ?? 1) - 1;
      if (left > 0) busy.set(key, left);
      else busy.delete(key);
    }
  });
  queue = next;
  return next;
}

const deleteRecord = (m: { session: Parameters<typeof xrpcPost>[0]; did: string }, collection: string, uri: string) =>
  xrpcPost(m.session, 'com.atproto.repo.deleteRecord', { repo: m.did, collection, rkey: rkeyOf(uri) });

/**
 * Your card for a page, made if you have none: Semble collects only cards in
 * your own library. `original` is the card yours copies, when it's someone else's.
 */
async function cardToCollect(what: { cardUri?: string; page?: PageInfo }): Promise<{ card: StrongRef; made: boolean; original?: StrongRef }> {
  const m = requireSession();
  const lib = await yourLibrary();
  const have = yourCardFor(lib.cards, { cardUri: what.cardUri, url: what.page?.url }, m);
  if (have) return { card: { uri: have.uri, cid: have.cid }, made: false };
  if (what.cardUri && inRepo(what.cardUri, m)) {
    // Yours, but made since your library was read: collect it as it is.
    const rec = await getPublicRecord<SembleCardValue>(what.cardUri);
    lib.cards.set(rec.uri, summarizeCard(rec));
    return { card: { uri: rec.uri, cid: rec.cid }, made: false };
  }
  let page = what.page;
  let original: StrongRef | undefined;
  if (what.cardUri) {
    // Someone else's card: yours copies it and names it as the original.
    const theirs = await getPublicRecord<SembleCardValue>(what.cardUri);
    original = { uri: theirs.uri, cid: theirs.cid };
    const s = summarizeCard(theirs);
    page = s.kind === 'url' && s.url ? { url: s.url, title: s.title, description: s.description, siteName: s.site, imageUrl: s.image } : undefined;
  }
  if (!page?.url || !/^https?:\/\//i.test(page.url)) throw new Error('Semble collects web pages; this card has no web address');
  const now = new Date().toISOString();
  const record = cardRecord(page, now, original);
  const res = await xrpcPost<{ uri: string; cid: string }>(m.session, 'com.atproto.repo.createRecord', { repo: m.did, collection: SEMBLE_CARD, record });
  const summary = summarizeCard({ uri: res.uri, cid: res.cid, value: record as SembleCardValue });
  lib.cards.set(res.uri, summary);
  seed(res.uri, { type: 'card', card: summary });
  return { card: { uri: res.uri, cid: res.cid }, made: true, original };
}

/** Put a card's page in one of your collections. */
export function addToCollection(collectionUri: string, nodeId: string): Promise<void> {
  if (needsGrant()) return Promise.resolve();
  // What it is now, before the queue: the card may be gone or changed by the time its turn comes.
  const what = collectable(findNode(nodeId));
  return run(collectionUri, async () => {
    if (!what) throw new Error('Semble can’t collect this card');
    const m = requireSession();
    const lib = await yourLibrary();
    const col = yourCollection(lib, collectionUri);
    const already = yourCardsOf(lib.cards, { cardUri: what.cardUri, url: what.page?.url }, m);
    if (col.cardUris.some((u) => already.some((y) => sameRecord(u, y)))) return;
    const { card, made, original } = await cardToCollect(what);
    const now = new Date().toISOString();
    let res: { uri: string };
    try {
      res = await xrpcPost<{ uri: string }>(m.session, 'com.atproto.repo.createRecord', {
        repo: m.did,
        collection: SEMBLE_COLLECTION_LINK,
        record: linkRecord(col, card, m.did, now, original),
      });
    } catch (err) {
      // Don't leave a card made only for this behind in your public library.
      if (made) {
        await deleteRecord(m, SEMBLE_CARD, card.uri).catch(() => {});
        lib.cards.delete(card.uri);
      }
      throw err;
    }
    col.cardUris.push(card.uri);
    notify(`Added to ${col.name}`, { label: 'Undo', run: () => void undoAdd(col.uri, res.uri, card.uri, made) });
  });
}

function undoAdd(collectionUri: string, linkUri: string, cardUri: string, made: boolean) {
  return run(collectionUri, async () => {
    const m = requireSession();
    await deleteRecord(m, SEMBLE_COLLECTION_LINK, linkUri);
    const lib = await yourLibrary();
    const col = yourCollection(lib, collectionUri);
    col.cardUris = col.cardUris.filter((u) => !sameRecord(u, cardUri));
    // The card made for it goes too, unless another collection has taken it since.
    if (made && !lib.collections.some((c) => c.cardUris.some((u) => sameRecord(u, cardUri)))) {
      await deleteRecord(m, SEMBLE_CARD, cardUri);
      lib.cards.delete(cardUri);
      // `cards` is a plain Map: this tells what's worked out from it (cardKinds.svelte.ts) to look again.
      col.cardUris = [...col.cardUris];
    }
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
    const leaving = col.cardUris.filter((u) => cardUris.some((c) => sameRecord(u, c)));
    if (!leaving.length) return;
    const mine = await listPublicRecords<SembleLinkValue>(m.did, SEMBLE_COLLECTION_LINK);
    const gone = linksToRemove(mine, col.uri, leaving);
    if (!gone.length) throw new Error('none of your links puts it there (someone you collect with may have added it)');
    for (const l of gone) await deleteRecord(m, SEMBLE_COLLECTION_LINK, l.uri);
    col.cardUris = col.cardUris.filter((u) => !leaving.includes(u));
    notify(`Removed from ${col.name}`, {
      label: 'Undo',
      run: () =>
        void run(collectionUri, async () => {
          for (const l of gone) {
            await xrpcPost(m.session, 'com.atproto.repo.putRecord', { repo: m.did, collection: SEMBLE_COLLECTION_LINK, rkey: rkeyOf(l.uri), record: l.value });
          }
          const now = yourCollection(await yourLibrary(), collectionUri);
          now.cardUris = [...new Set([...now.cardUris, ...leaving])];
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

