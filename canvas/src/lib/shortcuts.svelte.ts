/** App-wide keyboard shortcuts. Canvas-specific keys (Delete, Enter, Escape) live in Canvas. */

import { auth } from './atproto/auth.svelte';
import type { CanvasNode } from './canvas/model';
import { redo, undo } from './canvas/history.svelte';
import { board } from './canvas/store.svelte';
import { fitTo, flyTo, zoomBy } from './canvas/view.svelte';
import { pdfSpace, spaceFit } from './pdf/pdf.svelte';
import { readView } from './readView.svelte';
import { focusCanvas, newNoteAtCenter, openSearch, setLibraryOpen, setOutlineOpen, ui } from './ui.svelte';

function typing(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

export function onShortcut(e: KeyboardEvent) {
  if (auth.current.status !== 'signedIn') return;
  // The Read view keeps its own keys.
  if (readView.current) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    // A second press, from the search box, goes back to the canvas.
    if ((e.target as HTMLElement | null)?.closest?.('.library-search')) focusCanvas();
    else openSearch();
    e.preventDefault();
    return;
  }
  // Undo and redo canvas edits; in a text field they're the field's own.
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  // Inside a PDF: only the view keys and the panels; canvas edits wait until you're back out.
  const inPdf = !!pdfSpace.current;
  if (mod && !e.altKey && !inPdf && (k === 'z' || (k === 'y' && e.ctrlKey && !e.metaKey)) && !typing(e.target)) {
    if (k === 'y' || e.shiftKey) redo();
    else undo();
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    closeLibraryOnEscape(e);
    return;
  }
  if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
  switch (e.key) {
    case '/':
      openSearch();
      break;
    case 'l':
    case 'L':
      setLibraryOpen(!ui.libraryOpen);
      break;
    case 'o':
    case 'O':
      if (board.canvas) setOutlineOpen(!ui.outlineOpen);
      break;
    case 'n':
    case 'N':
      if (inPdf) return;
      newNoteAtCenter();
      break;
    case '!': // Shift+1
      if (pdfSpace.current) {
        void flyTo(spaceFit(pdfSpace.current));
        break;
      }
      fitTo($state.snapshot(board.canvas?.nodes ?? []) as CanvasNode[], { animate: true });
      break;
    case '=':
    case '+':
      zoomBy(1.25);
      break;
    case '-':
      zoomBy(1 / 1.25);
      break;
    default:
      return;
  }
  e.preventDefault();
}

/**
 * Esc closes the library once nothing nearer has used it: menus and pickers
 * stop it, the canvas takes it to drop a selection, and inside a PDF it first
 * goes back out (unless the keys are in the library itself).
 */
function closeLibraryOnEscape(e: KeyboardEvent) {
  if (e.defaultPrevented || !ui.libraryOpen) return;
  // Any field in the library (its checkbox, the paste box) closes it too; the search box clears itself first.
  const inLibrary = !!(e.target as HTMLElement | null)?.closest?.('[aria-label="Library"]');
  if (!inLibrary && (typing(e.target) || pdfSpace.current)) return;
  setLibraryOpen(false);
  if (inLibrary) focusCanvas();
  e.preventDefault();
}
