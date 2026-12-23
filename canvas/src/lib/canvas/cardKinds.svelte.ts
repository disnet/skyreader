/**
 * The other kinds of card the same web page could be: your Skyreader save of
 * it, your Semble card, the record it is (an article or a post), or a plain
 * link. A card can be swapped for any of them in place, keeping its spot,
 * colour, notes and connections.
 */

import { SvelteMap } from 'svelte/reactivity';
import { auth } from '../atproto/auth.svelte';
import { atUriCandidates } from '../atproto/fromUrl';
import { ensureLoaded, library } from '../library.svelte';
import { payloadFromInput, tidyUrl } from '../links/fromInput';
import { urlKey } from '../sources/sameUrl';
import { yourCardFor } from '../sources/sembleCollections';
import { collectable } from './collections.svelte';
import { cardFor, linkSize, type Payload } from './insert';
import { nodeLabel, refLabel, type NodeKind } from './label';
import { isRef, link, LINK_MAX, recordRef, spaceRecordRef, type CanvasNode, type NodeContent } from './model';
import { sizeAt } from './presets.svelte';
import { peekLink, peekResolved } from './resolve.svelte';
import { nodeUrl, viewUrl } from './sembleLinks.svelte';
import { findNode, updateNode } from './store.svelte';

/** In the order they're offered. Only kinds with an address to come back by: a profile or a book would be a one-way swap. */
const NAMES = {
  save: 'Skyreader save',
  card: 'Semble card',
  article: 'Article',
  post: 'Bluesky post',
  link: 'Link',
} satisfies Partial<Record<NodeKind, string>>;
export type SwapKind = keyof typeof NAMES;
const ORDER = Object.keys(NAMES) as SwapKind[];
const isSwapKind = (k: NodeKind): k is SwapKind => k in NAMES;

export interface CardKind {
  kind: SwapKind;
  name: string;
  content: NodeContent;
}

type Lookup = { state: 'loading' } | { state: 'done'; payload: Payload };
/** The record each page turned out to be, if any, by the page's key; asked for once a session. */
const lookups = new SvelteMap<string, Lookup>();

/** What each card has been shown as, so it can go back to that very record (someone else's Semble card, say). For this session. */
const shown = new SvelteMap<string, { kind: SwapKind; content: NodeContent }[]>();

const address = (c: NodeContent) => ('uri' in c ? c.uri : 'url' in c ? c.url : undefined);

/** What a card has been, if it's still one of those: an undo can have made it something else since. */
function shownAs(n: CanvasNode) {
  const all = shown.get(n.id) ?? [];
  return all.some((s) => address(s.content) === address(n.content)) ? all : [];
}

/** Load your saves and Semble cards, which say what else a card's page could be. */
export function loadKinds() {
  // One that failed waits for its Retry, rather than going out again with every selection.
  if (!library.skyError) ensureLoaded('skyreader');
  ensureLoaded('semble');
}

/** Find out whether a card's page is a record of its own, unless the card is that record already. */
export function lookUpKinds(n: CanvasNode) {
  const url = nodeUrl(n);
  const key = urlKey(url);
  if (!url || !key || lookups.has(key) || !['save', 'card', 'link'].includes(nodeLabel(n).kind)) return;
  lookups.set(key, { state: 'loading' });
  payloadFromInput(url).then(
    (payload) => {
      // A plain link though the page couldn't be read, or names a record: that's a failure, so ask again next time.
      if (payload.kind === 'link' && (!peekLink(url) || namesRecord(url))) lookups.delete(key);
      else lookups.set(key, { state: 'done', payload });
    },
    () => lookups.delete(key),
  );
}

/** Whether something already known says a page is a record of its own, so looking it up is worth it unasked. */
export function namesRecord(url: string): boolean {
  return !!peekLink(url)?.atUri || atUriCandidates(url).length > 0;
}

/** Whether what else the card could be is still being found out. */
export function kindsLoading(n: CanvasNode): boolean {
  const key = urlKey(nodeUrl(n));
  const looked = key ? lookups.get(key) : undefined;
  const reading = looked?.state === 'done' && looked.payload.kind === 'record' && peekResolved(looked.payload.uri)?.state === 'loading';
  return library.skyLoading || library.sembleLoading || looked?.state === 'loading' || reading;
}

/**
 * Whether a record's own address will do for the page. It can be another one (a
 * custom domain), but with none there's no way back, and an article that only
 * knows its site's front page would stand for the wrong page.
 */
function namesPage(own: string | undefined, url: string): boolean {
  if (!own) return false;
  const front = (u: string) => new URL(u).pathname === '/' && !new URL(u).search;
  return !front(own) || front(url);
}

/** Every kind of card this one's page can be shown as, its own included. Empty when it isn't of a web page. */
export function cardKinds(n: CanvasNode): CardKind[] {
  const url = nodeUrl(n);
  const page = urlKey(url);
  const own = nodeLabel(n).kind;
  if (!url || !page || !isSwapKind(own)) return [];

  // The first of a kind stands: what the card is, then what it was, then what else there is.
  const found = new Map<SwapKind, NodeContent>([[own, n.content]]);
  const add = (kind: SwapKind, content: NodeContent) => {
    if (!found.has(kind)) found.set(kind, content);
  };
  for (const s of shownAs(n)) add(s.kind, s.content);

  // By the same key as Semble's cards. Not on someone else's card: they couldn't open it, or swap it back.
  const save = n.by ? undefined : library.saves.find((s) => urlKey(s.value.url) === page);
  if (save) add('save', spaceRecordRef(save.uri));
  const me = auth.current;
  const card = library.semble && me.status === 'signedIn' ? yourCardFor(library.semble.cards, { url }, me) : undefined;
  if (card) add('card', recordRef(card.uri, card.cid));

  const looked = lookups.get(page);
  if (looked?.state === 'done' && looked.payload.kind === 'record') {
    const { uri, cid } = looked.payload;
    const { kind } = refLabel(uri);
    // Until it's read there's no saying what kind it is; one that can't be read isn't offered.
    const r = peekResolved(uri);
    if (r?.state === 'ok' && isSwapKind(kind) && namesPage(viewUrl(r.view), url)) add(kind, recordRef(uri, cid));
  }
  const plain = tidyUrl(url);
  if (plain.length <= LINK_MAX) add('link', link(plain));

  return ORDER.flatMap((kind) => {
    const content = found.get(kind);
    return content ? [{ kind, name: NAMES[kind], content }] : [];
  });
}

/** Show a card as another kind, in place, at the size that kind has at the card's preset. One undoable change. */
export function swapCard(id: string, to: CardKind) {
  const n = findNode(id);
  const kind = n && nodeLabel(n).kind;
  if (!n || !kind || !isSwapKind(kind) || kind === to.kind) return;
  const others = shownAs(n).filter((s) => s.kind !== kind && s.kind !== to.kind);
  shown.set(id, [...others, { kind, content: { ...n.content } }, { kind: to.kind, content: { ...to.content } }]);
  updateNode(id, { content: { ...to.content }, ...sizeOf(n, to) });
}

function sizeOf(n: CanvasNode, to: CardKind): { w: number; h: number } {
  if (n.preset && n.preset !== 'large') return sizeAt(to.kind, n.preset);
  if (isRef(to.content)) return cardFor({ kind: 'record', uri: to.content.uri }).size;
  // The page may not have been read as a link yet: what the card says of it will do.
  const url = nodeUrl(n)!;
  const page = collectable(n)?.page;
  return linkSize(url, peekLink(url) ?? { image: page?.imageUrl, description: page?.description });
}
