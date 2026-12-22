/**
 * Things embedded in a card (a post's link or quoted post, a link preview in
 * an article's text) that can be pulled out onto the canvas as their own card,
 * joined to the one they were in. Drawn by Embed.svelte, placed by addLink.
 */

import { atUriCandidates } from '../atproto/fromUrl';
import { parseAtUri } from '../atproto/uri';
import { sameRecord } from '../sources/sembleCollections';
import { urlKey } from '../sources/sameUrl';
import type { Payload } from './insert';
import { isRef, LINK, type CanvasNode } from './model';
import { peekLink } from './resolve.svelte';
import { board } from './store.svelte';

export const EMBED_DRAG = 'application/x-skyreader-canvas-embed';

/** What dragging an embed carries: the card it's in, and what to add (see addLink). */
export interface EmbedDrag {
  cardId: string;
  link: string;
  fallback?: string;
}

/** Every record an embed might be: the one named, those its address could be of, or the one its page named when it was read. */
function recordsOf(href: string, record?: string): string[] {
  return [record, ...atUriCandidates(href), peekLink(href)?.atUri].filter((u): u is string => !!u);
}

/** The record an embed is, when there's no doubt which. */
export function embedRecord(href: string, record?: string): string | undefined {
  return record ?? (atUriCandidates(href).length > 1 ? undefined : recordsOf(href)[0]);
}

/** A record's collection and key: what's left of its address when the repo may be a handle or a DID. */
function recordKey(uri: string): string {
  const at = parseAtUri(uri);
  return at ? `${at.collection}/${at.rkey}` : uri;
}

// Kept once for the canvas, since a long article can have many embeds asking.
const onCanvas = $derived.by(() => {
  const links = new Map<string, CanvasNode>();
  const records = new Map<string, CanvasNode[]>();
  for (const n of board.canvas?.nodes ?? []) {
    if (n.content.$type === LINK) {
      const key = urlKey(n.content.url);
      if (key && !links.has(key)) links.set(key, n);
    } else if (isRef(n.content)) {
      const key = recordKey(n.content.uri);
      const same = records.get(key);
      if (same) same.push(n);
      else records.set(key, [n]);
    }
  }
  return { links, records };
});

/** The card already on the canvas that shows this, if any. */
export function cardShowing(p: Payload): CanvasNode | undefined {
  if (p.kind === 'link') return onCanvas.links.get(urlKey(p.url) ?? '');
  // Every profile's key is `self`, so there the repo has to be the same one, not only maybe.
  const loose = parseAtUri(p.uri)?.rkey !== 'self';
  return onCanvas.records.get(recordKey(p.uri))?.find((n) => isRef(n.content) && (loose ? sameRecord(n.content.uri, p.uri) : n.content.uri === p.uri));
}

/** Whether an embed's card is on the canvas: the record it is, or a link card where that couldn't be found. */
export function embedPlaced(href: string, record?: string): boolean {
  return recordsOf(href, record).some((uri) => cardShowing({ kind: 'record', uri })) || !!cardShowing({ kind: 'link', url: href });
}
