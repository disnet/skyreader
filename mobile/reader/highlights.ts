import {
  highlightOfBlock,
  markAll,
  markRange,
  newHighlightId,
  NOTE_MARKER_SVG,
  unmark,
} from '../../shared/reader/highlightMarks';
import { createSelectionSteps } from '../../shared/reader/selectionSteps';
import { BLOCK_SELECTORS, type SelectionUnit } from '../../shared/reader/selectionUnits';
import {
  articleText,
  createSelector,
  createSelectorForElement,
  exceedsSelectorLimit,
  passageText,
  type TextQuoteSelector,
} from '../../shared/reader/textSelector';
import { createHandles } from './handles';
import type { ReaderEvent, ReaderHighlight } from './messages';

export const TAP_SLOP_PX = 10;
export const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
// iOS replays a double tap as clicks, even once it's been handled.
const EMULATED_MOUSE_MS = 700;
// Pressing one of the app's own buttons can let go of the selection on its way to
// running. For this long after, the selection still counts as there.
const LETTING_GO_MS = 400;

interface Drawn {
  highlight: ReaderHighlight;
  marks: HTMLElement[];
  marker?: HTMLElement;
}

interface HighlightsParams {
  viewport: HTMLElement;
  content: HTMLElement;
  send: (event: ReaderEvent) => void;
}

export function createHighlights({ viewport, content, send }: HighlightsParams) {
  const drawn = new Map<string, Drawn>();
  let selectedId: string | null = null;

  const handles = createHandles({
    viewport,
    content,
    marks: () => (selectedId ? (drawn.get(selectedId)?.marks ?? []) : []),
    onAdjust: adjust,
  });

  // --- Drawing ---

  function keep(highlight: ReaderHighlight, marks: HTMLElement[]) {
    const entry: Drawn = { highlight, marks };
    drawn.set(highlight.id, entry);
    drawMarker(entry);
  }

  function drawFresh(highlight: ReaderHighlight, range: Range) {
    const marks = markRange(range, content, highlight.id);
    for (const mark of marks) mark.classList.add('fresh');
    keep(highlight, marks);
  }

  function drawMarker(entry: Drawn) {
    entry.marker?.remove();
    entry.marker = undefined;
    const last = entry.marks.at(-1);
    if (!entry.highlight.note || !last) return;
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'note-marker';
    marker.dataset.highlightId = entry.highlight.id;
    marker.setAttribute('aria-label', 'Note');
    marker.innerHTML = NOTE_MARKER_SVG;
    last.after(marker);
    entry.marker = marker;
  }

  function erase(id: string) {
    const entry = drawn.get(id);
    if (!entry) return;
    drawn.delete(id);
    entry.marker?.remove();
    unmark(entry.marks);
  }

  function setAll(highlights: ReaderHighlight[]) {
    handles.hide();
    selectedId = null;
    drawn.clear();
    markAll(highlights, content, keep);
  }

  // --- Making, moving, removing ---

  /** What a highlight says of its passage. The web app fills in the same (useHighlights). */
  function quote(selector: TextQuoteSelector, range: Range) {
    const passage = passageText(range);
    const same = !passage || passage === selector.exact.replace(/\s+/g, ' ').trim();
    return same ? { selector } : { selector, passage };
  }

  function make(range: Range, note: boolean) {
    const highlight: ReaderHighlight = {
      id: newHighlightId(),
      ...quote(createSelector(range, content), range),
      createdAt: Date.now(),
    };
    drawFresh(highlight, range);
    send({ type: 'highlightSaved', highlight, note });
  }

  function adjust(range: Range) {
    const entry = selectedId ? drawn.get(selectedId) : undefined;
    if (!entry) return;
    if (exceedsSelectorLimit(range.toString())) return send({ type: 'selectionTooLong' });
    const { passage: _, ...rest } = entry.highlight;
    const highlight = {
      ...rest,
      ...quote(createSelector(range, content), range),
    };
    erase(highlight.id);
    markAll([highlight], content, keep);
    send({ type: 'highlightSaved', highlight, note: false });
  }

  function setNote(id: string, note: string) {
    const entry = drawn.get(id);
    if (!entry) return;
    const { note: _, ...rest } = entry.highlight;
    entry.highlight = note ? { ...rest, note } : rest;
    drawMarker(entry);
  }

  function remove(id: string) {
    if (selectedId === id) select(null);
    erase(id);
  }

  function select(id: string | null) {
    if (selectedId === id) return;
    selectedId = id;
    if (id) handles.show();
    else handles.hide();
    send({ type: 'highlightTapped', id });
  }

  /** Double tap: the whole paragraph, on or off. */
  function toggleParagraph(target: Element | null): boolean {
    if (!target || target.closest('a')) return false;
    const block = target.closest<HTMLElement>(BLOCK_SELECTORS);
    if (!block || !content.contains(block)) return false;
    const text = articleText(block);
    if (!text.trim()) return false;
    const existing = highlightOfBlock(
      block,
      content,
      [...drawn.values()].map((entry) => entry.highlight)
    );
    if (existing?.note) {
      // Not worth losing a note to a stray double tap: offer it instead.
      select(existing.id);
      return true;
    }
    if (existing) {
      remove(existing.id);
      send({ type: 'highlightRemoved', id: existing.id });
      return true;
    }
    if (exceedsSelectorLimit(text)) {
      send({ type: 'selectionTooLong' });
      return true;
    }
    const range = document.createRange();
    range.selectNodeContents(block);
    const highlight: ReaderHighlight = {
      id: newHighlightId(),
      ...quote(createSelectorForElement(block, content), range),
      createdAt: Date.now(),
    };
    drawFresh(highlight, range);
    send({ type: 'highlightSaved', highlight, note: false });
    return true;
  }

  // --- The live selection ---

  let selected: Range | null = null;
  let lettingGo: ReturnType<typeof setTimeout> | undefined;
  let unit: SelectionUnit = 'word';
  const steps = createSelectionSteps((next) => {
    if (next === unit) return;
    unit = next;
    if (selected) sendSelection(true);
  });

  const sendSelection = (active: boolean) => send({ type: 'selection', active, unit });

  function liveRange(): Range | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!content.contains(range.commonAncestorContainer)) return null;
    return range.toString().trim() ? range : null;
  }

  function letGo() {
    clearTimeout(lettingGo);
    lettingGo = undefined;
    if (!selected) return;
    selected = null;
    steps.clear();
    unit = 'word';
    sendSelection(false);
  }

  document.addEventListener('selectionchange', () => {
    const range = liveRange();
    if (!range) {
      if (selected) lettingGo ??= setTimeout(letGo, LETTING_GO_MS);
      return;
    }
    clearTimeout(lettingGo);
    lettingGo = undefined;
    steps.follow(range);
    const starting = !selected;
    selected = range.cloneRange();
    if (!starting) return;
    select(null);
    sendSelection(true);
  });

  function highlightSelection(note: boolean) {
    const range = selected;
    if (!range) return;
    window.getSelection()?.removeAllRanges();
    letGo();
    if (exceedsSelectorLimit(range.toString())) send({ type: 'selectionTooLong' });
    else make(range, note);
  }

  function growSelection(unit: SelectionUnit) {
    if (steps.grow(unit, content) === 'too-long') send({ type: 'selectionTooLong' });
  }

  // --- Taps ---

  let startX = 0;
  let startY = 0;
  let moved = false;
  // There was a selection, which this touch may be letting go of.
  let touchedSelection = false;
  let tapAt = -Infinity;
  let tapX = 0;
  let tapY = 0;
  let doubleTappedAt = -Infinity;

  content.addEventListener(
    'touchstart',
    (e) => {
      moved = e.touches.length !== 1;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    },
    { passive: true }
  );
  content.addEventListener(
    'touchmove',
    (e) => {
      const { clientX, clientY } = e.touches[0];
      if (Math.hypot(clientX - startX, clientY - startY) > TAP_SLOP_PX) moved = true;
    },
    { passive: true }
  );
  content.addEventListener('touchend', (e) => {
    if (moved || e.touches.length) {
      tapAt = -Infinity;
      return;
    }
    const { clientX, clientY } = e.changedTouches[0];
    const near =
      Math.abs(clientX - tapX) < DOUBLE_TAP_PX && Math.abs(clientY - tapY) < DOUBLE_TAP_PX;
    if (e.timeStamp - tapAt < DOUBLE_TAP_MS && near) {
      tapAt = -Infinity;
      if (toggleParagraph(e.target as Element)) {
        e.preventDefault();
        doubleTappedAt = e.timeStamp;
        window.getSelection()?.removeAllRanges();
      }
      return;
    }
    tapAt = e.timeStamp;
    tapX = clientX;
    tapY = clientY;
  });

  // Anywhere, for a tap can be in the margins too.
  document.addEventListener('touchstart', () => (touchedSelection = !!selected), {
    passive: true,
    capture: true,
  });

  /** A tap on the page. True if it was for a highlight, or let go of something. */
  function tap(e: MouseEvent): boolean {
    if (e.timeStamp - doubleTappedAt < EMULATED_MOUSE_MS) return true;
    const el = (e.target as Element).closest<HTMLElement>('mark.highlight, .note-marker');
    // A link inside a highlight is still a link.
    if ((e.target as Element).closest('a') && !el?.matches('.note-marker')) return false;
    const lettingGo = !!selectedId || touchedSelection;
    select(el?.dataset.highlightId ?? null);
    return !!el || lettingGo;
  }

  const isSelecting = () => !!selected;

  return { isSelecting, setAll, setNote, remove, select, highlightSelection, growSelection, tap };
}
