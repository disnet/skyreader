import { onDestroy } from 'svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import {
  articleText,
  createSelector,
  createSelectorForElement,
  exceedsSelectorLimit,
  findTextInDOM,
  passageText,
} from '$lib/utils/textSelector';
import { toastStore } from '$lib/stores/toast.svelte';
import { auth } from '$lib/stores/auth.svelte';
import { blueskyComposerStore } from '$lib/stores/blueskyComposer.svelte';
import { saveHighlightImage } from '$lib/utils/highlightImage';
import { highlightQuote } from '$lib/utils/highlightSource';
import { noteFromPassage, sembleConnectionStore } from '$lib/stores/sembleConnection.svelte';
import { mentionLaneItemsStore } from '$lib/stores/mentionLaneItems.svelte';
import {
  isHighlightOnMargin,
  setHighlightsMarginVisibility,
  saveHighlightToMargin as saveToMargin,
  removeHighlightFromMargin,
  updateHighlightNoteOnMargin,
} from '$lib/services/marginHighlights';
import type { ItemLabelType, Highlight, TextQuoteSelector } from '$lib/types';
import { wrapTextRange } from '$lib/utils/wrapTextRange';
import { offerToWorkspace } from '$lib/workspace/bridge.svelte';
import type { WorkspaceItem } from '$lib/workspace/protocol';
import { notePlacedSelection, visibleClientRect } from '$lib/utils/paginatedSelection';
import { MARGINALIA_ATTR } from '$lib/utils/textSelector';
import { marginPublishQueue } from '$lib/stores/marginPublishQueue.svelte';
import { GLOSS_MARKER_SVG, inkVariant } from '$lib/utils/marginaliaInk';
import {
  BLOCK_SELECTORS,
  SELECTION_UNITS,
  expandRange,
  type SelectionUnit,
} from '$lib/utils/selectionUnits';
const INTERACTIVE_MEDIA_SELECTOR = 'video, audio, iframe, embed, object';

// How far a finger may travel and still count as a tap rather than a drag.
// Matches the slop a double-tap pair is allowed between its two taps.
const TAP_SLOP_PX = 10;

// How long after a touch ends the browser may still be replaying that gesture as
// emulated mouse events. Comfortably past what iOS actually takes (~20ms), and
// far short of any interval a person could produce between letting go of the
// screen and double-clicking a mouse.
const EMULATED_MOUSE_MS = 700;

// The inline note marker appended after a highlight that carries a note. A small
// comment glyph (Lucide message-circle), tinted into the highlight gold so it
// reads as part of the highlight rather than new chrome. Injected as raw DOM
// (the marks themselves are too), so the icon is inlined rather than rendered
// via the Icon component. Styled in SavedReader's `.highlight-note-marker`.
const NOTE_MARKER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></svg>';

/**
 * How a host lays out notes.
 * - `legacy`: the floating popover/peek surfaces (the article card, the daily
 *   magazine). Marks are flat.
 * - `margin`: notes live in the page margin (the host renders them from this
 *   hook's state); nothing marks the note inline because the note is visible.
 * - `gloss`: no margin to use; an inline marker unfolds the note under its
 *   paragraph (the host renders the gloss).
 */
export type HighlightLayout = 'legacy' | 'margin' | 'gloss';

const MARGINALIA_SELECTOR = `[${MARGINALIA_ATTR}]`;

function isWebUrl(url: string | null | undefined): url is string {
  return !!url && /^https?:\/\//i.test(url);
}

function canHover(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(hover: hover)').matches;
}

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8);
}

/**
 * A new highlight carries its article's title and URL: the label is all the
 * search index sees of an item that was only highlighted — never saved, from a
 * feed since left, or a document it can't look up — and without them the hit
 * reads "Untitled".
 */
function makeHighlight(
  selector: TextQuoteSelector,
  source: { url?: string; title?: string; passage?: string },
  note?: string
): Highlight {
  const trimmed = note?.trim();
  const url = source.url && /^https?:\/\//i.test(source.url) ? source.url : undefined;
  const title = source.title?.trim();
  return {
    id: generateId(),
    selector,
    createdAt: Date.now(),
    ...(trimmed ? { note: trimmed } : {}),
    ...(url ? { sourceUrl: url } : {}),
    ...(title ? { sourceTitle: title } : {}),
    ...(source.passage ? { passage: source.passage } : {}),
  };
}

interface HighlightParams {
  contentEl: () => HTMLElement | undefined;
  itemKey: () => string;
  itemType: () => ItemLabelType;
  enabled: () => boolean;
  // Article URL/title, used as the target when saving a highlight to Margin.
  itemUrl?: () => string | undefined;
  itemTitle?: () => string | undefined;
  /** How notes are laid out; `legacy` when omitted. See `HighlightLayout`. */
  layout?: () => HighlightLayout;
  /** Highlights from an earlier reading of the piece (utils/readings.ts):
   *  drawn fainter, or inkless while `hideEarlier` says so. */
  earlier?: () => Set<string>;
  hideEarlier?: () => boolean;
}

export function useHighlights(params: HighlightParams) {
  /**
   * The passage as it reads in the article, blocks kept (`passageText`), when
   * that differs from the selector's run-together `exact`. Undefined where the
   * text body isn't on the page (the original PDF's pages) or nothing differs.
   */
  function passageOf(selector: TextQuoteSelector): string | undefined {
    const container = params.contentEl();
    if (!container) return undefined;
    const range = findTextInDOM(selector, container);
    if (!range) return undefined;
    const text = passageText(range);
    return text && text !== selector.exact.replace(/\s+/g, ' ').trim() ? text : undefined;
  }

  /** A highlight's passage to show: as recorded, else as the page reads now. */
  function quoteOf(hl: Highlight): string {
    return hl.passage ?? passageOf(hl.selector) ?? highlightQuote(hl);
  }

  function highlightSource(selector?: TextQuoteSelector) {
    return {
      url: params.itemUrl?.(),
      title: params.itemTitle?.(),
      passage: selector ? passageOf(selector) : undefined,
    };
  }

  // State exposed for the component to render the popover. `view` mode is the
  // read-first surface for a highlight's note (note text + Edit/Remove), opened
  // by clicking the inline note marker; `create`/`remove` are the selection and
  // existing-highlight toolbars.
  let popoverState = $state<{
    mode: 'create' | 'remove' | 'view';
    anchorRect: DOMRect;
    pendingSelector?: TextQuoteSelector;
    highlightId?: string;
    // Live anchors, so the popover can track what it points at while the reader
    // scrolls: the mark/marker element for an existing highlight, or a cloned
    // range for a selection (which outlives the selection being cleared).
    anchorEl?: HTMLElement;
    anchorRange?: Range;
    // A highlight drawn by another view of the text (the original PDF's pages),
    // which knows where its passage is now.
    getRect?: () => DOMRect | null;
    // A selection in the article body, which can be grown to its sentence or
    // paragraph (see `setSelectionUnit`). Not one on the PDF's pages.
    steppable?: boolean;
  } | null>(null);

  // --- Selection steps ---
  // The selection the reader made (snapped to whole words), which every step is
  // taken from; the unit it is currently grown to; and the range we last put on
  // the page, so `selectionchange` can tell our own step from the reader
  // dragging a handle (which starts over from their new selection).
  let stepOrigin: Range | null = null;
  let stepUnit = $state<SelectionUnit>('word');
  let stepApplied: Range | null = null;
  // A touch selection in the article is live: the host shows the selection bar.
  let touchSelectionLive = $state(false);
  // A finger is down on the touch selection bar. A selection that collapses
  // meanwhile is the press's doing, not the reader letting go, and is only
  // acted on once the press ends without having put a new selection up.
  let barPressed = false;
  let collapsedDuringPress = false;

  // Desktop-only hover peek: a read-only preview of a note when the pointer
  // rests on its marker. Never set on touch (gated by `canHover`).
  let notePeek = $state<{ anchorRect: DOMRect; note: string } | null>(null);

  let currentEl: HTMLElement | null = null;
  let dblclickHandler: ((e: MouseEvent) => void) | null = null;
  let mousedownHandler: ((e: MouseEvent) => void) | null = null;
  let pointerdownHandler: ((e: PointerEvent) => void) | null = null;
  let mouseupHandler: ((e: MouseEvent) => void) | null = null;
  let clickHandler: ((e: MouseEvent) => void) | null = null;
  let touchstartHandler: ((e: TouchEvent) => void) | null = null;
  let touchmoveHandler: ((e: TouchEvent) => void) | null = null;
  let touchendHandler: ((e: TouchEvent) => void) | null = null;
  let selectionchangeHandler: (() => void) | null = null;
  let keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  let selectionKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  let mouseoverHandler: ((e: MouseEvent) => void) | null = null;
  let mouseoutHandler: ((e: MouseEvent) => void) | null = null;
  let appliedMarks: HTMLElement[] = [];
  let appliedNoteMarkers: HTMLElement[] = [];

  // --- Marginalia state (the `margin` and `gloss` layouts) ---
  // Bumped every time the marks are re-drawn, so a host laying notes out
  // against them knows to re-measure.
  let marksVersion = $state(0);
  // The highlight whose note editor is open, wherever the host draws it.
  let editingId = $state<string | null>(null);
  // Gloss layout: the highlight whose note is unfolded under its paragraph.
  let glossId = $state<string | null>(null);
  // The highlight being pointed at — from its passage or from its note — so the
  // two can light up together.
  let activeId = $state<string | null>(null);
  // A highlight made a moment ago, drawn on with the stroke animation once.
  let freshId: string | null = null;

  function layout(): HighlightLayout {
    return params.layout?.() ?? 'legacy';
  }

  // Touch bookkeeping. Mobile browsers don't emit `dblclick`/`mouseup` for
  // tap-to-highlight or touch text selection, so we synthesize both. A
  // double-tap highlights the paragraph. For text selection we keep the native
  // selection (so iOS's Copy/Look Up menu still works) and stash the selector;
  // the private highlight is created once the user clears the selection.
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let sawTouch = false;
  // Where the finger landed, and whether it travelled far enough to be a drag
  // rather than a tap. A drag that ends on live text is a selection gesture
  // (drag-select, or a native handle being moved) and must not seed a
  // double-tap; a stationary tap never is, however much text happens to be
  // selected at the time. See `handleTouchEnd`.
  let touchStartX = 0;
  let touchStartY = 0;
  let touchDragged = false;
  // When the last touch lifted, so the emulated mouse events the browser replays
  // from it can be told apart from a real mouse. See `handleDblClick`.
  let lastTouchEndAt = 0;
  let pendingTouchSelector: TextQuoteSelector | null = null;
  // A live touch selection that has grown past what a selector can carry. Held
  // until the selection collapses so the reader hears about it once, when they
  // let go, instead of on every `selectionchange` of the drag.
  let touchSelectionTooLong = false;
  // Pointer bookkeeping, recorded on the way down so `mouseup` knows what kind of
  // gesture it is finishing.
  //
  // `pressStartedInContent` separates a drag through the prose (which should
  // offer a popover, even when the pointer is released past the edge of the
  // article — the reason the mouseup listener is on `document`) from a press on
  // the chrome around it, whose own mouseup must not be answered with a
  // selection toolbar.
  //
  // `lastPointerWasMouse` refines `sawTouch`, which latches on the first touch
  // and never resets: on a hybrid machine (a touchscreen laptop) it stays true
  // for subsequent mouse gestures, so it can't decide on its own whether a
  // collapse came from a touch.
  let pressStartedInContent = false;
  let lastPointerWasMouse = false;
  // The paragraph a double-click has just highlighted (or un-highlighted),
  // cleared by the next fresh press. The second click's `mouseup` has already
  // scheduled its selection check by then, and the word the browser selected
  // on that click must not come back as a toolbar offering a second highlight;
  // nor must the paragraph a triple-click's third press selects.
  let dblclickBlock: HTMLElement | null = null;
  // The highlight the reader has tapped, and so the one wearing grab handles.
  // Reactive: the host renders the handles from it. It outlives the popover on
  // purpose — grabbing a handle is a press outside the popover, which closes it,
  // and the handles have to survive their own drag.
  let selectedHighlightId = $state<string | null>(null);

  /**
   * A highlight longer than `MAX_EXACT_LENGTH` can't be stored without quietly
   * dropping its tail, so nothing is written and the reader is told. Paged
   * reading is what made this reachable: a selection now runs across page turns.
   */
  function reportTooLong() {
    toastStore.update(toastStore.add('Selection too long to highlight'), 'error');
  }

  function applyHighlights() {
    clearMarks();
    const el = params.contentEl();
    if (!el) return;

    const mode = layout();
    const highlights = itemLabelsStore.getHighlights(params.itemKey());
    const earlier = params.earlier?.() ?? new Set<string>();
    const hideEarlier = params.hideEarlier?.() ?? false;
    for (const highlight of highlights) {
      const isEarlier = earlier.has(highlight.id);
      const hidden = isEarlier && hideEarlier;
      const range = findTextInDOM(highlight.selector, el);
      if (!range) continue;
      const before = appliedMarks.length;
      wrapRange(range, highlight.id);
      // Hidden still gets its marks, inkless (app.css), so a tap on the passage
      // finds this highlight rather than making a second one.
      if (isEarlier) {
        for (const mark of appliedMarks.slice(before)) {
          mark.dataset.reading = hidden ? 'hidden' : 'earlier';
        }
      }
      if (mode !== 'legacy') inkMarks(appliedMarks.slice(before), highlight.id);
      // A note gets an inline marker after the highlight's final mark — except
      // in the margin layout, where the note itself is on the page.
      if (highlight.note && mode !== 'margin' && !hidden) {
        const lastMark = appliedMarks[appliedMarks.length - 1];
        if (lastMark && appliedMarks.length > before) insertNoteMarker(lastMark, highlight.id);
      }
    }
    freshId = null;
    paintActive();
    marksVersion++;
  }

  /**
   * Dress a highlight's marks for the hand-drawn ink (app.css
   * `.marginalia-ink`): which stroke variant it wears, and which of its marks
   * carry the passage's real ends — a passage crossing a link or an <em> is
   * several marks, and only the outer ends get the ragged caps.
   */
  function inkMarks(marks: HTMLElement[], highlightId: string) {
    const variant = String(inkVariant(highlightId));
    marks.forEach((mark, i) => {
      mark.dataset.ink = variant;
      const first = i === 0;
      const last = i === marks.length - 1;
      if (!(first && last)) mark.dataset.edge = first ? 'start' : last ? 'end' : 'mid';
      if (highlightId === freshId) {
        mark.classList.add('ink-drawing');
        mark.addEventListener('animationend', () => mark.classList.remove('ink-drawing'), {
          once: true,
        });
      }
    });
  }

  /** Light up the active highlight's marks (and only those). */
  function paintActive() {
    for (const mark of appliedMarks) {
      mark.classList.toggle('is-active', !!activeId && mark.dataset.highlightId === activeId);
    }
  }

  function setActive(id: string | null) {
    if (activeId === id) return;
    activeId = id;
    paintActive();
  }

  /** Append the inline comment-glyph marker immediately after a highlight's last mark. */
  function insertNoteMarker(afterMark: HTMLElement, highlightId: string) {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'highlight-note-marker';
    marker.dataset.highlightId = highlightId;
    if (layout() === 'gloss') {
      marker.setAttribute('aria-label', 'Note');
      marker.setAttribute('aria-expanded', String(glossId === highlightId));
      marker.innerHTML = GLOSS_MARKER_SVG;
    } else {
      marker.setAttribute('aria-label', 'Show note');
      marker.innerHTML = NOTE_MARKER_SVG;
    }
    afterMark.after(marker);
    appliedNoteMarkers.push(marker);
  }

  function wrapRange(range: Range, highlightId: string) {
    // For ranges within a single text node, use surroundContents
    if (
      range.startContainer === range.endContainer &&
      range.startContainer.nodeType === Node.TEXT_NODE
    ) {
      const mark = document.createElement('mark');
      mark.className = 'highlight';
      mark.dataset.highlightId = highlightId;
      try {
        range.surroundContents(mark);
        appliedMarks.push(mark);
      } catch {
        // surroundContents can fail if range crosses element boundaries
        wrapRangeMultiNode(range, highlightId);
      }
      return;
    }

    wrapRangeMultiNode(range, highlightId);
  }

  function wrapRangeMultiNode(range: Range, highlightId: string) {
    const container = params.contentEl();
    if (!container) return;
    appliedMarks.push(
      ...wrapTextRange(range, container, () => {
        const mark = document.createElement('mark');
        mark.className = 'highlight';
        mark.dataset.highlightId = highlightId;
        return mark;
      })
    );
  }

  function clearMarks() {
    // Remove note markers first so the subsequent `normalize()` can merge the
    // text nodes the markers were sitting between.
    for (const marker of appliedNoteMarkers) marker.remove();
    appliedNoteMarkers = [];
    for (const mark of appliedMarks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize();
    }
    appliedMarks = [];
  }

  /**
   * Toggle a whole-paragraph highlight for the block element containing `target`.
   * Shared by desktop double-click and mobile double-tap. Returns `'toggled'`
   * when a highlight was created or removed and `'too-long'` when the paragraph
   * was refused as too long to store (both truthy, so callers can suppress
   * default gestures), else false.
   */
  function highlightParagraph(target: HTMLElement | null): 'toggled' | 'too-long' | false {
    if (!target) return false;
    // A note drawn into the body (the gloss) is not article text.
    if (target.closest(MARGINALIA_SELECTOR)) return false;
    // Don't intercept interactive content.
    if (target.closest(`a, ${INTERACTIVE_MEDIA_SELECTOR}`)) return false;

    const blockEl = target.closest(BLOCK_SELECTORS) as HTMLElement | null;
    if (!blockEl) return false;

    const container = params.contentEl();
    if (!container || !container.contains(blockEl)) return false;

    // Check if this paragraph already has a highlight
    const highlights = itemLabelsStore.getHighlights(params.itemKey());
    const paragraphText = articleText(blockEl);
    const existingHighlight = highlights.find((h) => h.selector.exact === paragraphText);

    if (existingHighlight) {
      // Toggle off: remove the highlight, and the toolbar and handles the
      // gesture's own clicks raised on it.
      void removeFromMargin(existingHighlight);
      itemLabelsStore.removeHighlight(params.itemKey(), existingHighlight.id);
      if (popoverState?.highlightId === existingHighlight.id) popoverState = null;
      if (selectedHighlightId === existingHighlight.id) selectedHighlightId = null;
      requestAnimationFrame(applyHighlights);
      return 'toggled';
    }

    // Create a highlight for the whole paragraph
    if (exceedsSelectorLimit(paragraphText)) {
      reportTooLong();
      return 'too-long';
    }
    const selector = createSelectorForElement(blockEl, container);
    const highlight = makeHighlight(selector, highlightSource(selector));
    itemLabelsStore.addHighlight(params.itemKey(), params.itemType(), highlight);
    freshId = highlight.id;
    requestAnimationFrame(applyHighlights);
    return 'toggled';
  }

  function handleDblClick(e: MouseEvent) {
    if (!params.enabled()) return;
    // iOS synthesizes a full mouse sequence — `click` *and* `dblclick` — from a
    // double tap, and does it even when the `touchend` was `preventDefault()`ed
    // (measured on iPadOS 26: dblclick lands ~20ms after the touchend that
    // already handled the gesture). `highlightParagraph` toggles, so acting on
    // that echo would remove the highlight the touch path had just created and
    // the gesture would look like it did nothing at all. The touch path owns
    // double-tap; this handler is for real mouse double-clicks only.
    if (Date.now() - lastTouchEndAt < EMULATED_MOUSE_MS) return;
    // A paragraph refused as too long leaves the word, and its toolbar, to be
    // highlighted instead.
    if (highlightParagraph(e.target as HTMLElement) !== 'toggled') return;
    // The paragraph is the answer to a double-click; the word the browser
    // selected on the way is not a second one.
    dblclickBlock = (e.target as HTMLElement).closest(BLOCK_SELECTORS) as HTMLElement | null;
    window.getSelection()?.removeAllRanges();
  }

  /** Record where the finger landed, so `touchend` can tell a tap from a drag. */
  function handleTouchStart(e: TouchEvent) {
    sawTouch = true;
    if (e.touches.length !== 1) {
      // A second finger ends any single-finger reasoning about this gesture.
      touchDragged = true;
      return;
    }
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    touchDragged = false;
  }

  function handleTouchMove(e: TouchEvent) {
    if (touchDragged || e.touches.length !== 1) return;
    const touch = e.touches[0];
    if (
      Math.abs(touch.clientX - touchStartX) > TAP_SLOP_PX ||
      Math.abs(touch.clientY - touchStartY) > TAP_SLOP_PX
    ) {
      touchDragged = true;
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    if (!params.enabled()) return;
    lastTouchEndAt = Date.now();
    // Only single-finger gestures participate.
    if (e.changedTouches.length !== 1) return;
    sawTouch = true;

    const touch = e.changedTouches[0];
    const now = Date.now();
    const dt = now - lastTapTime;
    const dx = Math.abs(touch.clientX - lastTapX);
    const dy = Math.abs(touch.clientY - lastTapY);

    // Double-tap: highlight the whole paragraph (checked first, since a
    // double-tap also selects a word).
    if (lastTapTime && dt < 300 && dx < 30 && dy < 30) {
      pendingTouchSelector = null;
      const target =
        (e.target as HTMLElement | null) ??
        (document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null);
      if (highlightParagraph(target)) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
      }
      lastTapTime = 0;
      return;
    }

    // A *drag* that ends on live text is a selection gesture — a drag-select, or
    // a native selection handle being moved — never the first half of a double
    // tap, so don't seed a pair it could complete. The movement test is what
    // keeps this narrow: on iOS a word stays selected (with its callout) long
    // after the gesture that made it, including through the taps that dismiss
    // it, so keying off a live selection alone would zero the seed on every tap
    // that followed a selection and kill double-tap-to-highlight outright.
    //
    // This also runs *after* the double-tap branch on purpose: the second tap of
    // a pair has a live word selection of its own on iOS.
    if (touchDragged && selectionInContent()) {
      lastTapTime = 0;
      return;
    }

    // Otherwise remember the tap so the next one can complete a double-tap.
    // Text selections are tracked via `selectionchange`, not here.
    lastTapTime = now;
    lastTapX = touch.clientX;
    lastTapY = touch.clientY;
  }

  /**
   * Touch selection lifecycle. We never clear the user's selection ourselves —
   * that would dismiss iOS's native Copy/Look Up menu. Instead we stash the
   * selector while a selection is live, then create a private highlight when the
   * user clears it (selection collapses).
   */
  function handleSelectionChange() {
    if (!params.enabled()) return;

    // Pointer devices commit from the mouseup popover. This asks for a touch
    // *gesture*, not merely a touch-capable device: on a hybrid machine the
    // sticky `sawTouch` would otherwise route mouse drags down here too.
    if (!touchGesture()) {
      // A mouse selection on a hybrid machine replaces a touch one: the touch
      // bar, and what it would have highlighted, go with it. (A step the bar
      // itself took, clicked with the mouse, is not a replacement.)
      if (touchSelectionLive) {
        const current = window.getSelection();
        const ours =
          !!stepApplied && !!current?.rangeCount && rangesEqual(current.getRangeAt(0), stepApplied);
        if (!ours) {
          touchSelectionLive = false;
          pendingTouchSelector = null;
          touchSelectionTooLong = false;
        }
      }
      return;
    }

    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      const container = params.contentEl();
      if (container && container.contains(range.commonAncestorContainer)) {
        // The bar's steps start from what the reader selected; a selection we
        // put there ourselves (a step) keeps the origin it was taken from.
        if (!stepApplied || !rangesEqual(range, stepApplied)) {
          stepOrigin = range.cloneRange();
          stepUnit = 'word';
          stepApplied = null;
        }
        touchSelectionLive = true;
        const selectedText = range.toString().trim();
        if (selectedText.length >= 3) {
          // Report over-long only once the reader lets go: `selectionchange`
          // fires on every handle movement, and a toast per frame of a drag
          // that is merely passing through 5 000 characters is noise.
          if (exceedsSelectorLimit(range.toString())) {
            pendingTouchSelector = null;
            touchSelectionTooLong = true;
            return;
          }
          touchSelectionTooLong = false;
          pendingTouchSelector = createSelector(range, container);
          return;
        }
      }
      // Selection is outside our content or too short — nothing to highlight.
      pendingTouchSelector = null;
      touchSelectionTooLong = false;
      if (!container || !container.contains(range.commonAncestorContainer)) {
        touchSelectionLive = false;
      }
      return;
    }

    // A tap on the selection bar can dismiss the native selection on its way to
    // the button. That's the bar's press, not the reader letting go: the step
    // (or Highlight) it lands on decides what happens. See `releaseTouchSelection`.
    if (touchSelectionLive && barPressed) {
      collapsedDuringPress = true;
      return;
    }
    touchSelectionLive = false;
    stepOrigin = null;
    stepApplied = null;

    // Selection collapsed: realize the pending highlight, if any.
    if (!pendingTouchSelector) {
      if (touchSelectionTooLong) {
        // The reader made a selection we can't store faithfully. Say so — the
        // next drag can be shorter.
        touchSelectionTooLong = false;
        reportTooLong();
      }
      return;
    }
    const selector = pendingTouchSelector;
    pendingTouchSelector = null;
    const highlight = makeHighlight(selector, highlightSource(selector));
    itemLabelsStore.addHighlight(params.itemKey(), params.itemType(), highlight);
    freshId = highlight.id;
    requestAnimationFrame(applyHighlights);
  }

  /** True when the gesture in progress is a touch, not a mouse press. */
  function touchGesture(): boolean {
    return sawTouch && !lastPointerWasMouse;
  }

  /** A live, non-collapsed selection inside the article — anything else is not ours. */
  function selectionInContent(): boolean {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    const container = params.contentEl();
    return !!container && container.contains(selection.getRangeAt(0).commonAncestorContainer);
  }

  function rangesEqual(a: Range, b: Range): boolean {
    return (
      a.startContainer === b.startContainer &&
      a.startOffset === b.startOffset &&
      a.endContainer === b.endContainer &&
      a.endOffset === b.endOffset
    );
  }

  /** Put `range` on the page as the live selection. */
  function showSelection(range: Range) {
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
    notePlacedSelection(selection);
  }

  /**
   * Grow the live selection to `unit` around what the reader selected (or back
   * down to it): the toolbar's and the touch bar's Words · Sentence · Paragraph.
   */
  function setSelectionUnit(unit: SelectionUnit) {
    const container = params.contentEl();
    if (!container || !stepOrigin) return;
    const range = expandRange(stepOrigin, unit, container);
    if (!range) return;
    if (exceedsSelectorLimit(range.toString())) {
      reportTooLong();
      return;
    }
    stepUnit = unit;
    stepApplied = range.cloneRange();
    showSelection(range);
    const selector = createSelector(range, container);
    if (popoverState?.mode === 'create' && popoverState.steppable) {
      const rect = selectionAnchorRect(range);
      popoverState = {
        ...popoverState,
        anchorRect: rect ?? popoverState.anchorRect,
        pendingSelector: selector,
        anchorRange: range.cloneRange(),
      };
    }
    if (touchSelectionLive) {
      pendingTouchSelector = selector;
      touchSelectionTooLong = false;
    }
  }

  /** One step bigger (+1) or smaller (-1) than the selection is now. */
  function stepSelection(direction: 1 | -1) {
    const next = SELECTION_UNITS[SELECTION_UNITS.indexOf(stepUnit) + direction];
    if (next) setSelectionUnit(next);
  }

  /** The touch bar is being pressed: a selection that collapses now is the press's doing. */
  function holdTouchSelection() {
    barPressed = true;
    collapsedDuringPress = false;
  }

  /**
   * The press on the touch bar has ended, after whatever it pressed has run. If
   * it dismissed the selection and nothing put one back (a finger slid off a
   * button, a tap on the bar's edge), that collapse is the reader letting go
   * after all.
   */
  function releaseTouchSelection() {
    barPressed = false;
    if (!collapsedDuringPress) return;
    collapsedDuringPress = false;
    if (!selectionInContent()) handleSelectionChange();
  }

  /** The touch bar's Highlight: the selection, highlighted now rather than on letting go. */
  function highlightTouchSelection() {
    let selector = pendingTouchSelector;
    // Letting go ignores a selection under three letters (an accidental
    // touch); pressing Highlight on one is no accident.
    const container = params.contentEl();
    const selection = window.getSelection();
    if (!selector && !touchSelectionTooLong && container && selectionInContent() && selection) {
      const range = selection.getRangeAt(0);
      if (range.toString().trim()) selector = createSelector(range, container);
    }
    pendingTouchSelector = null;
    touchSelectionLive = false;
    stepOrigin = null;
    stepApplied = null;
    window.getSelection()?.removeAllRanges();
    if (!selector) {
      if (touchSelectionTooLong) {
        touchSelectionTooLong = false;
        reportTooLong();
      }
      return;
    }
    const highlight = makeHighlight(selector, highlightSource(selector));
    itemLabelsStore.addHighlight(params.itemKey(), params.itemType(), highlight);
    freshId = highlight.id;
    requestAnimationFrame(applyHighlights);
  }

  /**
   * With the selection toolbar up: E grows the selection a step, Shift E
   * shrinks it, H highlights it. Ahead of every other key handler (window,
   * capture), since the reader's own E archives and H marks a paragraph.
   */
  function handleSelectionKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (popoverState?.mode !== 'create') return;
    // The popover's own note editor is open (hosts without a margin): its
    // keys are the note's, even once focus has strayed from the box.
    if (document.querySelector('.highlight-popover.note-view')) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    )
      return;
    const key = e.key.toLowerCase();
    if (key === 'e' && popoverState.steppable) {
      stepSelection(e.shiftKey ? -1 : 1);
    } else if (key === 'h' && !e.shiftKey) {
      createHighlightFromPopover();
    } else {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  /** Remember where (and with what) the pointer went down. See the fields' notes. */
  function handleMouseDown(e: MouseEvent) {
    if (e.detail <= 1) dblclickBlock = null;
    const container = params.contentEl();
    const target = e.target as Node | null;
    pressStartedInContent =
      !!container &&
      !!target &&
      container.contains(target) &&
      !(target instanceof Element && target.closest(MARGINALIA_SELECTOR));
  }

  function handlePointerDown(e: PointerEvent) {
    lastPointerWasMouse = e.pointerType === 'mouse';
    if (!selectedHighlightId) return;
    const target = e.target as HTMLElement | null;
    // A press on the handles, on the toolbar that came up with them, or on the
    // highlight they belong to is part of working on that highlight. Anything
    // else — including a press that starts a fresh selection — deselects it.
    if (target?.closest?.('.highlight-handles, .highlight-popover, .marginalia-note')) return;
    const mark = target?.closest?.('mark.highlight') as HTMLElement | null;
    if (mark?.dataset.highlightId === selectedHighlightId) return;
    selectedHighlightId = null;
  }

  function handleMouseUp(e: MouseEvent) {
    if (!params.enabled()) return;
    const target = e.target as HTMLElement;
    // Only a press that began in the prose is a selection gesture; one that
    // began on the popover, the handles or the pager is chrome finishing its own
    // click, and must not be answered with a toolbar.
    const fromContent = pressStartedInContent;
    // Small delay to let selection finalize
    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) return;

      if (!fromContent) return;
      if (target.closest(INTERACTIVE_MEDIA_SELECTOR)) return;

      const range = selection.getRangeAt(0);
      // What a double-click (or the triple-click it grows into) selects inside
      // the paragraph it just highlighted is that highlight, not a new one. A
      // triple-press dragged on past the paragraph is a selection of its own.
      // (By text, not containment: a triple-click's range ends at the start of
      // the next block.)
      if (
        dblclickBlock?.contains(range.startContainer) &&
        articleText(dblclickBlock).includes(range.toString().trim())
      )
        return;
      const container = params.contentEl();
      if (!container || !container.contains(range.commonAncestorContainer)) return;

      const selectedText = range.toString().trim();
      if (!selectedText || selectedText.length < 3) return;

      // A drag that ends mid-word means the word: round both ends out to whole
      // words, and show the reader the passage they'll actually get.
      const snapped = expandRange(range, 'word', container) ?? range.cloneRange();
      if (!rangesEqual(snapped, range)) showSelection(snapped);

      // Refuse rather than offer a toolbar that would save a quietly shortened
      // quote.
      if (exceedsSelectorLimit(snapped.toString())) {
        reportTooLong();
        return;
      }

      const rect = selectionAnchorRect(snapped);
      if (!rect) return;

      stepOrigin = snapped.cloneRange();
      stepUnit = 'word';
      popoverState = {
        mode: 'create',
        anchorRect: rect,
        pendingSelector: createSelector(snapped, container),
        anchorRange: snapped.cloneRange(),
        steppable: true,
      };
    }, 10);
  }

  function handleClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest(INTERACTIVE_MEDIA_SELECTOR)) return;
    if (target.closest(MARGINALIA_SELECTOR)) return;
    // Another reader's note marker can sit inside one of ours; it opens theirs.
    if (target.closest('.community-note-marker')) return;

    // The inline note marker opens the read-first note popover — or, in the
    // gloss layout, unfolds the note under its paragraph.
    const marker = target.closest('.highlight-note-marker') as HTMLElement | null;
    if (marker) {
      const highlightId = marker.dataset.highlightId;
      if (!highlightId) return;
      e.preventDefault();
      e.stopPropagation();
      if (layout() === 'gloss') {
        toggleGloss(highlightId);
        return;
      }
      notePeek = null;
      selectedHighlightId = highlightId;
      popoverState = {
        mode: 'view',
        anchorRect: marker.getBoundingClientRect(),
        highlightId,
        anchorEl: marker,
      };
      return;
    }

    const mark = target.closest('mark.highlight') as HTMLElement | null;
    if (!mark) return;

    const highlightId = mark.dataset.highlightId;
    if (!highlightId) return;

    e.preventDefault();
    e.stopPropagation();

    // Selecting a highlight raises its grab handles as well as its toolbar: the
    // handles are how its bounds are changed, the toolbar is everything else.
    selectedHighlightId = highlightId;
    popoverState = {
      mode: 'remove',
      anchorRect: mark.getBoundingClientRect(),
      highlightId,
      anchorEl: mark,
    };
  }

  /**
   * Desktop hover peek. Resting the pointer on a note marker shows a read-only
   * preview; the peek carries no controls (so there's no hover-bridge to cross)
   * — clicking the marker opens the actionable popover instead.
   */
  function handleMouseOver(e: MouseEvent) {
    if (!canHover()) return;
    if (layout() !== 'legacy') {
      // Pointing at a passage lights up its note in the margin, and vice versa.
      const mark = (e.target as HTMLElement).closest?.('mark.highlight') as HTMLElement | null;
      if (mark?.dataset.highlightId) setActive(mark.dataset.highlightId);
      return;
    }
    const marker = (e.target as HTMLElement).closest?.(
      '.highlight-note-marker'
    ) as HTMLElement | null;
    if (!marker) return;
    const highlightId = marker.dataset.highlightId;
    const hl = itemLabelsStore.getHighlights(params.itemKey()).find((h) => h.id === highlightId);
    if (!hl?.note) return;
    notePeek = { anchorRect: marker.getBoundingClientRect(), note: hl.note };
  }

  function handleMouseOut(e: MouseEvent) {
    if (layout() !== 'legacy') {
      const mark = (e.target as HTMLElement).closest?.('mark.highlight') as HTMLElement | null;
      const related = (e.relatedTarget as HTMLElement | null)?.closest?.(
        'mark.highlight'
      ) as HTMLElement | null;
      if (mark && related?.dataset.highlightId !== mark.dataset.highlightId) setActive(null);
      return;
    }
    if (!notePeek) return;
    const marker = (e.target as HTMLElement).closest?.('.highlight-note-marker');
    if (!marker) return;
    const related = e.relatedTarget as Node | null;
    if (related && marker.contains(related)) return;
    notePeek = null;
  }

  /**
   * Create a highlight from the current selection, optionally pushing it to
   * Margin. `applyNow` draws its marks in this task rather than the next frame.
   */
  function createHighlightFromPopover(note?: string, toMargin = false, applyNow = false) {
    if (!popoverState?.pendingSelector) return;

    const highlight = makeHighlight(
      popoverState.pendingSelector,
      highlightSource(popoverState.pendingSelector),
      note
    );
    itemLabelsStore.addHighlight(params.itemKey(), params.itemType(), highlight);
    pendingTouchSelector = null;
    stepOrigin = null;
    stepApplied = null;
    window.getSelection()?.removeAllRanges();
    popoverState = null;
    freshId = highlight.id;
    if (applyNow) applyHighlights();
    else requestAnimationFrame(applyHighlights);
    if (toMargin) void saveHighlightToMargin(highlight);
    return highlight;
  }

  // --- Marginalia actions (the `margin` and `gloss` layouts) ---

  function findHighlight(highlightId: string): Highlight | undefined {
    return itemLabelsStore.getHighlights(params.itemKey()).find((h) => h.id === highlightId);
  }

  /**
   * "Note" on the selection toolbar: make the highlight now and open its note
   * where the host draws notes. Writing is never a precondition of marking —
   * leave the note empty and the highlight simply stays bare.
   */
  function createHighlightForNote() {
    // Marked now, not next frame: the editor can't open (or take focus) until
    // its passage is on the page, and whatever the reader types in between
    // lands on the page instead of in the note.
    const highlight = createHighlightFromPopover(undefined, false, true);
    if (highlight) openNote(highlight.id);
  }

  /** Open the note editor for a highlight (in the margin, or in its gloss). */
  function openNote(highlightId: string) {
    popoverState = null;
    notePeek = null;
    editingId = highlightId;
    if (layout() === 'gloss') setGloss(highlightId);
  }

  /** Close the note editor. The gloss, if any, stays unfolded to read. */
  function closeNote() {
    editingId = null;
  }

  function setGloss(highlightId: string | null) {
    glossId = highlightId;
    for (const marker of appliedNoteMarkers) {
      marker.setAttribute('aria-expanded', String(marker.dataset.highlightId === highlightId));
    }
  }

  function toggleGloss(highlightId: string) {
    if (glossId === highlightId) {
      setGloss(null);
      if (editingId === highlightId) editingId = null;
    } else {
      setGloss(highlightId);
      editingId = null;
    }
  }

  /**
   * Save a note. An unchanged note is not a write (closing an editor you only
   * glanced at shouldn't queue a sync or touch Margin).
   */
  function saveNote(highlightId: string, note: string) {
    const existing = findHighlight(highlightId);
    if (!existing) return;
    const next = note.trim();
    if ((existing.note ?? '') === next) return;
    const itemKey = params.itemKey();
    pendingNoteSave = (async () => {
      await itemLabelsStore.setHighlightNote(itemKey, highlightId, next);
      requestAnimationFrame(applyHighlights);
      const updated = itemLabelsStore.getHighlights(itemKey).find((h) => h.id === highlightId);
      if (updated?.marginRkey) await updateNoteOnMargin(updated);
    })();
  }

  // The latest note write, so publishing right after typing sends the new text.
  let pendingNoteSave: Promise<void> = Promise.resolve();

  /**
   * Remove a highlight (and its note), offering an undo. Undo restores it
   * locally with the same id; a highlight that was on Margin (or queued to be)
   * is published again, since its Margin record went with the removal.
   */
  function removeHighlightWithUndo(highlightId: string) {
    removeHighlightsWithUndo([highlightId]);
  }

  /** Remove several highlights in one write, with one undo for all of them. */
  function removeHighlightsWithUndo(highlightIds: readonly string[]) {
    const removed = highlightIds
      .map((id) => findHighlight(id))
      .filter((hl): hl is Highlight => Boolean(hl));
    if (removed.length === 0) return;
    const itemKey = params.itemKey();
    const itemType = params.itemType();
    // Read before the removal, which cancels a publish still in the queue.
    const wasOnMargin = new Set(
      removed.filter((hl) => !!hl.marginUri || marginPublishQueue.has(hl.id)).map((hl) => hl.id)
    );
    for (const hl of removed) void removeFromMargin(hl);
    const ids = new Set(removed.map((hl) => hl.id));
    if (removed.length === 1) itemLabelsStore.removeHighlight(itemKey, removed[0].id);
    else void itemLabelsStore.removeHighlights(itemKey, [...ids]);
    if (editingId && ids.has(editingId)) editingId = null;
    if (glossId && ids.has(glossId)) glossId = null;
    if (selectedHighlightId && ids.has(selectedHighlightId)) selectedHighlightId = null;
    if (activeId && ids.has(activeId)) activeId = null;
    popoverState = null;
    requestAnimationFrame(applyHighlights);

    const toastId = toastStore.add(
      removed.length === 1 ? 'Highlight removed' : `${removed.length} highlights removed`
    );
    toastStore.update(toastId, 'success', undefined, {
      label: 'Undo',
      run: () => {
        const restored = removed.map((hl) => {
          const copy: Highlight = { ...hl };
          delete copy.marginUri;
          delete copy.marginRkey;
          delete copy.marginNote;
          return copy;
        });
        if (restored.length === 1) itemLabelsStore.addHighlight(itemKey, itemType, restored[0]);
        else void itemLabelsStore.addHighlights(itemKey, itemType, restored);
        if (params.itemKey() === itemKey) {
          if (restored.length === 1) freshId = restored[0].id;
          requestAnimationFrame(applyHighlights);
          for (const hl of restored) {
            if (wasOnMargin.has(hl.id)) void saveHighlightToMargin(hl);
          }
        }
      },
    });
  }

  const isOnMargin = isHighlightOnMargin;

  /** Publish a highlight (and its note) to Margin. */
  async function publishToMargin(highlightId: string) {
    await pendingNoteSave.catch(() => {});
    const hl = findHighlight(highlightId);
    if (hl && !hl.marginUri) await saveHighlightToMargin(hl);
  }

  /**
   * Take a published highlight (and its note) private again: forget its Margin
   * record locally, then delete that record (queued if offline). Local first,
   * so the note reads private at once. A publish still in the queue has no
   * record yet; removing it from Margin cancels the queued publish instead.
   */
  async function unpublishFromMargin(highlightId: string) {
    await pendingNoteSave.catch(() => {});
    if (!(await takePrivate(highlightId))) return;
    const id = toastStore.add('Private again');
    toastStore.update(id, 'success');
  }

  /** Unpublish one highlight, without a word. False when it wasn't public. */
  async function takePrivate(highlightId: string): Promise<boolean> {
    const hl = findHighlight(highlightId);
    if (!hl || !isOnMargin(hl)) return false;
    if (hl.marginUri) await itemLabelsStore.setHighlightMargin(params.itemKey(), highlightId, null);
    await removeFromMargin(hl);
    return true;
  }

  /**
   * Make several highlights public on Margin, or private again, reported as
   * one toast with an undo. Bound to the article it started on, so switching
   * articles mid-run, or before Undo, still finishes the job there.
   */
  async function setMarginVisibility(
    highlightIds: readonly string[],
    makePublic: boolean,
    target = { itemKey: params.itemKey(), url: params.itemUrl?.(), title: params.itemTitle?.() }
  ) {
    await pendingNoteSave.catch(() => {});
    const toast = toastStore.add(makePublic ? 'Publishing to Margin…' : 'Making private…');
    let changed: string[] = [];
    try {
      changed = await setHighlightsMarginVisibility(
        target.itemKey,
        highlightIds,
        makePublic,
        target.url,
        target.title
      );
    } catch (err) {
      console.error('Changing Margin visibility failed:', err);
      toastStore.update(toast, 'error', 'Couldn’t change who can see them');
      return;
    } finally {
      if (params.itemKey() === target.itemKey) requestAnimationFrame(applyHighlights);
    }
    if (changed.length === 0) {
      toastStore.remove(toast);
      return;
    }
    const n = changed.length;
    const what = n === 1 ? '1 highlight' : `${n} highlights`;
    // Undoing "private" publishes again, which needs the article's link.
    const canUndo = makePublic || isWebUrl(target.url);
    toastStore.update(
      toast,
      'success',
      makePublic ? `${what} public on Margin` : `${what} private again`,
      canUndo
        ? { label: 'Undo', run: () => void setMarginVisibility(changed, !makePublic, target) }
        : undefined
    );
  }

  async function commitSelectorAdjustment(highlightId: string, selector: TextQuoteSelector) {
    const itemKey = params.itemKey();
    await itemLabelsStore.setHighlightSelector(itemKey, highlightId, selector, passageOf(selector));
    requestAnimationFrame(applyHighlights);
    const updated = itemLabelsStore.getHighlights(itemKey).find((h) => h.id === highlightId);
    if (updated?.marginRkey) await updateNoteOnMargin(updated);
  }

  /**
   * Re-bound the selected highlight from the range a grab handle was dragged to.
   * Everything but the bounds rides along untouched — the id, note, review state
   * and Margin linkage — because the write only replaces the selector.
   */
  function adjustHighlightRange(highlightId: string, range: Range) {
    const container = params.contentEl();
    if (!container || !container.contains(range.commonAncestorContainer)) return;
    // Refuse rather than store a quietly shortened quote; the handles are still
    // up, so the reader can drag a smaller range.
    if (exceedsSelectorLimit(range.toString())) {
      reportTooLong();
      return;
    }
    const selector = createSelector(range, container);
    void (async () => {
      await commitSelectorAdjustment(highlightId, selector);
      // `commitSelectorAdjustment` re-applies the marks on the next frame; the
      // toolbar has to point at the ones that come back, not the ones the drag
      // replaced.
      requestAnimationFrame(() => openHighlightPopover(highlightId));
    })();
  }

  /**
   * Put the existing-highlight toolbar back over a highlight. Grabbing a handle
   * is a press outside the popover, so it closes on the way into a drag; the
   * highlight is still selected afterwards, and so is still wearing its toolbar.
   */
  function openHighlightPopover(highlightId: string) {
    const container = params.contentEl();
    if (!container || selectedHighlightId !== highlightId) return;
    const marks = container.querySelectorAll<HTMLElement>(
      `mark.highlight[data-highlight-id="${CSS.escape(highlightId)}"]`
    );
    const first = marks[0];
    if (!first) return;
    const viewport = container.closest('.paged-viewport') as HTMLElement | null;
    const rect = viewport
      ? visibleClientRect(
          Array.from(marks, (mark) => mark.getBoundingClientRect()),
          viewport.getBoundingClientRect()
        )
      : first.getBoundingClientRect();
    if (!rect) return;
    popoverState = { mode: 'remove', anchorRect: rect, highlightId, anchorEl: first };
  }

  /**
   * Select a highlight as a click on it would: its grab handles and its
   * toolbar (the reader's Highlights panel, once it has brought it into view).
   */
  function selectHighlight(highlightId: string) {
    notePeek = null;
    selectedHighlightId = highlightId;
    openHighlightPopover(highlightId);
  }

  /** Deselect the highlight, taking its handles down with it. */
  function deselectHighlight() {
    selectedHighlightId = null;
  }

  function handleKeydown(e: KeyboardEvent) {
    // Escape deselects the highlight. The popover and the handles each handle
    // their own Escape first (and stop it), so this only fires for the bare
    // "a highlight is selected" state.
    if (e.key !== 'Escape' || !selectedHighlightId || popoverState) return;
    e.preventDefault();
    e.stopPropagation();
    selectedHighlightId = null;
  }

  /** Create a highlight from the current selection and push it to Margin. */
  function createHighlightFromPopoverToMargin(note?: string) {
    createHighlightFromPopover(note, true);
  }

  /** Save (or clear) the note on the highlight currently targeted by the popover. */
  function saveNoteFromPopover(note: string) {
    if (!popoverState?.highlightId) return;
    const itemKey = params.itemKey();
    const highlightId = popoverState.highlightId;
    popoverState = null;
    void (async () => {
      await itemLabelsStore.setHighlightNote(itemKey, highlightId, note);
      // Re-apply so the inline note marker appears (note added) or disappears
      // (note cleared) to match the new state.
      requestAnimationFrame(applyHighlights);
      const updated = itemLabelsStore.getHighlights(itemKey).find((h) => h.id === highlightId);
      if (updated?.marginRkey) {
        await updateNoteOnMargin(updated);
      }
    })();
  }

  function removeHighlightFromPopover() {
    if (!popoverState?.highlightId) return;
    const highlightId = popoverState.highlightId;
    const existing = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === highlightId);
    if (existing) void removeFromMargin(existing);
    itemLabelsStore.removeHighlight(params.itemKey(), highlightId);
    popoverState = null;
    if (selectedHighlightId === highlightId) selectedHighlightId = null;
    requestAnimationFrame(applyHighlights);
  }

  /**
   * Dismiss the popover without deciding anything about the highlight — the
   * outside-click and scrolled-away paths. Whether the highlight stays selected
   * (and so keeps its handles) is decided by the press itself, in
   * `handlePointerDown`: grabbing a handle closes this toolbar but must not end
   * the adjustment it is starting.
   */
  function closePopover() {
    popoverState = null;
  }

  function selectionAnchorRect(range: Range): DOMRect | null {
    const container = params.contentEl();
    const viewport = container?.closest('.paged-viewport') as HTMLElement | null;
    if (!viewport) return range.getBoundingClientRect();
    return visibleClientRect(range.getClientRects(), viewport.getBoundingClientRect());
  }

  // --- Margin (at.margin.note) sync ---
  // The actual write/queue logic lives in the shared marginHighlights service so
  // this reader path and the standalone Highlights view stay in lockstep; the
  // wrappers here just re-apply the on-page marks after a save.

  /** Push a single highlight to the user's Margin (at.margin.note). */
  async function saveHighlightToMargin(highlight: Highlight) {
    const ok = await saveToMargin(
      params.itemKey(),
      highlight,
      params.itemUrl?.(),
      params.itemTitle?.()
    );
    if (ok) requestAnimationFrame(applyHighlights);
  }

  /** Delete the Margin note backing a highlight (called when the highlight is removed). */
  async function removeFromMargin(highlight: Highlight) {
    await removeHighlightFromMargin(params.itemKey(), highlight);
  }

  /** Push an edited note onto the highlight's existing Margin note (same rkey). */
  async function updateNoteOnMargin(highlight: Highlight) {
    await updateHighlightNoteOnMargin(
      params.itemKey(),
      highlight,
      params.itemUrl?.(),
      params.itemTitle?.()
    );
  }

  /** True when the highlight currently targeted by the popover is saved to Margin. */
  function isPopoverHighlightSavedToMargin(): boolean {
    if (!popoverState?.highlightId) return false;
    const hl = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === popoverState!.highlightId);
    return !!hl && (!!hl.marginUri || marginPublishQueue.has(hl.id));
  }

  /**
   * Where the open popover's anchor sits *now*. Re-applying the marks replaces
   * the element the popover opened against, so fall back to whichever mark
   * currently carries the highlight; `null` means the passage is gone from the
   * body and the popover has nothing left to point at.
   */
  function popoverAnchorRect(): DOMRect | null {
    const state = popoverState;
    if (!state) return null;
    if (state.getRect) return state.getRect();
    if (state.anchorRange) {
      const rect = selectionAnchorRect(state.anchorRange);
      // A range whose nodes have been replaced measures as an empty rect.
      return rect && (rect.width || rect.height) ? rect : null;
    }
    const live =
      state.anchorEl?.isConnected === true
        ? state.anchorEl
        : state.highlightId
          ? (params
              .contentEl()
              ?.querySelector<HTMLElement>(
                `mark.highlight[data-highlight-id="${CSS.escape(state.highlightId)}"]`
              ) ?? null)
          : null;
    if (!live) return null;
    const container = params.contentEl();
    const viewport = container?.closest('.paged-viewport') as HTMLElement | null;
    if (!viewport || !state.highlightId) return live.getBoundingClientRect();
    const marks = container?.querySelectorAll<HTMLElement>(
      `mark.highlight[data-highlight-id="${CSS.escape(state.highlightId)}"]`
    );
    return visibleClientRect(
      Array.from(marks ?? [], (mark) => mark.getBoundingClientRect()),
      viewport.getBoundingClientRect()
    );
  }

  /** The current note on the highlight targeted by the popover (for prefill). */
  function popoverHighlightNote(): string {
    if (!popoverState?.highlightId) return '';
    const hl = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === popoverState!.highlightId);
    return hl?.note ?? '';
  }

  /** Save-on-Margin action for the popover's currently-targeted highlight. */
  function savePopoverHighlightToMargin() {
    if (!popoverState?.highlightId) return;
    const hl = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === popoverState!.highlightId);
    popoverState = null;
    if (hl) void saveHighlightToMargin(hl);
  }

  /**
   * Post the popover's passage to Bluesky: opens the post dialog on it. On a
   * fresh selection that's the selected text — posting doesn't also save it
   * as a highlight; on an existing highlight it's the highlight and its note.
   */
  function postPopoverHighlightToBluesky() {
    const state = popoverState;
    if (!state) return;
    if (state.mode === 'create') {
      const url = params.itemUrl?.();
      const selector = state.pendingSelector;
      const quote = selector && (passageOf(selector) ?? highlightQuote({ selector }));
      pendingTouchSelector = null;
      window.getSelection()?.removeAllRanges();
      popoverState = null;
      if (!url || !quote) return;
      blueskyComposerStore.open({
        source: { url, title: params.itemTitle?.() },
        quote,
        itemKey: params.itemKey(),
      });
      return;
    }
    if (!state.highlightId) return;
    const hl = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === state.highlightId);
    const url = params.itemUrl?.() ?? hl?.sourceUrl;
    popoverState = null;
    if (!hl || !url) return;
    blueskyComposerStore.open({
      source: { url, title: params.itemTitle?.() ?? hl.sourceTitle },
      // As recorded, not as the page reads now: the dialog lists the article's
      // highlights by the same text, so the two have to agree.
      quote: highlightQuote(hl),
      note: hl.note,
      itemKey: params.itemKey(),
    });
  }

  /** Save the popover's highlight as an image, the one a Bluesky post would carry. */
  function downloadPopoverHighlightImage() {
    const state = popoverState;
    if (!state?.highlightId) return;
    const hl = itemLabelsStore
      .getHighlights(params.itemKey())
      .find((h) => h.id === state.highlightId);
    popoverState = null;
    if (!hl) return;
    void saveHighlightImage(quoteOf(hl), {
      url: params.itemUrl?.() ?? hl.sourceUrl,
      title: params.itemTitle?.() ?? hl.sourceTitle,
    });
  }

  /**
   * Inside an atworkplace workspace, hand the popover's passage (the selection,
   * or this highlight and its note) to the shell, which offers it to the other
   * apps there. `item` is the article, as the reader describes it to the shell.
   */
  function sendPopoverPassageToWorkspace(item: WorkspaceItem) {
    const state = popoverState;
    if (!state) return;
    let quote: string | undefined;
    let note: string | undefined;
    if (state.mode === 'create') {
      quote = state.pendingSelector?.exact;
      pendingTouchSelector = null;
      window.getSelection()?.removeAllRanges();
    } else if (state.highlightId) {
      const hl = itemLabelsStore
        .getHighlights(params.itemKey())
        .find((h) => h.id === state.highlightId);
      quote = hl?.selector.exact;
      note = hl?.note;
    }
    popoverState = null;
    if (!quote) return;
    offerToWorkspace({
      ...item,
      title: `Highlight from “${item.title}”`,
      text: note ? `${quote}\n\n${note}` : quote,
    });
  }

  /**
   * Draw a Semble connection from the popover's passage: the Connect dialog
   * opens on this article with the quote starting the note, since the
   * connection record has no field for the passage itself. Like posting, a
   * fresh selection isn't also saved as a highlight; an existing highlight
   * brings its own note along after the quote.
   */
  function connectPopoverOnSemble() {
    const state = popoverState;
    if (!state) return;
    let quote: string | undefined;
    let highlightNote: string | undefined;
    if (state.mode === 'create') {
      quote = state.pendingSelector?.exact;
      pendingTouchSelector = null;
      window.getSelection()?.removeAllRanges();
    } else if (state.highlightId) {
      const hl = itemLabelsStore
        .getHighlights(params.itemKey())
        .find((h) => h.id === state.highlightId);
      quote = hl?.selector.exact;
      highlightNote = hl?.note;
    }
    const url = params.itemUrl?.();
    popoverState = null;
    const note = quote ? noteFromPassage(quote, highlightNote) : '';
    if (!url || !note) return;
    sembleConnectionStore.openFor(
      {
        url,
        title: params.itemTitle?.(),
        // Semble keys cards by exact URL string; if the discussion has already
        // resolved this article's card page, that's the variant to name.
        cardUrl: mentionLaneItemsStore.get(url, 'semble')?.sembleContext?.cardUrl ?? null,
      },
      { note }
    );
  }

  /** Toggle highlight on the paragraph at the given index (for keyboard shortcut) */
  function toggleParagraphHighlight(paragraphIndex: number) {
    const container = params.contentEl();
    if (!container) return;

    const paragraphs = Array.from(container.querySelectorAll(BLOCK_SELECTORS)) as HTMLElement[];
    const para = paragraphs.filter((el) => articleText(el).trim().length >= 20)[paragraphIndex];
    if (!para) return;

    const highlights = itemLabelsStore.getHighlights(params.itemKey());
    const paragraphText = articleText(para);
    const existingHighlight = highlights.find((h) => h.selector.exact === paragraphText);

    if (existingHighlight) {
      void removeFromMargin(existingHighlight);
      itemLabelsStore.removeHighlight(params.itemKey(), existingHighlight.id);
    } else {
      const selector = createSelectorForElement(para, container);
      itemLabelsStore.addHighlight(
        params.itemKey(),
        params.itemType(),
        makeHighlight(selector, highlightSource(selector))
      );
    }
    requestAnimationFrame(applyHighlights);
  }

  // --- Another view of the same text ---
  // The original PDF's pages anchor the same selectors in their own text layer
  // and draw their own marks, but a selection or a tap there is answered by
  // this popover and these writes, so a highlight is one highlight in both.

  /** Offer the selection toolbar for a passage selected on the original pages. */
  function offerSelection(selector: TextQuoteSelector, range: Range) {
    if (exceedsSelectorLimit(selector.exact)) {
      reportTooLong();
      return;
    }
    popoverState = {
      mode: 'create',
      anchorRect: range.getBoundingClientRect(),
      pendingSelector: selector,
      anchorRange: range.cloneRange(),
    };
  }

  /**
   * Highlight a passage outright: a touch selection on the original pages, let
   * go of — the same commit-on-collapse the text view's touch path makes.
   */
  function addHighlight(selector: TextQuoteSelector) {
    if (exceedsSelectorLimit(selector.exact)) {
      reportTooLong();
      return;
    }
    itemLabelsStore.addHighlight(
      params.itemKey(),
      params.itemType(),
      makeHighlight(selector, highlightSource(selector))
    );
  }

  /**
   * Open a highlight drawn on the original pages: its note when it has one,
   * else its toolbar. `getRect` says where the passage is now.
   */
  function openHighlight(highlightId: string, getRect: () => DOMRect | null) {
    const rect = getRect();
    const highlight = findHighlight(highlightId);
    if (!rect || !highlight) return;
    notePeek = null;
    popoverState = {
      mode: highlight.note ? 'view' : 'remove',
      anchorRect: rect,
      highlightId,
      getRect,
    };
  }

  function attach() {
    const el = params.contentEl();
    if (!el || el === currentEl) return;
    detach();
    currentEl = el;

    dblclickHandler = handleDblClick;
    mousedownHandler = handleMouseDown;
    pointerdownHandler = handlePointerDown;
    mouseupHandler = handleMouseUp;
    clickHandler = handleClick;
    touchstartHandler = handleTouchStart;
    touchmoveHandler = handleTouchMove;
    touchendHandler = handleTouchEnd;
    selectionchangeHandler = handleSelectionChange;
    keydownHandler = handleKeydown;
    selectionKeyHandler = handleSelectionKey;
    mouseoverHandler = handleMouseOver;
    mouseoutHandler = handleMouseOut;

    el.addEventListener('dblclick', dblclickHandler);
    // Listen on document so we catch mouseup even when the user
    // drag-selects past the edge of the content element, and the matching
    // mousedown so that mouseup knows whether the press began in the article.
    // Capture, because the popover stops mousedown propagating.
    document.addEventListener('mousedown', mousedownHandler, true);
    document.addEventListener('pointerdown', pointerdownHandler, true);
    document.addEventListener('mouseup', mouseupHandler);
    el.addEventListener('click', clickHandler);
    el.addEventListener('mouseover', mouseoverHandler);
    el.addEventListener('mouseout', mouseoutHandler);
    // Touch: synthesize double-tap (paragraph) since mobile browsers don't fire
    // dblclick. Non-passive so we can suppress the default double-tap gesture.
    el.addEventListener('touchstart', touchstartHandler, { passive: true });
    el.addEventListener('touchmove', touchmoveHandler, { passive: true });
    el.addEventListener('touchend', touchendHandler, { passive: false });
    // Touch selections are realized into highlights when the user clears them.
    document.addEventListener('selectionchange', selectionchangeHandler);
    // Escape deselects a highlight (capture, so the reader's own Escape doesn't
    // close out from under it).
    document.addEventListener('keydown', keydownHandler, true);
    // The selection toolbar's keys: window capture runs ahead of the reader's
    // own shortcuts (all on document), whose E and H mean something else.
    window.addEventListener('keydown', selectionKeyHandler, true);

    // Apply existing highlights
    applyHighlights();
  }

  function detach() {
    if (currentEl) {
      if (dblclickHandler) currentEl.removeEventListener('dblclick', dblclickHandler);
      if (mousedownHandler) document.removeEventListener('mousedown', mousedownHandler, true);
      if (pointerdownHandler) document.removeEventListener('pointerdown', pointerdownHandler, true);
      if (mouseupHandler) document.removeEventListener('mouseup', mouseupHandler);
      if (clickHandler) currentEl.removeEventListener('click', clickHandler);
      if (touchstartHandler) currentEl.removeEventListener('touchstart', touchstartHandler);
      if (touchmoveHandler) currentEl.removeEventListener('touchmove', touchmoveHandler);
      if (touchendHandler) currentEl.removeEventListener('touchend', touchendHandler);
      if (mouseoverHandler) currentEl.removeEventListener('mouseover', mouseoverHandler);
      if (mouseoutHandler) currentEl.removeEventListener('mouseout', mouseoutHandler);
    }
    if (selectionchangeHandler)
      document.removeEventListener('selectionchange', selectionchangeHandler);
    if (keydownHandler) document.removeEventListener('keydown', keydownHandler, true);
    if (selectionKeyHandler) window.removeEventListener('keydown', selectionKeyHandler, true);
    clearMarks();
    currentEl = null;
    dblclickHandler = null;
    mousedownHandler = null;
    pointerdownHandler = null;
    mouseupHandler = null;
    clickHandler = null;
    touchstartHandler = null;
    touchmoveHandler = null;
    touchendHandler = null;
    selectionchangeHandler = null;
    keydownHandler = null;
    selectionKeyHandler = null;
    mouseoverHandler = null;
    mouseoutHandler = null;
    pendingTouchSelector = null;
    touchSelectionTooLong = false;
    touchSelectionLive = false;
    stepOrigin = null;
    stepApplied = null;
    barPressed = false;
    collapsedDuringPress = false;
    touchDragged = false;
    lastTouchEndAt = 0;
    selectedHighlightId = null;
    popoverState = null;
    notePeek = null;
    editingId = null;
    glossId = null;
    activeId = null;
    freshId = null;
    pressStartedInContent = false;
    lastPointerWasMouse = false;
  }

  onDestroy(detach);

  return {
    /** The unit the live selection is grown to (the toolbar's Words · Sentence · Paragraph). */
    get selectionUnit() {
      return stepUnit;
    },
    /** Present only while the selection toolbar is over the article body. */
    get setSelectionUnit() {
      return popoverState?.mode === 'create' && popoverState.steppable
        ? setSelectionUnit
        : undefined;
    },
    /** A touch selection is live in the article: show the touch selection bar. */
    get touchSelectionLive() {
      return touchSelectionLive;
    },
    setTouchSelectionUnit: setSelectionUnit,
    holdTouchSelection,
    releaseTouchSelection,
    highlightTouchSelection,
    get popoverState() {
      return popoverState;
    },
    get notePeek() {
      return notePeek;
    },
    closeNotePeek() {
      notePeek = null;
    },
    attach,
    detach,
    applyHighlights,
    popoverAnchorRect,
    createHighlightFromPopover,
    // Highlighting itself stays local for a guest (the queue IS the migration),
    // but pushing one to Margin writes to an atproto repo they don't have.
    // Handing the popover `undefined` is what takes both buttons off it.
    get createHighlightFromPopoverToMargin() {
      return auth.isGuest ? undefined : createHighlightFromPopoverToMargin;
    },
    saveNoteFromPopover,
    removeHighlightFromPopover,
    adjustHighlightRange,
    selectHighlight,
    deselectHighlight,
    /** The highlight wearing grab handles, if any. */
    get selectedHighlightId() {
      return selectedHighlightId;
    },
    closePopover,
    toggleParagraphHighlight,
    // A Margin note is a record in the reader's own repo, anchored on the
    // article's link, so it needs both an account and a URL.
    get savePopoverHighlightToMargin() {
      return auth.isGuest || !params.itemUrl?.() ? undefined : savePopoverHighlightToMargin;
    },
    sendPopoverPassageToWorkspace,
    downloadPopoverHighlightImage,
    /** A highlight's passage to show or send: as recorded, else as the page reads now. */
    quoteFor(highlightId: string): string | undefined {
      const hl = findHighlight(highlightId);
      return hl && quoteOf(hl);
    },
    /** Save a highlight as an image, as its toolbar's Image does. */
    downloadHighlightImage(highlightId: string) {
      const hl = findHighlight(highlightId);
      if (!hl) return;
      void saveHighlightImage(quoteOf(hl), {
        url: params.itemUrl?.() ?? hl.sourceUrl,
        title: params.itemTitle?.() ?? hl.sourceTitle,
      });
    },
    // A Bluesky post is a record in the reader's own repo, so a guest has none;
    // and a post needs the article's link to point at.
    get postPopoverHighlightToBluesky() {
      return auth.isGuest || !params.itemUrl?.() ? undefined : postPopoverHighlightToBluesky;
    },
    // A connection is a record in the reader's own repo between two URLs, so
    // it needs a signed-in account (as every other way into the dialog does)
    // and the article's link.
    get connectPopoverOnSemble() {
      return !auth.user || !params.itemUrl?.() ? undefined : connectPopoverOnSemble;
    },
    get popoverHighlightSavedToMargin() {
      return isPopoverHighlightSavedToMargin();
    },
    get popoverHighlightNote() {
      return popoverHighlightNote();
    },

    // --- Marginalia (the `margin` and `gloss` layouts) ---
    /** Bumped on every re-draw of the marks; re-measure against them after. */
    get marksVersion() {
      return marksVersion;
    },
    get editingId() {
      return editingId;
    },
    get glossId() {
      return glossId;
    },
    get activeId() {
      return activeId;
    },
    setActive,
    openNote,
    closeNote,
    toggleGloss,
    saveNote,
    createHighlightForNote,
    /** The "Note" toolbar action for whatever the popover is on. */
    noteFromPopover() {
      const state = popoverState;
      if (!state) return;
      if (state.mode === 'create') createHighlightForNote();
      else if (state.highlightId) openNote(state.highlightId);
    },
    /** Remove the popover's highlight, with an undo. */
    removePopoverHighlightWithUndo() {
      if (popoverState?.highlightId) removeHighlightWithUndo(popoverState.highlightId);
    },
    removeHighlightWithUndo,
    removeHighlightsWithUndo,
    offerSelection,
    addHighlight,
    openHighlight,
    get publishToMargin() {
      return auth.isGuest ? undefined : publishToMargin;
    },
    get unpublishFromMargin() {
      return auth.isGuest ? undefined : unpublishFromMargin;
    },
    /** Public on Margin, or about to be (a publish queued offline counts). */
    isOnMargin,
    // Publishing needs an account and the article's link; taking one private
    // again only an account.
    get makeHighlightsPublic() {
      // A Margin note points at the article's web address.
      return auth.isGuest || !isWebUrl(params.itemUrl?.())
        ? undefined
        : (ids: readonly string[]) => setMarginVisibility(ids, true);
    },
    get makeHighlightsPrivate() {
      return auth.isGuest ? undefined : (ids: readonly string[]) => setMarginVisibility(ids, false);
    },
  };
}
