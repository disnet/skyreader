/**
 * Putting imported things on the canvas, whether dropped or clicked. The
 * importer hands over a Payload; this decides sizes and layout.
 */

import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import { BOOKHIVE_BOOK, BOOKMARK, BSKY_POST, BSKY_PROFILE, CALENDAR_EVENT, LICHEN_NOTE, LICHEN_WIKI, MARGIN_QUOTES, POPFEED_LIST, POPFEED_REVIEW, SEMBLE_COLLECTION, SKYBOARD_BOARD, SKYBOARD_TASK, SKYREADER_SAVED, STANDARD_DOCUMENT, TANGLED_ISSUE, TANGLED_PULL, WHTWND_ENTRY } from '../nsid';
import { group, GROUP, GROUP_LABEL_MAX, isFrame, link, LINK, recordRef, spaceRecordRef, type CanvasNode, type NodeContent, type Rect } from './model';
import { peekLink, peekResolved } from './resolve.svelte';
import { addNodes, board } from './store.svelte';
import { viewCenter } from './view.svelte';

export type Payload =
  | { kind: 'record'; uri: string; cid?: string }
  | { kind: 'space'; uri: string }
  // A Semble collection, Popfeed list, Skyboard board or Lichen wiki. It lands as one card that lists what's in it, read
  // live (CollectionCard); its name and cards are for search and mentions.
  | { kind: 'collection'; uri: string; cid?: string; name: string; cardUris: string[] }
  | { kind: 'link'; url: string };

export const DRAG_TYPE = 'application/x-skyreader-canvas';

export function sizeFor(uri: string): { w: number; h: number } {
  const space = parseSpaceRecordUri(uri);
  const collection = space?.collection ?? parseAtUri(uri)?.collection;
  if (collection && MARGIN_QUOTES.includes(collection)) return { w: 280, h: 170 };
  switch (collection) {
    case BSKY_POST:
      return { w: 300, h: 200 };
    case TANGLED_ISSUE:
    case TANGLED_PULL:
    case SKYBOARD_TASK:
      // Room for some of the description under the title.
      return { w: 280, h: 200 };
    case BOOKHIVE_BOOK:
      // A cover beside the title, and a few lines of review under it (it scrolls).
      return { w: 300, h: 165 };
    case SKYREADER_SAVED:
    case STANDARD_DOCUMENT:
    case WHTWND_ENTRY:
    case LICHEN_NOTE:
      // Room for the article text below the title; it scrolls inside the card.
      return { w: 320, h: 340 };
    case BOOKMARK:
      return bookmarkSize(uri);
    case CALENDAR_EVENT:
      return { w: 280, h: 200 };
    case BSKY_PROFILE:
      return { w: 280, h: 150 };
    case POPFEED_REVIEW:
      // A poster beside the title and stars, with the review below.
      return { w: 300, h: 220 };
    case SEMBLE_COLLECTION:
    case POPFEED_LIST:
    case SKYBOARD_BOARD:
    case LICHEN_WIKI:
      // Its name, and a list of what's in it that scrolls.
      return { w: 300, h: 360 };
    default:
      return { w: 260, h: 170 };
  }
}

export { isFrame };

/** A bookmark's card: its title, description and tags, with room for the page's picture unless it's known to have none. */
function bookmarkSize(uri: string): { w: number; h: number } {
  const r = peekResolved(uri);
  const b = r?.state === 'ok' && r.view.type === 'bookmark' ? r.view.bookmark : undefined;
  // A bookmark with no title of its own shows what the page says (BookmarkCard).
  const page: { image?: string } | undefined = b?.title ? {} : b?.url ? peekLink(b.url) : undefined;
  return { w: 280, h: b && page && !b.image && !page.image ? 170 : 250 };
}

/** A link card: taller when the page has a picture to show. */
export function linkSize(url: string, meta: { image?: string; description?: string } | undefined = peekLink(url)): { w: number; h: number } {
  if (meta?.image) return { w: 280, h: 250 };
  if (meta?.description) return { w: 280, h: 130 };
  return { w: 260, h: 90 };
}

/**
 * The nearest spot to `at` where a box of `size` overlaps nothing, searching
 * outward in rings. Clicked items land in the middle of the view without
 * piling up on what is already there.
 */
export function freeSpot(
  at: { x: number; y: number },
  size: { w: number; h: number },
  nodes: Rect[],
  gap = 16,
): { x: number; y: number } {
  const clear = (x: number, y: number) =>
    !nodes.some(
      (n) => x < n.x + n.w + gap && x + size.w + gap > n.x && y < n.y + n.h + gap && y + size.h + gap > n.y,
    );
  if (clear(at.x, at.y)) return at;
  const step = 40;
  for (let ring = 1; ring < 60; ring++) {
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [
        [i, -ring],
        [i, ring],
        [-ring, i],
        [ring, i],
      ]) {
        const x = at.x + dx * step;
        const y = at.y + dy * step;
        if (clear(x, y)) return { x, y };
      }
    }
  }
  return at;
}

/**
 * Place a payload. A drop lands exactly where it was dropped; a click lands
 * at the nearest free spot to `at`.
 */
export function insertPayload(payload: Payload, at: { x: number; y: number }, opts: { exact?: boolean } = {}): string[] {
  const existing = board.canvas?.nodes ?? [];
  if (payload.kind === 'collection') {
    const size = sizeFor(payload.uri);
    const spot = opts.exact ? at : freeSpot(at, size, existing);
    return addNodes([{ content: recordRef(payload.uri, payload.cid), ...spot, ...size }]);
  }
  const { content, size } = cardFor(payload);
  const spot = opts.exact ? at : freeSpot(at, size, existing);
  return addNodes([{ content, ...spot, ...size }]);
}

/** The plain group a collection's cards are copied into (Copy as group), named for it (as long as a group's name can be). */
export function collectionGroup(name: unknown): NodeContent {
  // A public record's name may be anything; cut by grapheme, as the lexicon counts.
  const text = typeof name === 'string' ? name.trim() : '';
  const parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  return group(parts.slice(0, GROUP_LABEL_MAX).join(''));
}

/**
 * A group a collection's cards were copied into, if it's on the canvas: one
 * named for it that still holds every one of its cards. A group keeps no
 * address, so this is how a mention of the collection finds it again.
 */
export function collectionGroupOn(payload: Extract<Payload, { kind: 'collection' }>, nodes: CanvasNode[]): CanvasNode | undefined {
  const label = (collectionGroup(payload.name) as { label?: string }).label;
  return nodes.find(
    (g) =>
      g.content.$type === GROUP &&
      g.content.label === label &&
      // A board's tasks or a wiki's notes aren't known until it's read, so no group can be told to hold them.
      payload.cardUris.length > 0 &&
      payload.cardUris.every((uri) => nodes.some((n) => n.parent === g.id && 'uri' in n.content && n.content.uri === uri)),
  );
}

/** The one card a link, record or space record makes, and its size. */
export function cardFor(payload: Exclude<Payload, { kind: 'collection' }>): { content: NodeContent; size: { w: number; h: number } } {
  if (payload.kind === 'link') return { content: link(payload.url), size: linkSize(payload.url) };
  const content = payload.kind === 'space' ? spaceRecordRef(payload.uri) : recordRef(payload.uri, payload.cid);
  return { content, size: sizeFor(payload.uri) };
}

/** Whether a record is already somewhere on the canvas, for marking it in the importer. */
export function onCanvas(uri: string): boolean {
  return (
    board.canvas?.nodes.some(
      (n) => ('uri' in n.content && n.content.uri === uri) || (n.content.$type === LINK && n.content.url === uri),
    ) ?? false
  );
}

/** Place a payload in the middle of the view, as when clicking + or picking it in search. */
export function placeAtCenter(payload: Payload): string[] {
  if (!board.canvas) return [];
  const c = viewCenter();
  const ids = insertPayload(payload, { x: c.x - 130, y: c.y - 85 });
  board.selected = ids.slice(0, 1);
  return ids;
}
