import {
  idIndex,
  idsAround,
  isBackLink,
  markerLabel,
  noteBlock,
  noteContent,
  opensBeside,
} from '../../shared/reader/footnotes';

// Between the card and its marker, and the card and the edges of the screen.
const GAP_PX = 8;
const EDGE_PX = 16;
/** Never less than this for a note, however little room there is. */
const LEAST_PX = 120;
/** How far its marker may move before the card is left behind. */
const DRIFT_PX = 4;

/**
 * Marks the links that open a note, and those back from one, by the web app's rules. Before
 * the article loses its classes: some of them say which is which.
 */
export function markFootnotes(article: DocumentFragment) {
  const links = article.querySelectorAll<HTMLElement>('a[data-in-page]');
  if (!links.length) return;
  const ids = idIndex(article);
  for (const link of links) {
    if (isBackLink(link)) {
      link.dataset.footnoteBackref = '';
      continue;
    }
    const target = ids.get(link.dataset.inPage!);
    if (!target || !opensBeside(link, target, article)) continue;
    link.dataset.noteMarker = '';
    link.setAttribute('role', 'button');
    link.setAttribute('aria-haspopup', 'dialog');
    link.setAttribute('aria-expanded', 'false');
    const label = markerLabel(link);
    if (label) link.setAttribute('aria-label', `Footnote ${label}`);
  }
}

interface FootnotesParams {
  content: HTMLElement;
  /** The place in the article a link leads to. */
  target: (link: HTMLElement) => HTMLElement | null;
  /** How much of the top of the screen is under something. */
  top: () => number;
  onChange: (isShown: boolean) => void;
}

/** A footnote in a card beside its marker, so the reader stays where they are. */
export function createFootnotes({ content, target, top, onChange }: FootnotesParams) {
  let shown: { card: HTMLElement; marker: HTMLElement; at: DOMRect } | null = null;

  /** `link`: the marker, or the link in one note to another. */
  function fill(card: HTMLElement, link: HTMLElement, note: HTMLElement) {
    const label = markerLabel(link);
    card.setAttribute('aria-label', label ? `Note ${label}` : 'Note');
    const text = noteContent(noteBlock(note, content), idsAround(link, content));
    for (const marker of text.querySelectorAll('.note-marker')) marker.remove();
    // For VoiceOver, which has no outside to tap.
    const close = document.createElement('button');
    close.className = 'close';
    close.textContent = 'Close';
    card.replaceChildren(text, close);
    card.scrollTop = 0;
  }

  function place(card: HTMLElement, marker: DOMRect) {
    card.style.maxHeight = '';
    const { width, height } = card.getBoundingClientRect();
    const below = innerHeight - marker.bottom - GAP_PX - EDGE_PX;
    const above = marker.top - top() - GAP_PX - EDGE_PX;
    const isBelow = height <= below || below >= above;
    const room = Math.max(LEAST_PX, Math.min(isBelow ? below : above, innerHeight * 0.6));
    const tall = Math.min(height, room);
    const y = isBelow ? marker.bottom + GAP_PX : marker.top - GAP_PX - tall;
    const x = marker.left + marker.width / 2 - width / 2;
    card.style.maxHeight = `${room}px`;
    card.style.top = `${Math.max(top(), Math.min(y, innerHeight - EDGE_PX - tall))}px`;
    card.style.left = `${Math.max(EDGE_PX, Math.min(x, innerWidth - EDGE_PX - width))}px`;
  }

  /** What a marker opens, or a link in the note that's showing. */
  function show(link: HTMLElement) {
    const note = target(link);
    if (!note) return;
    if (shown?.card.contains(link)) {
      fill(shown.card, link, note);
      place(shown.card, shown.at);
      return;
    }
    close();
    const card = document.createElement('div');
    card.className = 'footnote';
    card.setAttribute('role', 'dialog');
    card.tabIndex = -1;
    fill(card, link, note);
    document.body.append(card);
    // Over two lines, its first.
    const at = link.getClientRects()[0] ?? link.getBoundingClientRect();
    place(card, at);
    shown = { card, marker: link, at };
    link.setAttribute('aria-expanded', 'true');
    card.focus({ preventScroll: true });
    onChange(true);
  }

  /** Returns the marker of the one that was showing. */
  function close(): HTMLElement | null {
    if (!shown) return null;
    const { card, marker } = shown;
    shown = null;
    card.remove();
    marker.setAttribute('aria-expanded', 'false');
    if (marker.isConnected) marker.focus({ preventScroll: true });
    onChange(false);
    return marker;
  }

  /** The text may have moved: the card goes if its marker did. */
  function settle() {
    if (!shown) return;
    const now = shown.marker.getClientRects()[0];
    const moved = now && Math.hypot(now.left - shown.at.left, now.top - shown.at.top);
    if (moved === undefined || moved > DRIFT_PX) close();
  }

  return {
    show,
    close,
    settle,
    isShown: () => !!shown,
    holds: (element: Element) => !!shown?.card.contains(element),
  };
}
