/**
 * Highlights drawn inside a save's article text: marking them (CSS Custom
 * Highlights, shared by every save card on the canvas) and popping one out
 * onto the canvas as its own card, linked back to the save.
 */

import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { parseSpaceRecordUri } from '../atproto/uri';
import type { ArticleHighlight } from '../sources/articleHighlights';
import { freeSpot, sizeFor } from './insert';
import { isFrame, recordRef, spaceRecordRef } from './model';
import { addEdge, addNodes, board, findNode } from './store.svelte';
import { focusOn } from './view.svelte';

/**
 * The comments panel beside a save (ArticleComments.svelte): which saves
 * have it open, for now (not saved with the canvas).
 */
export const commentsOpen = new SvelteSet<string>();
/** How far the open panel reaches out to the right of its save: its width and the gap. */
export const COMMENTS_SPAN = 240 + 14;
/** Each save's highlights in the order its text has them (by uri), once the text has been searched. */
export const textOrder = new SvelteMap<string, string[]>();
/** A highlight clicked in a save's text while its panel is open: the panel points it out. `n` changes every time. */
export const commentFocus = new SvelteMap<string, { uri: string; n: number }>();

/** Where a popped-out card goes: right of its save, past the comments panel when that's open. */
export const beside = (saveId: string, save: { x: number; w: number }) =>
  save.x + save.w + 60 + (commentsOpen.has(saveId) ? COMMENTS_SPAN : 0);

const supported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/** Ranges per save card: plain highlights, and ones that carry a comment. */
const marks = new Map<string, { plain: Range[]; noted: Range[] }>();

function redraw() {
  if (!supported()) return;
  const all = [...marks.values()];
  CSS.highlights.set('canvas-mark', new Highlight(...all.flatMap((m) => m.plain)));
  CSS.highlights.set('canvas-mark-note', new Highlight(...all.flatMap((m) => m.noted)));
}

export function setMarks(key: string, plain: Range[], noted: Range[]) {
  if (plain.length || noted.length) marks.set(key, { plain, noted });
  else marks.delete(key);
  redraw();
}

export function clearMarks(key: string) {
  if (marks.delete(key)) redraw();
}

/** The card already on the canvas for this highlight (or a copy of it), if any. */
export function highlightOnCanvas(h: ArticleHighlight) {
  return board.canvas?.nodes.find((n) => 'uri' in n.content && h.uris.includes(n.content.uri));
}

/**
 * Put the highlight on the canvas to the right of its save, level with the
 * passage (`dy` canvas units below the save's top), joined to the save. If
 * it's there already, go to it instead.
 */
export function popOut(saveId: string, h: ArticleHighlight, dy = 0): string | null {
  const save = findNode(saveId);
  if (!save || !board.canvas) return null;
  const existing = highlightOnCanvas(h);
  if (existing) {
    board.selected = [existing.id];
    focusOn(existing, 0.5);
    return existing.id;
  }
  const size = sizeFor(h.uri);
  const at = { x: beside(saveId, save), y: Math.round(save.y + Math.max(0, dy) - size.h / 2) };
  const spot = freeSpot(at, size, board.canvas.nodes);
  const content = parseSpaceRecordUri(h.uri) ? spaceRecordRef(h.uri) : recordRef(h.uri);
  const [id] = addNodes([{ content, ...spot, ...size }]);
  addEdge(id, saveId);
  board.selected = [id];
  return id;
}

function overlaps(at: { x: number; y: number }, size: { w: number; h: number }, nodes: { x: number; y: number; w: number; h: number }[], gap = 16) {
  return nodes.some((n) => at.x < n.x + n.w + gap && at.x + size.w + gap > n.x && at.y < n.y + n.h + gap && at.y + size.h + gap > n.y);
}

/**
 * Put every highlight not yet on the canvas in a column to the right of its
 * save, in the order they come in the text, each joined to the save.
 */
export function popOutAll(saveId: string, highlights: ArticleHighlight[]): string[] {
  const save = findNode(saveId);
  if (!save || !board.canvas) return [];
  const x = beside(saveId, save);
  let y = save.y;
  const ids: string[] = [];
  for (const h of highlights) {
    if (highlightOnCanvas(h)) continue;
    const size = sizeFor(h.uri);
    // Straight down the column, past anything already there, so the cards keep the text's order.
    const spot = { x, y };
    const others = board.canvas.nodes.filter((n) => !isFrame(n));
    while (overlaps(spot, size, others)) spot.y += 20;
    const content = parseSpaceRecordUri(h.uri) ? spaceRecordRef(h.uri) : recordRef(h.uri);
    const [id] = addNodes([{ content, ...spot, ...size }]);
    addEdge(id, saveId);
    ids.push(id);
    y = spot.y + size.h + 16;
  }
  if (ids.length) board.selected = ids;
  return ids;
}
