/**
 * Things embedded in a card (a post's link or quoted post, a link preview in
 * an article's text) that can be pulled out onto the canvas as their own card,
 * joined to the one they were in. Drawn by Embed.svelte, placed by addLink.
 */

import { atUriCandidates } from '../atproto/fromUrl';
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

/** The record an embed is, as far as is known without asking: named, told by its address, or read from its page before. */
export function embedRecord(href: string, record?: string): string | undefined {
  const told = atUriCandidates(href);
  return record ?? (told.length === 1 ? told[0] : undefined) ?? peekLink(href)?.atUri;
}

/** The card already on the canvas that shows this, if any. */
export function cardShowing(p: Payload): CanvasNode | undefined {
  return board.canvas?.nodes.find((n) =>
    p.kind === 'link'
      ? n.content.$type === LINK && urlKey(n.content.url) === urlKey(p.url)
      : isRef(n.content) && sameRecord(n.content.uri, p.uri),
  );
}
