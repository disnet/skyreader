/**
 * Backlinks on a card: the records that point at the card's page or record
 * (see sources/backlinks.ts), fetched when asked for and kept for the
 * session, and putting one of them on the canvas joined to the card.
 */

import { SvelteMap } from 'svelte/reactivity';
import { atUri, parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import { library } from '../library.svelte';
import { sameArticle } from '../sources/passage';
import type { SavedValue, SpaceItem } from '../sources/skyreader';
import { BSKY_PROFILE } from '../nsid';
import { fetchBacklinks, type Backlink, type BacklinksResult } from '../sources/backlinks';
import { resolveHandle } from '../atproto/identity';
import { cardSpellings } from '../sources/sembleCardConnections';
import { freeSpot, insertPayload, sizeFor } from './insert';
import { isRef, type CanvasNode } from './model';
import { resolved } from './resolve.svelte';
import { joined, nodeUrl } from './sembleLinks.svelte';
import { addEdge, board, findNode, updateEdge } from './store.svelte';

/** What to ask the index about for a card, and the card's own records (which link its own page). */
export interface Subjects {
  key: string;
  subjects: string[];
  self: string[];
}

/**
 * The addresses something could link a card by: its page (as spelled with
 * and without a trailing slash), its record's at:// address, or for a
 * profile the account's DID. Nothing for notes, groups and canvases.
 */
export function nodeSubjects(n: CanvasNode): Subjects | null {
  const subjects: string[] = [];
  const self: string[] = [];
  if (isRef(n.content)) {
    // Its page is known once it's read: until then, so the lookup isn't made twice with different addresses, there's nothing to ask.
    if (resolved(n.content.uri).state === 'loading') return null;
    self.push(n.content.uri);
    const at = parseAtUri(n.content.uri);
    // A profile is linked by the account's DID; anything else by its record's address (made DID-form before asking).
    if (at) subjects.push(at.collection === BSKY_PROFILE ? at.repo : n.content.uri);
  }
  const url = nodeUrl(n);
  if (url) subjects.push(...cardSpellings(url));
  return subjects.length ? { key: subjects.join(' '), subjects, self } : null;
}

/** The index keys records and accounts by DID: a record saved under a handle is asked about as its DID form. */
async function didForm(subject: string): Promise<string> {
  if (subject.startsWith('at://')) {
    const at = parseAtUri(subject);
    if (!at || at.repo.startsWith('did:')) return subject;
    const did = await resolveHandle(at.repo).catch(() => null);
    return did ? atUri(did, at.collection, at.rkey) : subject;
  }
  if (subject.startsWith('did:') || /^https?:/i.test(subject)) return subject;
  // A profile saved under a handle.
  return resolveHandle(subject).catch(() => subject);
}

async function lookup(s: Subjects): Promise<BacklinksResult> {
  const subjects = await Promise.all(s.subjects.map(didForm));
  const self = [...new Set([...s.self, ...(await Promise.all(s.self.map(didForm)))])];
  return fetchBacklinks([...new Set(subjects)], self);
}

export type BacklinksState = { state: 'loading' } | { state: 'error'; message: string } | ({ state: 'ok' } & BacklinksResult);

const cache = new SvelteMap<string, BacklinksState>();

/** A card's backlinks, fetched the first time they're asked for. */
export function cardBacklinks(s: Subjects): BacklinksState {
  const hit = cache.get(s.key);
  if (hit) return hit;
  const loading: BacklinksState = { state: 'loading' };
  queueMicrotask(() => {
    if (cache.get(s.key) !== undefined) return;
    cache.set(s.key, loading);
    lookup(s).then(
      (r) => cache.set(s.key, { state: 'ok', ...r }),
      (err) => cache.set(s.key, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/** Peek without fetching, for the count on a card's button. */
export function knownBacklinks(key: string): BacklinksState | undefined {
  return cache.get(key);
}

/** Ask again, e.g. after a failure. */
export function refetchBacklinks(key: string) {
  cache.delete(key);
}

/**
 * Your Skyreader saves of the card's page, newest first, leaving out the card
 * itself when it is one. Read from the saves already loaded: the panel loads
 * them when it opens. Saves are private (in your saved space), so the
 * backlink index never sees them; they're matched by address instead.
 */
export function yourSaves(url: string | undefined, self: string[] = []): SpaceItem<SavedValue>[] {
  if (!url) return [];
  return library.saves.filter((s) => !self.includes(s.uri) && sameArticle(s.value.url, url));
}

/** A save as a backlink row: yours, and of the same page. */
export function saveBacklink(s: SpaceItem<SavedValue>, me: string): Backlink {
  return { uri: s.uri, group: 'save', relations: ['card'], author: { did: me } };
}

/**
 * The card on this canvas that shows this record, if there is one. Backlinks
 * come DID-form; a card may hold the same record under a handle, so the
 * collection and record key decide when the repo is a handle.
 */
export function cardForRecord(uri: string, except?: string): CanvasNode | undefined {
  const want = parseAtUri(uri);
  return board.canvas?.nodes.find((n) => {
    if (n.id === except || !isRef(n.content)) return false;
    if (n.content.uri === uri) return true;
    const at = parseAtUri(n.content.uri);
    return !!want && !!at && !at.repo.startsWith('did:') && at.collection === want.collection && at.rkey === want.rkey;
  });
}

/** Join the record's card to the card it points at. */
export function joinBacklink(cardId: string, otherId: string, b: Backlink) {
  if (joined(cardId, otherId)) return;
  const edge = addEdge(otherId, cardId);
  // A collection just holds it, and your save, or a bookmark, is of the same page: none references it.
  if (edge && b.group !== 'collection' && b.group !== 'save' && b.group !== 'bookmark') updateEdge(edge.id, { connectionType: 'REFERENCES' });
}

/**
 * Put a backlinking record on the canvas, joined to the card. Dropped, it
 * lands where it was dropped; clicked, it goes beside the card. If it's on the
 * canvas already, the two are just joined.
 */
export function placeBacklink(cardId: string, b: Backlink, at?: { x: number; y: number }): string | null {
  const card = findNode(cardId);
  const space = !!parseSpaceRecordUri(b.uri);
  if (!card || !board.canvas || (!space && !parseAtUri(b.uri))) return null;
  const existing = cardForRecord(b.uri, cardId);
  if (existing) {
    joinBacklink(cardId, existing.id, b);
    board.selected = [existing.id];
    return existing.id;
  }
  const spot = at ?? freeSpot({ x: card.x + card.w + 80, y: card.y }, sizeFor(b.uri), board.canvas.nodes);
  const [id] = insertPayload(space ? { kind: 'space', uri: b.uri } : { kind: 'record', uri: b.uri }, spot, { exact: true });
  if (id) joinBacklink(cardId, id, b);
  return id ?? null;
}
