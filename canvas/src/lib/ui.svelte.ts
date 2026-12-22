/** Which floating panels are open. Not saved; each tab keeps its own. */

import { cardFor, freeSpot, insertPayload, type Payload } from './canvas/insert';
import { cardShowing } from './canvas/embeds.svelte';
import { beside } from './canvas/popout';
import { payloadFromInput } from './links/fromInput';
import { joined } from './canvas/sembleLinks.svelte';
import { note, NOTE, type CanvasNode } from './canvas/model';
import { addEdge, addNode, applyLayout, board, findNode, frameAtPoint, groupNodes, updateNode, type Visibility } from './canvas/store.svelte';
import { planTidy, tidyTarget } from './canvas/tidy';
import { focusOn, viewCenter } from './canvas/view.svelte';
import { liftSelection, moveSelectionTo, newCanvasInside } from './canvas/nested.svelte';

const LIBRARY_KEY = 'canvas:libraryOpen';
const OUTLINE_KEY = 'canvas:outlineOpen';

function initialLibrary() {
  try {
    const saved = localStorage.getItem(LIBRARY_KEY);
    // Open by default on wide screens, where it doesn't cover much.
    return saved === null ? window.innerWidth >= 1100 : saved === '1';
  } catch {
    return true;
  }
}

export const ui = $state({
  libraryOpen: initialLibrary(),
  outlineOpen: remembered(OUTLINE_KEY),
  /** Asks the library panel to put the cursor in its search box; the panel clears it (see openSearch). */
  focusSearch: false,
  /** The note whose text is being edited. */
  editing: null as string | null,
  /** Where a click on a selected note's text landed, so its editor puts the caret there (see takeCaret). */
  caretAt: null as { id: string; x: number; y: number } | null,
  /** The attached note (clipped to a card) whose text is being edited. */
  editingNote: null as string | null,
  /** A tidy-up just moved cards: let them slide (see tidySelection). */
  tidying: false,
  /** Set when a canvas was just made, so the top bar puts the cursor in its name. */
  nameCanvas: false,
  /** Why the last canvas action failed, shown until the next one. */
  canvasError: null as string | null,
  /**
   * The timeStamp of the last press that only closed a popup (a menu, a dropdown),
   * so the canvas doesn't also treat it as a click that opens the insert menu.
   */
  dismissedPress: -1,
  /** Links being worked out (pasted, dropped or typed in), and why the last one failed. */
  linksPending: 0,
  linkError: null as string | null,
});

function remembered(key: string) {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** On a narrow screen each side panel takes the whole width, so only one is open at a time. */
const narrow = () => typeof window !== 'undefined' && window.innerWidth <= 720;

export function setOutlineOpen(open: boolean) {
  ui.outlineOpen = open;
  if (open && narrow() && ui.libraryOpen) setLibraryOpen(false);
  try {
    localStorage.setItem(OUTLINE_KEY, open ? '1' : '0');
  } catch {
    // Private mode: fine, it just won't be remembered.
  }
}

export function setLibraryOpen(open: boolean) {
  ui.libraryOpen = open;
  if (open && narrow() && ui.outlineOpen) setOutlineOpen(false);
  try {
    localStorage.setItem(LIBRARY_KEY, open ? '1' : '0');
  } catch {
    // Private mode: fine, it just won't be remembered.
  }
}

/** Open the library with the cursor in its search box, which searches this canvas and your library. */
export function openSearch() {
  setLibraryOpen(true);
  ui.focusSearch = true;
}

/** Give the canvas keyboard focus, after a control outside it was used. */
export function focusCanvas() {
  // Inside a PDF its space takes the keys.
  (document.querySelector<HTMLElement>('.pdf-space') ?? document.querySelector<HTMLElement>('.viewport'))?.focus({ preventScroll: true });
}

/** Write a new note in the middle of the view. */
export function newNoteAtCenter() {
  if (!board.canvas) return;
  const c = viewCenter();
  const spot = freeSpot({ x: c.x - 100, y: c.y - 70 }, { w: 200, h: 140 }, board.canvas.nodes);
  newNoteAt({ x: spot.x + 100, y: spot.y + 70 });
}

/**
 * A note centred on `at`, joining the group it lands in. With no text it opens
 * for writing; with text (typed into the insert menu) it's just selected.
 */
export function newNoteAt(at: { x: number; y: number }, text = '') {
  if (!board.canvas) return;
  const n = addNode(note(text), { x: at.x - 100, y: at.y - 70 }, { w: 200, h: 140 });
  updateNode(n.id, { parent: frameAtPoint(at, new Set([n.id]))?.id });
  board.selected = [n.id];
  if (!text) ui.editing = n.id;
}

/** An empty group centred on `at`, to name. */
export function newGroupAt(at: { x: number; y: number }) {
  if (!board.canvas) return;
  const g = groupNodes([], { x: at.x - 240, y: at.y - 160 });
  if (!g) return;
  board.selected = [g.id];
  ui.editing = g.id;
}

/** Group the selection, or with nothing selected start an empty group in the middle of the view. Then name it. */
export function makeGroup() {
  if (!board.canvas) return;
  let g;
  if (board.selected.length) g = groupNodes(board.selected);
  else {
    const c = viewCenter();
    g = groupNodes([], freeSpot({ x: c.x - 240, y: c.y - 160 }, { w: 480, h: 320 }, board.canvas.nodes));
  }
  if (!g) return;
  board.selected = [g.id];
  ui.editing = g.id;
}

let tidyTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Tidy up the selection (or, for one group, what's inside it). The new layout
 * is applied and saved at once; `ui.tidying` only lets the cards slide there
 * on screen (a CSS transition), so nothing is ever half-tidied.
 */
export function tidySelection() {
  if (!board.canvas) return;
  const plan = planTidy(board.selected, $state.snapshot(board.canvas.nodes) as CanvasNode[]);
  if (!plan?.size) return;
  ui.tidying = true;
  clearTimeout(tidyTimer);
  tidyTimer = setTimeout(() => (ui.tidying = false), 300);
  applyLayout(plan);
}

/** Whether Tidy up applies to the selection: several cards, or a group with something in it. */
export function canTidy(): boolean {
  return !!board.canvas && tidyTarget(board.selected, board.canvas.nodes) !== null;
}

/**
 * Canvas: move the selection into a new canvas, leaving its card here; or,
 * with nothing selected, start an empty canvas inside this one and go in to name it.
 */
let making = false;

export function makeCanvas() {
  return canvasFrom(board.selected.length > 0);
}

/** An empty canvas inside this one, its card centred on `at`; then go in to name it. */
export function newCanvasAt(at: { x: number; y: number }) {
  return canvasFrom(false, at);
}

async function canvasFrom(lift: boolean, at?: { x: number; y: number }) {
  if (!board.canvas || making) return;
  making = true;
  ui.canvasError = null;
  try {
    if (lift) await liftSelection();
    else {
      await newCanvasInside(at);
      ui.nameCanvas = true;
    }
  } catch (err) {
    console.error(err);
    ui.canvasError = `Couldn’t make the canvas: ${err instanceof Error ? err.message : err}`;
  } finally {
    making = false;
  }
}

/** Move the selection onto another of your canvases, beside what's there. */
export async function moveToCanvas(rkey: string, visibility: Visibility) {
  if (!board.canvas || making) return;
  making = true;
  ui.canvasError = null;
  try {
    await moveSelectionTo(rkey, visibility);
  } catch (err) {
    console.error(err);
    ui.canvasError = `Couldn’t move them: ${err instanceof Error ? err.message : err}`;
  } finally {
    making = false;
  }
}

/** Connect two cards, unless they are already, either way round. */
function join(from: string, to: string) {
  if (!joined(from, to)) addEdge(from, to);
}

let linkErrorTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Put a pasted or dropped link on the canvas: the atproto record it is when
 * that can be worked out, or else a plain link card. A drop lands where it
 * was dropped (joining a group there); otherwise it goes in the middle of the
 * view. Throws when the text isn't something to add; failures also show in
 * `ui.linkError`.
 *
 * With `from`, the link was in that card (an embed pulled out of it): the new
 * card is joined to it, and goes beside it unless dropped somewhere. If it's
 * on the canvas already, the two are just joined. `fallback` is tried when
 * `text` can't be added.
 */
export async function addLink(
  text: string,
  at?: { x: number; y: number },
  opts: { center?: boolean; from?: string; fallback?: string } = {},
): Promise<string[]> {
  ui.linksPending++;
  ui.linkError = null;
  clearTimeout(linkErrorTimer);
  const rkey = board.rkey;
  try {
    const payload = await payloadFromInput(text).catch((err) => {
      if (opts.fallback) return payloadFromInput(opts.fallback);
      throw err;
    });
    // Moved to another canvas meanwhile: it doesn't belong there.
    if (!board.canvas || board.rkey !== rkey) return [];
    if (opts.from) {
      const from = findNode(opts.from);
      if (!from) return [];
      const there = cardShowing(payload);
      if (there) {
        join(from.id, there.id);
        board.selected = [there.id];
        focusOn(there, 0.5);
        return [there.id];
      }
      at ??= freeSpot({ x: beside(from.id, from), y: from.y }, cardFor(payload as Exclude<Payload, { kind: 'collection' }>).size, board.canvas.nodes);
    }
    const c = viewCenter();
    // Centred on `at` (the insert menu's spot) by the card's own size; otherwise `at` is its corner (a drop).
    const size = opts.center && at && payload.kind !== 'collection' ? cardFor(payload).size : null;
    const corner = at && size ? { x: at.x - size.w / 2, y: at.y - size.h / 2 } : at;
    const ids = corner ? insertPayload(payload, corner, { exact: true }) : insertPayload(payload, { x: c.x - 130, y: c.y - 85 });
    const host = at && ids.length ? frameAtPoint(at, new Set(ids)) : undefined;
    if (host) updateNode(ids[0], { parent: host.id });
    if (opts.from && ids.length) join(opts.from, ids[0]);
    board.selected = ids.slice(0, 1);
    return ids;
  } catch (err) {
    ui.linkError = err instanceof Error ? err.message : String(err);
    linkErrorTimer = setTimeout(() => (ui.linkError = null), 6000);
    throw err;
  } finally {
    ui.linksPending--;
  }
}

/**
 * Turn a note that holds just a link into the card for it (the record it is,
 * or a link card), in the same place. One undoable change; failures show in
 * `ui.linkError` like any other link.
 */
export async function noteToCard(id: string): Promise<void> {
  const before = findNode(id);
  if (!before || before.content.$type !== NOTE) return;
  const text = before.content.text;
  const rkey = board.rkey;
  ui.linksPending++;
  ui.linkError = null;
  clearTimeout(linkErrorTimer);
  try {
    const payload = await payloadFromInput(text);
    if (payload.kind === 'collection') return;
    const n = findNode(id);
    // Edited, being edited, deleted or another canvas meanwhile: leave it be.
    if (board.rkey !== rkey || !n || n.content.$type !== NOTE || n.content.text !== text || ui.editing === id) return;
    const { content, size } = cardFor(payload);
    // Yellow is just what a new note starts as; a color picked on purpose stays.
    updateNode(id, { content, ...size, color: n.color === 'yellow' ? undefined : n.color });
    board.selected = [id];
    // The button that asked for this is gone with the note; the keys go back to the canvas.
    focusCanvas();
  } catch (err) {
    ui.linkError = err instanceof Error ? err.message : String(err);
    linkErrorTimer = setTimeout(() => (ui.linkError = null), 6000);
  } finally {
    ui.linksPending--;
  }
}

/** The point a click asked a note's editor to put its caret at, once: later opens (Enter, the menu) go to the end. */
export function takeCaret(id: string): { x: number; y: number } | null {
  const at = ui.caretAt;
  ui.caretAt = null;
  return at?.id === id ? at : null;
}
