import { notePlacedSelection } from '../../shared/reader/paginatedSelection';
import {
  BLOCK_SELECTORS,
  expandRange,
  type SelectionUnit,
} from '../../shared/reader/selectionUnits';
import {
  articleText,
  createSelector,
  createSelectorForElement,
  exceedsSelectorLimit,
  findAllInDOM,
} from '../../shared/reader/textSelector';
import { wrapTextRange } from '../../shared/reader/wrapTextRange';
import { createHandles } from './handles';
import type { ReaderEvent, ReaderHighlight } from './messages';

const TAP_SLOP_PX = 10;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
// iOS replays a double tap as clicks, even once it's been handled.
const EMULATED_MOUSE_MS = 700;
// Pressing one of the app's own buttons can let go of the selection on its way to
// running. For this long after, the selection still counts as there.
const LETTING_GO_MS = 400;

// Lucide's message-circle, as the web app draws it.
const NOTE_MARKER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></svg>';

interface Drawn {
  highlight: ReaderHighlight;
  marks: HTMLElement[];
  marker?: HTMLElement;
}

function sameRange(a: Range, b: Range): boolean {
  return (
    a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) === 0
  );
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

  function draw(highlight: ReaderHighlight, range: Range | null, fresh = false) {
    const marks = range
      ? wrapTextRange(range, content, () => {
          const mark = document.createElement('mark');
          mark.className = fresh ? 'highlight fresh' : 'highlight';
          mark.dataset.highlightId = highlight.id;
          return mark;
        })
      : [];
    const entry: Drawn = { highlight, marks };
    drawn.set(highlight.id, entry);
    drawMarker(entry);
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
    for (const mark of entry.marks) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent?.normalize();
    }
  }

  function setAll(highlights: ReaderHighlight[]) {
    handles.hide();
    selectedId = null;
    drawn.clear();
    // All found in one pass over the text. Drawing one moves text nodes about, which
    // the others' live ranges follow, unless they overlap it: those are found again.
    const find = (list: ReaderHighlight[]) =>
      findAllInDOM(
        list.map((h) => h.selector),
        content
      );
    const ranges = find(highlights);
    const quotes = ranges.map((range) => range?.toString());
    highlights.forEach((highlight, i) => {
      const intact = ranges[i]?.toString() === quotes[i];
      draw(highlight, intact ? ranges[i] : find([highlight])[0]);
    });
  }

  // --- Making, moving, removing ---

  function newId(): string {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
  }

  function make(range: Range, note: boolean) {
    const highlight: ReaderHighlight = {
      id: newId(),
      selector: createSelector(range, content),
      createdAt: Date.now(),
    };
    draw(highlight, range, true);
    send({ type: 'highlightSaved', highlight, note });
  }

  function adjust(range: Range) {
    const entry = selectedId ? drawn.get(selectedId) : undefined;
    if (!entry) return;
    if (exceedsSelectorLimit(range.toString())) return send({ type: 'selectionTooLong' });
    const highlight = { ...entry.highlight, selector: createSelector(range, content) };
    // The range rides out the old marks going: it's found again by its quote.
    erase(highlight.id);
    draw(highlight, findAllInDOM([highlight.selector], content)[0]);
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
    const selector = createSelectorForElement(block, content);
    const existing = [...drawn.values()].find(
      ({ highlight: { selector: s } }) =>
        s.exact === selector.exact && s.prefix === selector.prefix && s.suffix === selector.suffix
    );
    if (existing?.highlight.note) {
      // Not worth losing a note to a stray double tap: offer it instead.
      select(existing.highlight.id);
      return true;
    }
    if (existing) {
      remove(existing.highlight.id);
      send({ type: 'highlightRemoved', id: existing.highlight.id });
      return true;
    }
    if (exceedsSelectorLimit(text)) {
      send({ type: 'selectionTooLong' });
      return true;
    }
    const range = document.createRange();
    range.selectNodeContents(block);
    const highlight: ReaderHighlight = { id: newId(), selector, createdAt: Date.now() };
    draw(highlight, range, true);
    send({ type: 'highlightSaved', highlight, note: false });
    return true;
  }

  // --- The live selection ---

  let selected: Range | null = null;
  let lettingGo: ReturnType<typeof setTimeout> | undefined;
  // What the reader selected, which every step (sentence, paragraph) grows from,
  // and the last range a step put up.
  let stepOrigin: Range | null = null;
  let stepApplied: Range | null = null;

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
    selected = stepOrigin = stepApplied = null;
    send({ type: 'selection', active: false });
  }

  document.addEventListener('selectionchange', () => {
    const range = liveRange();
    if (!range) {
      if (selected) lettingGo ??= setTimeout(letGo, LETTING_GO_MS);
      return;
    }
    clearTimeout(lettingGo);
    lettingGo = undefined;
    if (!stepApplied || !sameRange(range, stepApplied)) {
      stepOrigin = range.cloneRange();
      stepApplied = null;
    }
    const starting = !selected;
    selected = range.cloneRange();
    if (!starting) return;
    select(null);
    send({ type: 'selection', active: true });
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
    const range = stepOrigin && expandRange(stepOrigin, unit, content);
    const selection = window.getSelection();
    if (!range || !selection) return;
    if (exceedsSelectorLimit(range.toString())) return send({ type: 'selectionTooLong' });
    stepApplied = range.cloneRange();
    selection.removeAllRanges();
    selection.addRange(range);
    notePlacedSelection(selection);
  }

  // --- Taps ---

  let startX = 0;
  let startY = 0;
  let moved = false;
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

  /** A tap on the article. True if it was for a highlight. */
  function tap(e: MouseEvent): boolean {
    if (e.timeStamp - doubleTappedAt < EMULATED_MOUSE_MS) return true;
    const el = (e.target as Element).closest<HTMLElement>('mark.highlight, .note-marker');
    // A link inside a highlight is still a link.
    if ((e.target as Element).closest('a') && !el?.matches('.note-marker')) return false;
    select(el?.dataset.highlightId ?? null);
    return !!el;
  }

  return { setAll, setNote, remove, select, highlightSelection, growSelection, tap };
}
