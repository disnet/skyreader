/**
 * Highlights drawn inside a save's article text: marking them (CSS Custom
 * Highlights, shared by every save card on the canvas) and popping one out
 * onto the canvas as its own card, linked back to the save.
 */

import { parseSpaceRecordUri } from '../atproto/uri';
import type { ArticleHighlight } from '../sources/articleHighlights';
import { freeSpot, sizeFor } from './insert';
import { recordRef, spaceRecordRef } from './model';
import { addEdge, addNodes, board, findNode } from './store.svelte';
import { focusOn } from './view.svelte';

const supported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/** Ranges per save card: plain highlights, and ones that carry a comment. */
const marks = new Map<string, { plain: Range[]; noted: Range[] }>();

function redraw() {
  if (!supported()) return;
  const all = [...marks.values()];
  CSS.highlights.set('epsilon-mark', new Highlight(...all.flatMap((m) => m.plain)));
  CSS.highlights.set('epsilon-mark-note', new Highlight(...all.flatMap((m) => m.noted)));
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
  const at = { x: save.x + save.w + 60, y: Math.round(save.y + Math.max(0, dy) - size.h / 2) };
  const spot = freeSpot(at, size, board.canvas.nodes);
  const content = parseSpaceRecordUri(h.uri) ? spaceRecordRef(h.uri) : recordRef(h.uri);
  const [id] = addNodes([{ content, ...spot, ...size }]);
  addEdge(id, saveId);
  board.selected = [id];
  return id;
}
