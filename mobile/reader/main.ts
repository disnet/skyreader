import { ARTICLE_FONTS, clampFontSize } from '../../shared/reader/fonts';
import { article } from './article';
import { send } from './bridge';
import { createHighlights } from './highlights';
import type { ReaderCommand, ReaderPlace, ReaderSettings } from './messages';
import { createPages } from './pages';
import { createPlaces } from './place';

const SCROLL_NOTE_MS = 200;

const viewport = document.getElementById('viewport')!;
const content = document.getElementById('content')!;
const root = document.documentElement;

const places = createPlaces(content);
const highlights = createHighlights({ viewport, content, send });
const pages = createPages({ viewport, content, onChange: onPageChange, onRest: notePlace });

let settings: ReaderSettings = { layout: 'scroll', font: 'serif', fontSize: 18 };
let place: ReaderPlace | null = null;
let openedAt = 0;
let opening = false;
// The reader hasn't touched the page since it was put where it is, so a picture
// arriving above may put it back there.
let untouched = true;
// Where the page last scrolled itself to: coming to rest there isn't the reader moving,
// and reading the place afresh each time would let it drift.
let putAt = -1;

const paged = () => settings.layout === 'pages';

// --- Place ---

function readPlace(): ReaderPlace | null {
  if (paged()) {
    const page = pages.settledWindow();
    return places.at((rect) => rect.right <= page.left);
  }
  // A hair of the line above doesn't make it the line being read.
  return places.at((rect) => rect.bottom <= 2);
}

function sendPlace() {
  if (!place) return;
  if (paged()) {
    const { currentPage: page, totalPages } = pages.pager;
    const fraction = totalPages > 1 ? page / (totalPages - 1) : 1;
    send({ type: 'place', place, fraction, page: page + 1, pages: totalPages });
  } else {
    const room = root.scrollHeight - innerHeight;
    const fraction = room > 0 ? Math.max(0, Math.min(1, scrollY / room)) : 1;
    send({ type: 'place', place, fraction });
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
    scrollTo(0, target && !atStart ? target.getBoundingClientRect().top + scrollY : 0);
    putAt = scrollY;
  }
}

function onPageChange() {
  if (opening) reveal();
  sendPlace();
}

// --- Commands ---

function applySettings(next: ReaderSettings) {
  // Still scrolling: the place is wherever it has got to.
  if (scrollTimer) noteScroll();
  const wasPaged = paged();
  settings = next;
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

function open(command: Extract<ReaderCommand, { type: 'open' }>) {
  openedAt = performance.now();
  opening = true;
  untouched = true;
  root.classList.add('opening');
  root.lang = command.lang ?? '';
  pages.stop();
  content.replaceChildren(article(command));
  places.index();
  highlights.setAll(command.highlights);
  place = command.place ?? null;
  clearTimeout(scrollTimer);
  scrollTimer = undefined;
  // Shown once it's laid out: at once when scrolling, after a measure in pages.
  applySettings(command.settings);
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
      return applySettings(command.settings);
    case 'highlightSelection':
      return highlights.highlightSelection(command.note);
    case 'growSelection':
      return highlights.growSelection(command.unit);
    case 'setNote':
      return highlights.setNote(command.id, command.note);
    case 'removeHighlight':
      return highlights.remove(command.id);
    case 'deselect':
      return highlights.select(null);
    case 'goTo':
      untouched = false;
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

content.addEventListener('click', (e) => {
  const link = (e.target as Element).closest<HTMLAnchorElement>('a[href]');
  // Nothing in the page ever navigates it.
  if (link) e.preventDefault();
  if (highlights.tap(e) || !link) return;
  // A place in this article, as the sanitizer marks it (a footnote, an entry in the contents).
  const id = CSS.escape(link.dataset.inPage ?? '');
  const target = id && content.querySelector<HTMLElement>(`#${id}, a[name="${id}"]`);
  if (!target) {
    if (/^(https?|mailto):/.test(link.href)) send({ type: 'linkTapped', url: link.href });
    return;
  }
  if (paged()) {
    pages.pager.goToElement(target);
    notePlace();
  } else target.scrollIntoView();
});

addEventListener('touchstart', () => (untouched = false), { passive: true });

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
    if (!paged()) scrollTimer ??= setTimeout(noteScroll, SCROLL_NOTE_MS);
  },
  { passive: true }
);

// Turning the phone reflows the text under a scroll position that means nothing in
// the new shape. (The paged layout holds its own place.)
let width = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === width) return;
  width = innerWidth;
  if (!paged()) goToPlace();
});

// Pictures arriving above a restored place push it down.
content.addEventListener(
  'load',
  () => {
    if (!paged() && untouched) goToPlace();
  },
  true
);

send({ type: 'ready' });
