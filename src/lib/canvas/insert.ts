/**
 * Putting imported things on the canvas, whether dropped or clicked. The
 * importer hands over a Payload; this decides sizes and layout.
 */

import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import { BSKY_POST, MARGIN_NOTE, SEMBLE_COLLECTION, SKYREADER_SAVED } from '../nsid';
import { GROUP, gridLayout, recordRef, spaceRecordRef, type CanvasNode, type NodeContent, type Rect } from './model';
import { addNodes, board } from './store.svelte';
import { viewCenter } from './view.svelte';

export type Payload =
  | { kind: 'record'; uri: string; cid?: string }
  | { kind: 'space'; uri: string }
  | { kind: 'collection'; uri: string; cid?: string; cardUris: string[] };

export const DRAG_TYPE = 'application/x-epsilon';

export function sizeFor(uri: string): { w: number; h: number } {
  const space = parseSpaceRecordUri(uri);
  const collection = space?.collection ?? parseAtUri(uri)?.collection;
  switch (collection) {
    case BSKY_POST:
      return { w: 300, h: 200 };
    case SKYREADER_SAVED:
      // Room for the article text below the title; it scrolls inside the card.
      return { w: 320, h: 340 };
    case MARGIN_NOTE:
      return { w: 280, h: 170 };
    default:
      return { w: 260, h: 170 };
  }
}

/** Groups and Semble collections: drawn behind everything, carrying what sits on them when dragged. */
export function isFrame(n: CanvasNode): boolean {
  if (n.content.$type === GROUP) return true;
  return n.content.$type.endsWith('#recordRef') && parseAtUri((n.content as { uri: string }).uri)?.collection === SEMBLE_COLLECTION;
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
    const box = { w: 260, h: 170 };
    const size = gridLayout(payload.cardUris.length, { x: 0, y: 0 }, box).frame;
    const origin = opts.exact ? at : freeSpot(at, size, existing);
    const { positions, frame } = gridLayout(payload.cardUris.length, origin, box);
    return addNodes([
      { content: recordRef(payload.uri, payload.cid), ...frame, color: 'gray' },
      ...payload.cardUris.map((uri, i) => ({ content: recordRef(uri) as NodeContent, ...positions[i], ...box })),
    ]);
  }
  const content = payload.kind === 'space' ? spaceRecordRef(payload.uri) : recordRef(payload.uri, payload.cid);
  const size = sizeFor(payload.uri);
  const spot = opts.exact ? at : freeSpot(at, size, existing);
  return addNodes([{ content, ...spot, ...size }]);
}

/** Whether a record is already somewhere on the canvas, for marking it in the importer. */
export function onCanvas(uri: string): boolean {
  return board.canvas?.nodes.some((n) => 'uri' in n.content && n.content.uri === uri) ?? false;
}

/** Place a payload in the middle of the view, as when clicking + or picking it in search. */
export function placeAtCenter(payload: Payload): string[] {
  if (!board.canvas) return [];
  const c = viewCenter();
  const ids = insertPayload(payload, { x: c.x - 130, y: c.y - 85 });
  board.selected = ids.slice(0, 1);
  return ids;
}
