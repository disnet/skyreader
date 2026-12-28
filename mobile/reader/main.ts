import { ARTICLE_FONTS, clampFontSize } from '../../shared/reader/fonts';
import { article } from './article';
import { send } from './bridge';
import { createFootnotes } from './footnotes';
import { createHighlights, DOUBLE_TAP_MS, TAP_SLOP_PX } from './highlights';
import type { ReaderBox, ReaderCommand, ReaderPlace, ReaderSettings } from './messages';
import { createOutline } from './outline';
import { createPages } from './pages';
import { createPlaces } from './place';
import { speech } from './speech';
import { createVideo } from './video';

const SCROLL_NOTE_MS = 200;
// What the app's buttons take of the bottom of the page. (Scrolling text ends above them.)
const BUTTONS_PX = 118;
/** A picture smaller than this is an icon or an emoji, and isn't shown larger. */
const PICTURE_PX = 48;
const PICTURE_FILE = /\.(avif|gif|jpe?g|png|svg|webp)(?:[?#]|$)/i;

const viewport = document.getElementById('viewport')!;
const content = document.getElementById('content')!;
const root = document.documentElement;

const places = createPlaces(content);
const highlights = createHighlights({
  viewport,
  content,
  page: () => (paged() ? pages.settledWindow() : null),
  turn: (direction) => {
    const page = pages.pager.currentPage;
    if (direction > 0) pages.pager.next();
    else pages.pager.prev();
    return pages.pager.currentPage !== page;
  },
  send: (event) => {
    if (event.type === 'selecting') footnotes.close();
    send(event);
  },
});
const footnotes = createFootnotes({
  content,
  target: placeOf,
  top: () => top,
  onChange: (shown) => send({ type: 'footnote', shown }),
});
const video = createVideo({ content, onLine: keepUp });
const pages = createPages({
  viewport,
  content,
  isPressing: highlights.isPressing,
  onChange: onPageChange,
  onTurn: notePlace,
  // Still the same page, so the same place. Reading it afresh could go wrong: what cut the
  // swipe short may be the app closing the page.
  onReturn: pinPage,
});

const outline = createOutline({
  content,
  highlights: highlights.all,
  screenTop,
  readingLine: () => (paged() ? innerHeight - 1 : top + innerHeight / 4),
});

let settings: ReaderSettings = { layout: 'scroll', font: 'serif', fontSize: 18 };
let place: ReaderPlace | null = null;
// How much of the top of the screen text only scrolls through.
let top = 0;
let openedAt = 0;
let opening = false;
// The reader hasn't touched the page since it was put where it is, so a picture
// arriving above may put it back there.
let untouched = true;
// Shown last, and how far down the screen. Until the reader touches the page it stays there,
// whatever arrives above it.
let held: { element: Element; y: number } | null = null;
// Where the page last scrolled itself to: coming to rest there isn't the reader moving,
// and reading the place afresh each time would let it drift.
let putAt = -1;
// The page goes along with the voice reading aloud, until the reader moves elsewhere.
let isFollowing = true;
// Asked for once, so kept right.
let areMarksShown = false;

const paged = () => settings.layout === 'pages';

// --- Place ---

function readPlace(): ReaderPlace | null {
  if (paged()) {
    const page = pages.settledWindow();
    return places.at((rect) => rect.right <= page.left);
  }
  // A hair of the line above doesn't make it the line being read.
  return places.at((rect) => rect.bottom <= top + 2);
}

/** Whether the last page has room for the app's buttons under its last line. */
function hasRoomAtEnd(): boolean {
  const last = Array.from(content.lastElementChild?.getClientRects() ?? []).at(-1);
  return !last || last.bottom < viewport.getBoundingClientRect().bottom - BUTTONS_PX;
}

function sendPlace() {
  if (!place) return;
  if (paged()) {
    const { currentPage: page, totalPages } = pages.pager;
    const fraction = totalPages > 1 ? page / (totalPages - 1) : 1;
    const atEnd = page === totalPages - 1 && hasRoomAtEnd();
    send({ type: 'place', place, fraction, atEnd, page: page + 1, pages: totalPages });
  } else {
    const room = root.scrollHeight - innerHeight;
    const fraction = room > 0 ? Math.max(0, Math.min(1, scrollY / room)) : 1;
    send({ type: 'place', place, fraction, atEnd: fraction > 0.999 });
  }
}

/** The reader has moved: note where to, and hold them there through any reflow. */
function notePlace() {
  putAt = -1;
  place = readPlace() ?? place;
  if (paged()) pinPage();
  sendPlace();
}

/** Hold the page by its first text or, on one without any, its picture. */
function pinPage() {
  const { pager } = pages;
  const text = place && places.target(place);
  const candidates = [...(text ? [text] : []), ...content.querySelectorAll('img')];
  const held = candidates.find((target) => pager.pageOfElement(target) === pager.currentPage);
  if (held) pager.pin(held);
}

function goToPlace() {
  const target = place && places.target(place);
  if (paged()) {
    if (target) pages.pager.goToElement(target, { instant: true });
  } else {
    // The start is the top, with the title and any picture above the first words.
    const atStart = !place || (place.paragraph === 0 && place.offset <= 0);
    scrollTo(0, target && !atStart ? target.getBoundingClientRect().top + scrollY - top : 0);
    putAt = scrollY;
  }
}

/** How far down the whole length an element starts, or how many pages in. */
function shareAt(element: HTMLElement): number {
  const { top } = element.getBoundingClientRect();
  if (!paged()) return (top + scrollY) / root.scrollHeight;
  const { pager } = pages;
  return (pager.pageOfElement(element) + top / innerHeight) / pager.totalPages;
}

/** Where an element starts on the screen. On another page, it's a screen up or down. */
function screenTop(element: Element): number {
  // The first line of it, not the box around them all, which can span pages.
  const { top } = element.getClientRects()[0] ?? element.getBoundingClientRect();
  if (!paged()) return top;
  const away = pages.pager.pageOfElement(element) - pages.pager.currentPage;
  return away ? Math.sign(away) * innerHeight : top;
}

function scrollToHeld() {
  if (held) scrollBy(0, screenTop(held.element) - held.y);
}

function show({ highlight, heading, y }: Extract<ReaderCommand, { type: 'show' }>) {
  const element = highlight ? outline.highlight(highlight) : outline.headings()[heading ?? -1];
  if (element) {
    untouched = false;
    isFollowing = false;
    held = { element, y };
    if (paged()) pages.pager.goToElement(element, { instant: true });
    else scrollToHeld();
    notePlace();
  }
  send({ type: 'shown', ...outline.tops() });
}

/** Whether a place is on the screen, and not about to go under what the app shows there. */
function isShown(place: ReaderPlace): boolean {
  const target = places.target(place);
  if (paged()) return pages.pager.pageOfElement(target) === pages.pager.currentPage;
  const { top: start, bottom } = target.getBoundingClientRect();
  return start >= top - 1 && bottom <= innerHeight - BUTTONS_PX;
}

function follow(spoken: ReaderPlace, atEnd: boolean) {
  // Nothing moves under a finger, or away from a highlight's controls or a footnote.
  if (opening || isTouched || highlights.isSelected() || footnotes.isShown()) return;
  if (isShown(spoken)) isFollowing = true;
  else if (!isFollowing) return;
  else {
    untouched = false;
    held = null;
    place = spoken;
    if (paged()) {
      pages.pager.goToElement(places.target(spoken));
      pinPage();
    } else goToPlace();
    sendPlace();
  }
  if (!atEnd) return;
  if (paged()) {
    pages.pager.goToPage(pages.pager.totalPages - 1);
    notePlace();
  } else scrollTo(0, root.scrollHeight);
}

function onPageChange() {
  footnotes.settle();
  if (opening) reveal();
  sendPlace();
}

// --- Commands ---

function applySettings(next: ReaderSettings, newTop = 0) {
  footnotes.close();
  // Still scrolling: the place is wherever it has got to.
  if (scrollTimer) noteScroll();
  const wasPaged = paged();
  settings = next;
  top = newTop;
  root.style.setProperty('--top', `${top}px`);
  root.dataset.layout = next.layout;
  root.style.setProperty('--font', ARTICLE_FONTS.find((f) => f.id === next.font)!.stack);
  root.style.setProperty('--font-size', `${clampFontSize(next.fontSize)}px`);
  if (paged()) {
    scrollTo(0, 0);
    pages.pager.pin(place ? places.target(place) : content);
    if (wasPaged) pages.pager.recalc();
    pages.start();
  } else {
    pages.stop();
    // One that loaded only once it was near would push down the text being read.
    for (const img of content.querySelectorAll('img')) img.loading = 'eager';
    goToPlace();
    if (opening) reveal();
  }
}

// A font of our own takes a moment to be read, and then moves every line. The browser
// would scroll to make up for that itself, which looks like the reader moving.
document.fonts.addEventListener('loading', () => (root.style.overflowAnchor = 'none'));
document.fonts.addEventListener('loadingdone', () => {
  if (paged()) pages.pager.recalc();
  // Unless a finger is scrolling it. Going to the place is a scroll too, but not that.
  else if (!scrollTimer || Math.abs(scrollY - putAt) < 1) goToPlace();
  root.style.overflowAnchor = '';
  if (areMarksShown) sendMarks();
});

/** Once anything changed has been measured, which is on the next frame. */
function sendMarks() {
  areMarksShown = true;
  requestAnimationFrame(() =>
    send({
      type: 'marks',
      at: highlights.starts().map(shareAt),
      headings: outline.headings().length,
    })
  );
}

function open(command: Extract<ReaderCommand, { type: 'open' }>) {
  openedAt = performance.now();
  opening = true;
  untouched = true;
  held = null;
  isFollowing = true;
  root.classList.add('opening');
  root.lang = command.lang ?? '';
  pages.stop();
  content.replaceChildren(article(command));
  places.index();
  video.index();
  highlights.setAll(command.highlights);
  place = command.place ?? null;
  clearTimeout(scrollTimer);
  scrollTimer = undefined;
  // Shown once it's laid out: at once when scrolling, after a measure in pages.
  applySettings(command.settings, command.top);
}

function reveal() {
  opening = false;
  root.classList.remove('opening');
  place ??= readPlace();
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      send({ type: 'opened', ms: Math.round(performance.now() - openedAt) });
      sendPlace();
    })
  );
}

window.skyreaderReceive = (command) => {
  switch (command.type) {
    case 'open':
      return open(command);
    case 'settings':
      return applySettings(command.settings, command.top);
    case 'growHighlight':
      return highlights.growHighlight();
    case 'setNote':
      return highlights.setNote(command.id, command.note);
    case 'removeHighlight':
      return highlights.remove(command.id);
    case 'deselect':
      return highlights.select(null);
    case 'marks':
      return sendMarks();
    case 'outline':
      return send(outline.read());
    case 'show':
      return show(command);
    case 'speech':
      isFollowing = true;
      return send(speech(content, places.placeOf));
    case 'follow':
      return follow(command.place, command.atEnd);
    case 'videoAt':
      return video.at(command.id, command.seconds);
    case 'goTo':
      untouched = false;
      held = null;
      if (paged()) {
        const page = Math.round(command.fraction * (pages.pager.totalPages - 1));
        pages.pager.goToPage(page, { instant: true });
        notePlace();
      } else {
        scrollTo(0, command.fraction * (root.scrollHeight - innerHeight));
      }
  }
};

// --- Touches and events ---

/** A link the app has the menu for. */
function offer(link: HTMLAnchorElement, { clientX: x, clientY: y }: MouseEvent) {
  highlights.select(null);
  const lines = Array.from(link.getClientRects());
  // Over two lines, the one that was tapped.
  const line = lines.find((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  send({
    type: 'linkTapped',
    url: link.href,
    text: (link.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    box: boxOf(line ?? link.getBoundingClientRect()),
  });
}

const boxOf = ({ x, y, width, height }: DOMRect): ReaderBox => ({ x, y, width, height });

/** A place in this article, as the sanitizer marks it (a footnote, an entry in the contents). */
function placeOf(link: HTMLElement): HTMLElement | null {
  const id = CSS.escape(link.dataset.inPage ?? '');
  return id ? content.querySelector<HTMLElement>(`#${id}, a[name="${id}"]`) : null;
}

/** True if it's one to show larger. */
function offerPicture(img: HTMLImageElement): boolean {
  const box = img.getBoundingClientRect();
  if (!img.naturalWidth || Math.max(box.width, box.height) < PICTURE_PX) return false;
  highlights.select(null);
  const whole = img.closest('a')?.href;
  send({ type: 'pictureTapped', src: img.src, whole, alt: img.alt, box: boxOf(box) });
  return true;
}

/** The video has gone on to another line: so does the text, if the reader is with it. */
function keepUp(line: HTMLElement, previous: HTMLElement | null, isWanted: boolean) {
  // Not from under a finger, or what the reader is doing.
  if (isTouched || highlights.isSelected() || footnotes.isShown()) return;
  if (paged()) {
    const { pager } = pages;
    if (!isWanted && !(previous && pager.pageOfElement(previous) === pager.currentPage)) return;
    if (pager.pageOfElement(line) === pager.currentPage) return;
    pager.goToElement(line);
    return notePlace();
  }
  const was = previous?.getBoundingClientRect();
  if (!isWanted && !(was && was.bottom > top && was.top < innerHeight)) return;
  const { top: y, bottom } = line.getBoundingClientRect();
  const height = innerHeight - top;
  if (y >= top && bottom <= innerHeight - 0.15 * height) return;
  untouched = false;
  held = null;
  const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches;
  scrollBy({ top: y - top - 0.2 * height, behavior: isStill ? 'auto' : 'smooth' });
}

let tapped: ReturnType<typeof setTimeout> | undefined;

// The whole page: its margins too, and what a short article leaves empty.
root.addEventListener('click', (e) => {
  const target = e.target as Element;
  if (target.closest('.handles')) return;
  const link = target.closest<HTMLAnchorElement>('a[href]');
  // Nothing in the page ever navigates it.
  if (link) e.preventDefault();
  clearTimeout(tapped);
  const isInFootnote = footnotes.holds(target);
  if (isInFootnote) {
    if (target.closest('.close')) footnotes.close();
  } else {
    // A tap beside a footnote only puts it away, unless it's for another.
    const last = footnotes.close();
    if (last && (last === link || !link?.matches('[data-note-marker]'))) return;
    if (highlights.tap(e)) return;
  }
  const playing = video.tapped(target);
  if (playing) {
    highlights.select(null);
    return send({ type: 'videoTapped', ...playing });
  }
  // One that's a link goes where that does, unless it's to its own file.
  const picture = target.closest('img');
  if (picture && (!link || PICTURE_FILE.test(link.href)) && offerPicture(picture)) return;
  if (!link) {
    if (isInFootnote) return;
    // Unless it's half of a double tap, which highlights.
    tapped = setTimeout(() => send({ type: 'touched', drag: false }), DOUBLE_TAP_MS);
    return;
  }
  if (link.matches('[data-note-marker]')) {
    highlights.select(null);
    return footnotes.show(link);
  }
  const goal = placeOf(link);
  if (!goal) {
    if (/^(https?|mailto):/.test(link.href)) offer(link, e);
    return;
  }
  isFollowing = false;
  footnotes.close();
  const from = place;
  if (paged()) pages.pager.goToElement(goal);
  else goal.scrollIntoView();
  notePlace();
  if (from) send({ type: 'leapt', from });
});

let touchX = 0;
let touchY = 0;
let dragging = false;
let isTouched = false;

for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
  addEventListener(type, (e) => (isTouched = e.touches.length > 0), {
    passive: true,
    capture: true,
  });
}
addEventListener(
  'touchstart',
  (e) => {
    untouched = false;
    held = null;
    clearTimeout(tapped);
    touchX = e.touches[0].clientX;
    touchY = e.touches[0].clientY;
    // A highlight's handles are dragged for themselves, and a footnote scrolls by itself.
    dragging = !!(e.target as Element).closest('.handles, .footnote');
  },
  { passive: true }
);
addEventListener(
  'touchmove',
  (e) => {
    const { clientX, clientY } = e.touches[0];
    if (dragging || Math.hypot(clientX - touchX, clientY - touchY) <= TAP_SLOP_PX) return;
    dragging = true;
    footnotes.close();
    if (highlights.isPressing()) return;
    isFollowing = false;
    send({ type: 'touched', drag: true });
  },
  { passive: true }
);

// Noted along the way, not only at rest: the app can close the page mid-scroll.
let scrollTimer: ReturnType<typeof setTimeout> | undefined;

function noteScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = undefined;
  if (Math.abs(scrollY - putAt) < 1) sendPlace();
  else notePlace();
}

addEventListener(
  'scroll',
  () => {
    footnotes.settle();
    if (paged()) return;
    // Not where the page put itself: the reader, or what's left of their flick.
    if (Math.abs(scrollY - putAt) >= 1) isFollowing = false;
    scrollTimer ??= setTimeout(noteScroll, SCROLL_NOTE_MS);
  },
  { passive: true }
);

// Turning the phone reflows the text under a scroll position that means nothing in
// the new shape. (The paged layout holds its own place.)
let width = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === width) return;
  width = innerWidth;
  footnotes.close();
  if (!paged()) goToPlace();
});

// Pictures arriving above a restored place push it down.
content.addEventListener(
  'load',
  () => {
    footnotes.settle();
    if (paged()) return;
    if (held) {
      scrollToHeld();
      notePlace();
    } else if (untouched) {
      goToPlace();
    }
  },
  true
);

send({ type: 'ready' });
