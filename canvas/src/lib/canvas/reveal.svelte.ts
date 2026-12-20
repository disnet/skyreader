/**
 * "Show in article": from a highlight on the canvas, find the Skyreader save
 * it came from, put that save beside it if it isn't on the canvas yet, fly
 * there, and scroll the save's text to the highlighted passage.
 */

import { auth } from '../atproto/auth.svelte';
import { library, loadSkyreader } from '../library.svelte';
import { sameArticle } from '../sources/passage';
import { highlightPassage, type MarginNoteValue } from '../sources/skyreader';
import { freeSpot, sizeFor } from './insert';
import { isRef, spaceRecordRef, type CanvasNode } from './model';
import { applyPreset } from './presets.svelte';
import { resolved } from './resolve.svelte';
import { addEdge, addNodes, board, findNode } from './store.svelte';
import { focusOn } from './view.svelte';

/** The passage a save card should scroll to and mark. `n` changes on every request, so asking twice scrolls again. */
export const reveal = $state<{ current: { nodeId: string; passage: string; n: number; inPlace?: boolean } | null }>({ current: null });
let count = 0;

export type RevealResult = 'shown' | 'not-saved' | 'needs-skyreader' | 'error';

/** A save, or a standard.site article, already on the canvas for this page (or at this address, even if it hasn't loaded yet). */
function saveOnCanvas(source: string, uri?: string): CanvasNode | undefined {
  return board.canvas?.nodes.find((n) => {
    if (!isRef(n.content)) return false;
    if (uri && n.content.uri === uri) return true;
    const r = resolved(n.content.uri);
    if (r.state !== 'ok') return false;
    if (r.view.type === 'save') return sameArticle(r.view.save.url, source);
    return r.view.type === 'article' && sameArticle(r.view.article.url, source);
  });
}

export async function showInArticle(highlightId: string, note: MarginNoteValue): Promise<RevealResult> {
  const source = note.target?.source;
  if (!source) return 'not-saved';
  let save = saveOnCanvas(source);
  if (!save) {
    const me = auth.current;
    if (me.status !== 'signedIn' || !me.skyreader) return 'needs-skyreader';
    const find = () => library.saves.find((s) => sameArticle(s.value.url, source));
    // Load the saves, or load them again in case the article was saved since.
    if (!find()) await loadSkyreader();
    if (library.skyError) return 'error';
    const item = find();
    if (!item) return 'not-saved';
    const h = findNode(highlightId);
    if (!h || !board.canvas) return 'not-saved';
    // The save may have been dropped on the canvas while the list loaded.
    save = saveOnCanvas(source, item.uri);
    if (!save) {
      const size = sizeFor(item.uri);
      const spot = freeSpot({ x: h.x + h.w + 80, y: h.y }, size, board.canvas.nodes);
      const [id] = addNodes([{ content: spaceRecordRef(item.uri), ...spot, ...size }]);
      addEdge(highlightId, id);
      save = findNode(id);
    }
  }
  if (!save) return 'not-saved';
  // Only a large save shows its text, so asking to see the passage makes it large.
  if (save.preset && save.preset !== 'large') applyPreset([save.id], 'large');
  focusOn(save, 0.7);
  board.selected = [save.id];
  reveal.current = { nodeId: save.id, passage: highlightPassage(note), n: ++count };
  return 'shown';
}

/**
 * A highlight card was clicked: if its article's save is on the canvas, scroll
 * the save's text to the passage and mark it, without moving the view.
 */
export function revealInPlace(note: MarginNoteValue) {
  const source = note.target?.source;
  const passage = highlightPassage(note);
  if (!source || !passage) return;
  const save = saveOnCanvas(source);
  // A small or medium save has no text to scroll; a plain click doesn't resize it.
  if (save && (save.preset ?? 'large') === 'large') reveal.current = { nodeId: save.id, passage, n: ++count, inPlace: true };
}

/**
 * A comment in a save's comments panel was clicked: scroll the save's text to
 * its passage and mark it, without moving the view.
 */
export function revealInSave(saveId: string, passage: string) {
  if (passage) reveal.current = { nodeId: saveId, passage, n: ++count, inPlace: true };
}
