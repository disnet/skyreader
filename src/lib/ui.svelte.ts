/** Which floating panels are open. Not saved; each tab keeps its own. */

import { freeSpot } from './canvas/insert';
import { note } from './canvas/model';
import { addNode, board, frameAtPoint, groupNodes, updateNode } from './canvas/store.svelte';
import { viewCenter } from './canvas/view.svelte';

const LIBRARY_KEY = 'epsilon:libraryOpen';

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
  searchOpen: false,
  /** The note whose text is being edited. */
  editing: null as string | null,
});

export function setLibraryOpen(open: boolean) {
  ui.libraryOpen = open;
  try {
    localStorage.setItem(LIBRARY_KEY, open ? '1' : '0');
  } catch {
    // Private mode: fine, it just won't be remembered.
  }
}

/** Give the canvas keyboard focus, after a control outside it was used. */
export function focusCanvas() {
  document.querySelector<HTMLElement>('[role="application"]')?.focus({ preventScroll: true });
}

/** Write a new note in the middle of the view. */
export function newNoteAtCenter() {
  if (!board.canvas) return;
  const c = viewCenter();
  const spot = freeSpot({ x: c.x - 100, y: c.y - 70 }, { w: 200, h: 140 }, board.canvas.nodes);
  const n = addNode(note(''), spot, { w: 200, h: 140 });
  updateNode(n.id, { color: 'yellow', parent: frameAtPoint({ x: spot.x + 100, y: spot.y + 70 }, new Set([n.id]))?.id });
  board.selected = [n.id];
  ui.editing = n.id;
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
