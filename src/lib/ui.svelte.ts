/** Which floating panels are open. Not saved; each tab keeps its own. */

import { freeSpot } from './canvas/insert';
import { note } from './canvas/model';
import { addNode, board, updateNode } from './canvas/store.svelte';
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
  updateNode(n.id, { color: 'yellow' });
  board.selected = [n.id];
  ui.editing = n.id;
}
