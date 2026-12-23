/**
 * Semble connections on a card: everyone's public connections from the web
 * page a card shows to other pages, fetched when asked for and kept for the
 * session, and putting one of those pages on the canvas joined to the card by
 * a connection of the same kind.
 */

import { SvelteMap } from 'svelte/reactivity';
import { fetchPageConnections, urlKey, webUrl, type ConnectionsResult, type PageConnection } from '../sources/sembleConnections';
import { connectionType } from './connectionTypes';
import { addLink } from '../ui.svelte';
import { EDGE_NOTE_MAX, isRef, LINK, type CanvasNode } from './model';
import { resolved, type View } from './resolve.svelte';
import { freeSpot } from './insert';
import { auth } from '../atproto/auth.svelte';
import { findOwnConnection } from './share.svelte';
import { addEdge, board, findNode, updateEdge } from './store.svelte';

/** The web page a card stands for, when it has one Semble could know. */
export function nodeUrl(n: CanvasNode): string | undefined {
  if (n.content.$type === LINK) return n.content.url;
  if (!isRef(n.content)) return undefined;
  const r = resolved(n.content.uri);
  return r.state === 'ok' ? viewUrl(r.view) : undefined;
}

/** The web page a record is of, or is at. */
export function viewUrl(v: View): string | undefined {
  const url = (() => {
    switch (v.type) {
      case 'card':
        return v.card.url;
      case 'save':
        return v.save.url;
      case 'article':
        return v.article.url;
      case 'post':
        return v.post.url;
      case 'book':
        return v.book.url;
      default:
        return undefined;
    }
  })();
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

export type ConnectionsState = { state: 'loading' } | { state: 'error'; message: string } | ({ state: 'ok' } & ConnectionsResult);

const cache = new SvelteMap<string, ConnectionsState>();

/** A page's connections, fetched the first time they're asked for. */
export function pageConnections(url: string): ConnectionsState {
  const hit = cache.get(url);
  if (hit) return hit;
  const loading: ConnectionsState = { state: 'loading' };
  queueMicrotask(() => {
    if (cache.get(url) !== undefined) return;
    cache.set(url, loading);
    fetchPageConnections(url).then(
      (r) => cache.set(url, { state: 'ok', ...r }),
      (err) => cache.set(url, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/** Ask Semble again, e.g. after a failure. */
export function refetchConnections(url: string) {
  cache.delete(url);
}

/**
 * Cards placed from a connection, by the page's key: the card can end up with
 * another address than Semble's (tracking bits tidied away, or the record the
 * page turned out to be), and it should still count as that page.
 */
const placed = new Map<string, string>();

/** The card on this canvas that shows this page, if there is one. */
export function cardForUrl(url: string, except?: string): CanvasNode | undefined {
  const key = urlKey(url);
  const known = placed.get(key);
  const hit = known && known !== except ? findNode(known) : undefined;
  if (hit) return hit;
  return board.canvas?.nodes.find((n) => {
    if (n.id === except) return false;
    const u = nodeUrl(n);
    return u !== undefined && urlKey(u) === key;
  });
}

/** Whether the card and the page are already joined on the canvas. */
export function joined(cardId: string, otherId: string): boolean {
  return !!board.canvas?.edges.some((e) => (e.from === cardId && e.to === otherId) || (e.from === otherId && e.to === cardId));
}

/**
 * Join two cards as the Semble connection does: same direction, kind and note.
 * The line stays that connection: only its author can change what it says
 * (share.svelte.ts), so your own is joined once its record has been found.
 */
export async function joinAs(cardId: string, otherId: string, c: PageConnection) {
  if (joined(cardId, otherId)) return;
  const me = auth.current.status === 'signedIn' ? auth.current.did : undefined;
  const canvas = board.canvas;
  const own = c.curator.did === me ? await findOwnConnection(c) : null;
  // Another canvas now, or a card went, or they were joined meanwhile.
  if (board.canvas !== canvas || !findNode(cardId) || !findNode(otherId) || joined(cardId, otherId)) return;
  // Yours may have changed since Semble was asked; the record is what counts.
  const { type: kind, note } = own ?? c;
  const [from, to] = c.direction === 'out' ? [cardId, otherId] : [otherId, cardId];
  const edge = addEdge(from, to);
  // A kind this build doesn't know would draw as nothing, and couldn't be picked again.
  const type = connectionType(kind) ? kind : undefined;
  if (edge) updateEdge(edge.id, { connectionType: type, note: note?.slice(0, EDGE_NOTE_MAX), sembleBy: c.curator.did, semble: own?.uri });
}

/**
 * Put the page at the other end of a connection on the canvas, joined to the
 * card. Dropped, it lands where it was dropped; clicked, it goes beside the
 * card. If the page is on the canvas already, the two are just joined.
 */
export async function placeConnection(cardId: string, c: PageConnection, at?: { x: number; y: number }): Promise<string | null> {
  const card = findNode(cardId);
  if (!card || !board.canvas || !webUrl(c.other.url)) return null;
  const existing = cardForUrl(c.other.url, cardId);
  if (existing) {
    await joinAs(cardId, existing.id, c);
    board.selected = [existing.id];
    return existing.id;
  }
  const rkey = board.rkey;
  // Beside the card, clear of what's there (the card's real size is only known once the page is read).
  const spot = at ?? freeSpot({ x: card.x + card.w + 80, y: card.y }, { w: 280, h: 170 }, board.canvas.nodes);
  const ids = await addLink(c.other.url, spot).catch(() => [] as string[]);
  // The card went, or this is another canvas now.
  if (!ids.length || board.rkey !== rkey) return ids[0] ?? null;
  placed.set(urlKey(c.other.url), ids[0]);
  if (findNode(cardId)) await joinAs(cardId, ids[0], c);
  return ids[0];
}
