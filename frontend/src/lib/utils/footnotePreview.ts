/**
 * A footnote shown where it's referenced: a small card beside the marker holding
 * the note's text, so reading one doesn't send the reader to the end of the
 * article and leave them to find their way back.
 *
 * Built as plain DOM on `document.body` rather than as a component, because every
 * surface that renders article text reaches footnotes through one click helper
 * (`handleFootnoteClick` in `footnoteNav.ts`), and none of them has to mount
 * anything for this. On `body` and `position: fixed` so it sits outside the
 * paged reader's overflow-hidden, transformed columns (which it would otherwise
 * be clipped by, or counted into) and over the reader overlay. Nothing scrolls
 * or turns a page, so a reading position is never touched.
 *
 * One card at a time. It closes on a tap outside it, Escape (focus goes back to
 * the marker), a scroll or wheel that moves the marker away, a resize, any key
 * that does something else (a page turn, a shortcut), history navigation, or
 * when the content it came from is torn down.
 */

import { idsAround, markerLabel, noteContent } from '../../../../shared/reader/footnotes';

/** Gap between the marker and the card, and the card and the screen edge. */
const GAP = 8;
const EDGE = 16;

/** Keys that scroll a long note while focus is in the card. */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Keys that change nothing on their own, so they leave the card up. */
const INERT_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** How far the marker may drift (a late image, scroll anchoring) before the card is left behind. */
const DRIFT = 4;

export interface FootnotePreviewOptions {
  /**
   * A click inside the card on a link to somewhere else in the same content (a
   * note that cites another note). Return true when it was handled.
   */
  onInnerLink?: (link: HTMLElement, e: MouseEvent) => boolean;
}

interface OpenPreview {
  card: HTMLElement;
  ref: HTMLElement;
  container: HTMLElement;
  teardown: () => void;
}

let open: OpenPreview | null = null;

/** The card currently showing, if any (for tests and callers that need to know). */
export function currentFootnotePreview(): HTMLElement | null {
  return open?.card ?? null;
}

/** Close the card; `restoreFocus` sends focus back to the marker it came from. */
export function closeFootnotePreview(restoreFocus = false): void {
  if (!open) return;
  const { card, ref, teardown } = open;
  open = null;
  teardown();
  if (ref.hasAttribute('data-note-marker')) ref.setAttribute('aria-expanded', 'false');
  // Focus left in the card would fall to <body> with it; send it back to the marker.
  const focusInCard = card.contains(document.activeElement);
  card.remove();
  if ((restoreFocus || focusInCard) && ref.isConnected) ref.focus({ preventScroll: true });
}

/** Close the card if it belongs to content inside `node` (which is going away). */
export function closeFootnotePreviewWithin(node: Node): void {
  if (open && (node === open.container || node.contains(open.container))) closeFootnotePreview();
}

/** Whether the card showing came from this marker. */
export function isFootnotePreviewFor(ref: HTMLElement): boolean {
  return open?.ref === ref;
}

function place(card: HTMLElement, ref: HTMLElement): void {
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const rect = ref.getBoundingClientRect();
  const width = Math.min(card.offsetWidth || 0, vw - EDGE * 2);
  // Measure the content at its natural height: a cap left from an earlier note
  // would make a longer one look short and land it over the marker.
  card.style.maxHeight = '';
  card.scrollTop = 0;
  const height = card.offsetHeight || 0;
  const below = vh - rect.bottom - GAP - EDGE;
  const above = rect.top - GAP - EDGE;
  const putBelow = height <= below || below >= above;
  const room = Math.max(putBelow ? below : above, 120);
  card.style.maxHeight = `${Math.floor(Math.min(room, vh * 0.6))}px`;
  const shown = Math.min(height, room);
  const top = putBelow ? rect.bottom + GAP : rect.top - GAP - shown;
  const center = rect.left + rect.width / 2;
  const left = Math.min(Math.max(center - width / 2, EDGE), Math.max(EDGE, vw - EDGE - width));
  card.style.top = `${Math.round(Math.max(EDGE, top))}px`;
  card.style.left = `${Math.round(left)}px`;
  card.dataset.side = putBelow ? 'below' : 'above';
}

/**
 * Put `block`'s content in the card (first open, or a note followed from inside
 * it). `from` is the link that led here: it names the card, and links back to
 * it are left out.
 */
function fill(card: HTMLElement, from: HTMLElement, block: HTMLElement, container: HTMLElement) {
  const label = markerLabel(from);
  card.setAttribute('aria-label', label ? `Note ${label}` : 'Note');
  const body = document.createElement('div');
  body.className = 'footnote-preview-body';
  body.append(noteContent(block, idsAround(from, container)));
  card.replaceChildren(body);
}

/** Show `block` as the note for `ref`, replacing any card already open. */
export function openFootnotePreview(
  ref: HTMLElement,
  block: HTMLElement,
  container: HTMLElement,
  options: FootnotePreviewOptions = {}
): HTMLElement {
  closeFootnotePreview();

  const card = document.createElement('div');
  card.className = 'footnote-preview';
  card.setAttribute('role', 'dialog');
  card.tabIndex = -1;
  fill(card, ref, block, container);
  card.style.visibility = 'hidden';
  document.body.appendChild(card);
  place(card, ref);
  card.style.visibility = '';

  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as Node | null;
    if (!target || card.contains(target)) return;
    // A press on the marker itself is left to its click, which toggles the card.
    if (ref.contains(target)) return;
    closeFootnotePreview();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Window capture runs ahead of the reader's own Escape (document capture),
      // so this closes the note, not the reader.
      e.preventDefault();
      e.stopPropagation();
      closeFootnotePreview(true);
      return;
    }
    if (INERT_KEYS.has(e.key)) return;
    // A long note scrolls by key while it has focus.
    const inCard = card.contains(document.activeElement);
    if (inCard && SCROLL_KEYS.has(e.key) && card.scrollHeight > card.clientHeight) return;
    // Anything else (a page turn, a shortcut opening a panel) moves on without the
    // note; the key still does what it does.
    closeFootnotePreview();
  };
  // Where the marker was when the card opened: a scroll that doesn't move it
  // (a lane loading elsewhere, scroll anchoring) leaves the card up.
  const anchor = ref.getBoundingClientRect();
  const markerMoved = () => {
    if (!ref.isConnected) return true;
    const now = ref.getBoundingClientRect();
    return Math.abs(now.top - anchor.top) > DRIFT || Math.abs(now.left - anchor.left) > DRIFT;
  };
  const onScroll = (e: Event) => {
    const target = e.target as Node | null;
    if (target && target !== document && card.contains(target)) return;
    if (markerMoved()) closeFootnotePreview();
  };
  // Paged mode turns a page on the wheel by transform, with no scroll event; the
  // wheel itself is the signal. Over the card, the wheel scrolls the note.
  const onWheel = (e: WheelEvent) => {
    const target = e.target as Node | null;
    if (target && card.contains(target)) return;
    closeFootnotePreview();
  };
  const onResize = () => closeFootnotePreview();
  const onPopState = () => closeFootnotePreview();
  const onClick = (e: MouseEvent) => {
    const link = (e.target as HTMLElement | null)?.closest<HTMLElement>('a[href]');
    if (!link || !card.contains(link)) return;
    if (options.onInnerLink?.(link, e)) return;
  };

  document.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('scroll', onScroll, true);
  document.addEventListener('wheel', onWheel, { capture: true, passive: true });
  window.addEventListener('resize', onResize);
  window.addEventListener('popstate', onPopState);
  card.addEventListener('click', onClick);

  open = {
    card,
    ref,
    container,
    teardown: () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('resize', onResize);
      window.removeEventListener('popstate', onPopState);
      card.removeEventListener('click', onClick);
    },
  };

  // A marked marker (footnoteNav.ts's `markNoteMarkers`) is a button that says
  // whether its note is showing.
  if (ref.hasAttribute('data-note-marker')) ref.setAttribute('aria-expanded', 'true');
  card.focus({ preventScroll: true });
  return card;
}

/** Show another note in the card already open (a note citing another note). */
export function replaceFootnotePreview(block: HTMLElement, from: HTMLElement): void {
  if (!open) return;
  fill(open.card, from, block, open.container);
  place(open.card, open.ref);
}
