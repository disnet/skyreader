import {
  highlightOfBlock,
  markAll,
  markRange,
  newHighlightId,
  NOTE_MARKER_SVG,
  unmark,
} from '../../shared/reader/highlightMarks';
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
  findTextInDOM,
  passageText,
  type TextQuoteSelector,
} from '../../shared/reader/textSelector';
import { createHandles } from './handles';
import type { ReaderEvent, ReaderHighlight } from './messages';
import { createPress } from './press';

export const TAP_SLOP_PX = 10;
export const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
// iOS replays a double tap as clicks, even once it's been handled.
const EMULATED_MOUSE_MS = 700;
// The last is the first again: back to what was chosen.
const SIZES: SelectionUnit[] = ['word', 'sentence', 'paragraph'];

interface Drawn {
  highlight: ReaderHighlight;
  marks: HTMLElement[];
  marker?: HTMLElement;
}

interface HighlightsParams {
  viewport: HTMLElement;
  content: HTMLElement;
  /** The page being read, or null when the text scrolls. */
  page: () => DOMRect | null;
  turn: (direction: 1 | -1) => boolean;
  send: (event: ReaderEvent) => void;
}

export function createHighlights({ viewport, content, page, turn, send }: HighlightsParams) {
  const drawn = new Map<string, Drawn>();
  let selectedId: string | null = null;
  // The highlight just made, until it's let go of: what the finger chose, and what it has
  // been taken to since.
  let made: { chosen: TextQuoteSelector; size: SelectionUnit } | null = null;
  let grow: SelectionUnit | null = null;

  const handles = createHandles({
    viewport,
    content,
    marks: () => (selectedId ? (drawn.get(selectedId)?.marks ?? []) : []),
    onAdjust: (range) => {
      adjust(range);
      // The passage is the reader's own now, and grows from there.
      if (made && selectedId)
        made = { chosen: drawn.get(selectedId)!.highlight.selector, size: 'word' };
      shown();
    },
    onLeave: () => select(null),
    onPlace: (box) => send({ type: 'highlightAt', box, grow }),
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
    press.cancel();
    select(null);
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

  function make(range: Range) {
    const highlight: ReaderHighlight = {
      id: newHighlightId(),
      ...quote(createSelector(range, content), range),
      createdAt: Date.now(),
    };
    drawFresh(highlight, range);
    send({ type: 'highlightSaved', highlight });
    select(highlight.id, { chosen: highlight.selector, size: 'word' });
  }

  /** What the highlight just made becomes at its next size, or null when all are the same. */
  function nextSize(): { size: SelectionUnit; range: Range } | null {
    const entry = selectedId ? drawn.get(selectedId) : undefined;
    const chosen = entry && made && findTextInDOM(made.chosen, content);
    if (!entry || !made || !chosen) return null;
    const at = SIZES.indexOf(made.size);
    for (const size of [...SIZES.slice(at + 1), ...SIZES.slice(0, at)]) {
      const range = size === 'word' ? chosen : expandRange(chosen, size, content);
      const text = range?.toString();
      if (!range || !text || exceedsSelectorLimit(text)) continue;
      if (text !== entry.highlight.selector.exact) return { size, range };
    }
    return null;
  }

  function growHighlight() {
    const next = nextSize();
    if (!next) return;
    adjust(next.range);
    made!.size = next.size;
    shown();
  }

  /** The tapped highlight is on the page as it now is. */
  function shown() {
    grow = nextSize()?.size ?? null;
    handles.show();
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
    send({ type: 'highlightSaved', highlight });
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

  /** What each highlight's first words are in. */
  const starts = () => [...drawn.values()].flatMap(({ marks }) => marks.slice(0, 1));

  const all = () => [...drawn.values()].map(({ highlight: { id }, marks }) => ({ id, marks }));

  function select(id: string | null, fresh: typeof made = null) {
    if (selectedId === id) return;
    selectedId = id;
    made = fresh;
    send({ type: 'highlightTapped', id });
    if (id) shown();
    else handles.hide();
  }

  /** Double tap: the whole paragraph, on or off. */
  function toggleParagraph(target: Element | null): boolean {
    if (!target || target.closest('a, .time, img')) return false;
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
    send({ type: 'highlightSaved', highlight });
    return true;
  }

  const press = createPress({
    viewport,
    content,
    page,
    turn,
    onHold: (target) => {
      // Held on a highlight, it's that one the reader means.
      const mark = target.closest<HTMLElement>('mark.highlight');
      select(mark?.dataset.highlightId ?? null);
      if (mark) return false;
      send({ type: 'selecting', active: true });
      return true;
    },
    onChosen: (range) => {
      send({ type: 'selecting', active: false });
      if (!range) return;
      if (exceedsSelectorLimit(range.toString())) send({ type: 'selectionTooLong' });
      else make(range);
    },
  });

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
      }
      return;
    }
    tapAt = e.timeStamp;
    tapX = clientX;
    tapY = clientY;
  });

  /** A tap on the page. True if it was for a highlight, or let go of something. */
  function tap(e: MouseEvent): boolean {
    if (e.timeStamp - doubleTappedAt < EMULATED_MOUSE_MS) return true;
    const el = (e.target as Element).closest<HTMLElement>('mark.highlight, .note-marker');
    // A link inside a highlight is still a link, and so is a transcript's time.
    if ((e.target as Element).closest('a, .time') && !el?.matches('.note-marker')) return false;
    const lettingGo = !!selectedId;
    select(el?.dataset.highlightId ?? null);
    return !!el || lettingGo;
  }

  return {
    isPressing: press.isPressing,
    isSelected: () => !!selectedId,
    setAll,
    setNote,
    remove,
    select,
    growHighlight,
    starts,
    all,
    tap,
  };
}
