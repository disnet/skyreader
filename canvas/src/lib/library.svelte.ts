/**
 * What you can bring onto a canvas: your Bluesky posts, your Semble library,
 * your long-form posts, your Skyreader saves and highlights, and your Bookhive
 * books. Kept here rather than in the library panel so quick search can find
 * things too, panel open or not.
 */

import { auth } from './atproto/auth.svelte';
import { listPublicRecords } from './atproto/identity';
import { MARGIN_QUOTES } from './nsid';
import { peekResolved, seed } from './canvas/resolve.svelte';
import { listAuthorPosts, listLikes, type Like, type PostSummary } from './sources/bluesky';
import { listBooks, type BookSummary } from './sources/bookhive';
import { loadSembleLibrary, type SembleLibrary } from './sources/semble';
import { loadEventLibrary, type EventItem } from './sources/events';
import { loadTangledLibrary, seedRepoInfo, type TangledLibrary } from './sources/tangled';
import { loadBookmarks, type BookmarkSummary } from './sources/bookmarks';
import { loadSkyboardLibrary, type SkyboardBoard } from './sources/skyboard';
import { loadLichenLibrary, type LichenWiki } from './sources/lichen';
import { loadArticles, type ArticleSummary } from './sources/longform';
import { loadPopfeedLibrary, type PopfeedLibrary } from './sources/popfeed';
import type { HighlightSource } from './sources/articleHighlights';
import {
  highlightPassage,
  listHighlightMeta,
  listHighlights,
  listSaves,
  SpacesError,
  type HighlightMetaValue,
  type MarginNoteValue,
  type SavedValue,
  type SpaceItem,
} from './sources/skyreader';

export const library = $state<{
  posts: PostSummary[];
  postCursor: string | undefined;
  postsLoading: boolean;
  postsError: string | null;
  likes: Like[];
  likeCursor: string | undefined;
  likesLoading: boolean;
  likesError: string | null;
  semble: SembleLibrary | null;
  sembleLoading: boolean;
  sembleError: string | null;
  saves: SpaceItem<SavedValue>[];
  highlights: SpaceItem<MarginNoteValue>[];
  /** Skyreader's sidecar for each highlight, by its key: whether, and where, it's published. */
  highlightMeta: Record<string, HighlightMetaValue>;
  skyLoading: boolean;
  skyError: string | null;
  /** Your public Margin notes that quote a passage (at.margin.note, and the older collections). */
  margin: HighlightSource[];
  /** Whether `margin` has loaded for the account signed in. */
  marginReady: boolean;
  marginLoading: boolean;
  marginError: string | null;
  /** Calendar events you made or answered, upcoming first. */
  events: EventItem[];
  /** RSVPs whose event couldn't be read. */
  eventsMissing: number;
  eventsLoading: boolean;
  eventsError: string | null;
  /** Your Tangled repos, and the issues and pull requests you opened. */
  tangled: TangledLibrary | null;
  tangledLoading: boolean;
  tangledError: string | null;
  /** Your Skyboard boards, and the ones you joined. Their tasks are read when a board is opened. */
  skyboard: SkyboardBoard[] | null;
  skyboardLoading: boolean;
  skyboardError: string | null;
  /** The public Lichen wikis you own or write in. Their notes are listed when a wiki is opened. */
  lichen: LichenWiki[] | null;
  lichenLoading: boolean;
  lichenError: string | null;
  /** Your public bookmarks (kipclip, Margin and others), newest first; null until loaded. */
  bookmarks: BookmarkSummary[] | null;
  bookmarksLoading: boolean;
  bookmarksError: string | null;
  /** Your long-form posts: standard.site documents and WhiteWind entries. */
  articles: ArticleSummary[];
  articlesLoading: boolean;
  articlesError: string | null;
  /** Your Bookhive books, most recently active first; null until loaded. */
  books: BookSummary[] | null;
  booksLoading: boolean;
  booksError: string | null;
  popfeed: PopfeedLibrary | null;
  popfeedLoading: boolean;
  popfeedError: string | null;
}>({
  posts: [],
  postCursor: undefined,
  postsLoading: false,
  postsError: null,
  likes: [],
  likeCursor: undefined,
  likesLoading: false,
  likesError: null,
  semble: null,
  sembleLoading: false,
  sembleError: null,
  saves: [],
  highlights: [],
  highlightMeta: {},
  skyLoading: false,
  skyError: null,
  margin: [],
  marginReady: false,
  marginLoading: false,
  marginError: null,
  events: [],
  eventsMissing: 0,
  eventsLoading: false,
  eventsError: null,
  tangled: null,
  tangledLoading: false,
  tangledError: null,
  skyboard: null,
  skyboardLoading: false,
  skyboardError: null,
  lichen: null,
  lichenLoading: false,
  lichenError: null,
  bookmarks: null,
  bookmarksLoading: false,
  bookmarksError: null,
  articles: [],
  articlesLoading: false,
  articlesError: null,
  books: null,
  booksLoading: false,
  booksError: null,
  popfeed: null,
  popfeedLoading: false,
  popfeedError: null,
});

let postsFor: string | null = null;
let likesFor: string | null = null;
let skyFor: string | null = null;
let marginFor: string | null = null;
let eventsFor: string | null = null;
let tangledFor: string | null = null;
let skyboardFor: string | null = null;
let lichenFor: string | null = null;
let bookmarksFor: string | null = null;
let articlesFor: string | null = null;
let popfeedFor: string | null = null;

function signedIn() {
  return auth.current.status === 'signedIn' ? auth.current : null;
}

function message(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

export async function morePosts() {
  const me = signedIn();
  if (!me || library.postsLoading) return;
  library.postsLoading = true;
  library.postsError = null;
  try {
    const page = await listAuthorPosts(me.did, library.postCursor);
    for (const p of page.posts) seed(p.uri, { type: 'post', post: p });
    library.posts = [...library.posts, ...page.posts];
    library.postCursor = page.posts.length ? page.cursor : undefined;
  } catch (err) {
    library.postsError = message(err);
  } finally {
    library.postsLoading = false;
  }
}

export async function moreLikes() {
  const me = signedIn();
  if (!me || library.likesLoading) return;
  library.likesLoading = true;
  library.likesError = null;
  try {
    const page = await listLikes(me.did, library.likeCursor);
    for (const l of page.likes) seed(l.post.uri, { type: 'post', post: l.post });
    const seen = new Set(library.likes.map((l) => l.post.uri));
    library.likes = [...library.likes, ...page.likes.filter((l) => !seen.has(l.post.uri))];
    library.likeCursor = page.cursor;
  } catch (err) {
    library.likesError = message(err);
  } finally {
    library.likesLoading = false;
  }
}

export async function loadSemble() {
  const me = signedIn();
  if (!me || library.sembleLoading) return;
  library.sembleLoading = true;
  library.sembleError = null;
  try {
    const lib = await loadSembleLibrary(me.did);
    for (const [uri, card] of lib.cards) seed(uri, { type: 'card', card });
    for (const c of lib.collections) seed(c.uri, { type: 'collection', name: c.name, description: c.description });
    library.semble = lib;
  } catch (err) {
    library.sembleError = message(err);
  } finally {
    library.sembleLoading = false;
  }
}

export async function loadBooks() {
  const me = signedIn();
  if (!me || library.booksLoading) return;
  library.booksLoading = true;
  library.booksError = null;
  try {
    const books = await listBooks(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const book of books) seed(book.uri, { type: 'book', book });
    library.books = books;
  } catch (err) {
    library.booksError = message(err);
  } finally {
    library.booksLoading = false;
  }
}

/** Your Popfeed reviews and lists. */
export async function loadPopfeed() {
  const me = signedIn();
  if (!me || library.popfeedLoading) return;
  library.popfeedLoading = true;
  library.popfeedError = null;
  try {
    const lib = await loadPopfeedLibrary(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const r of lib.reviews) seed(r.uri, { type: 'popfeed', work: r });
    for (const [uri, work] of lib.items) seed(uri, { type: 'popfeed', work });
    for (const l of lib.lists) seed(l.uri, { type: 'popfeedList', list: l });
    library.popfeed = lib;
  } catch (err) {
    library.popfeedError = message(err);
  } finally {
    library.popfeedLoading = false;
  }
}

let skyLoad: Promise<void> | null = null;

/** Load your Skyreader saves and highlights. Calls while a load is running share it. */
export function loadSkyreader(): Promise<void> {
  const me = signedIn();
  if (!me || !me.skyreader) return Promise.resolve();
  if (skyLoad) return skyLoad;
  skyFor = me.did;
  library.skyLoading = true;
  library.skyError = null;
  skyLoad = (async () => {
    try {
      const [s, h, meta] = await Promise.all([
        listSaves(me.session),
        listHighlights(me.session),
        // Only for knowing which highlights are public: losing it costs only that.
        listHighlightMeta(me.session).catch(() => ({})),
      ]);
      for (const item of s) seed(item.uri, { type: 'save', save: item.value });
      for (const item of h) seed(item.uri, { type: 'highlight', note: item.value });
      library.saves = s;
      library.highlights = h;
      library.highlightMeta = meta;
    } catch (err) {
      // Let the next ask try again.
      skyFor = null;
      library.skyError =
        err instanceof SpacesError && err.code === 'forbidden' ? `${err.message} Try connecting Skyreader again.` : message(err);
    } finally {
      library.skyLoading = false;
      skyLoad = null;
    }
  })();
  return skyLoad;
}

let marginLoad: Promise<void> | null = null;

/** Load your public Margin highlights and notes, for marking them in saved articles. Calls while a load is running share it. */
export function loadMargin(): Promise<void> {
  const me = signedIn();
  if (!me) return Promise.resolve();
  if (marginLoad) return marginLoad;
  library.marginLoading = true;
  library.marginError = null;
  marginLoad = (async () => {
    try {
      // The older collections are usually empty; one failing shouldn't lose the rest.
      const lists = await Promise.allSettled(MARGIN_QUOTES.map((c) => listPublicRecords<MarginNoteValue>(me.did, c)));
      if (signedIn()?.did !== me.did) return;
      const failed = lists.find((l) => l.status === 'rejected');
      if (failed && lists.every((l) => l.status === 'rejected')) throw failed.reason;
      const notes = lists
        .flatMap((l) => (l.status === 'fulfilled' ? l.value : []))
        .filter((r) => highlightPassage(r.value).trim());
      for (const r of notes) seed(r.uri, { type: 'highlight', note: r.value });
      library.margin = notes
        .map((r) => ({ uri: r.uri, note: r.value }))
        .sort((a, b) => (b.note.createdAt ?? '').localeCompare(a.note.createdAt ?? ''));
      library.marginReady = true;
    } catch (err) {
      library.marginError = message(err);
      // Let the next save card try again.
      marginFor = null;
    } finally {
      library.marginLoading = false;
      marginLoad = null;
    }
  })();
  return marginLoad;
}

/** Load your calendar events and the events you RSVP'd to. */
export async function loadEvents() {
  const me = signedIn();
  if (!me || library.eventsLoading) return;
  library.eventsLoading = true;
  library.eventsError = null;
  let stale = false;
  try {
    const { events, missing } = await loadEventLibrary(me.did);
    // Switched accounts while this ran: drop it and load the new account's instead.
    stale = signedIn()?.did !== me.did;
    if (stale) return;
    for (const e of events) seed(e.uri, { type: 'event', event: e.event });
    library.events = events;
    library.eventsMissing = missing;
  } catch (err) {
    library.eventsError = message(err);
    eventsFor = null;
  } finally {
    library.eventsLoading = false;
  }
  if (stale) {
    library.events = [];
    library.eventsMissing = 0;
    eventsFor = null;
    ensureLoaded('events');
  }
}

export async function loadTangled() {
  const me = signedIn();
  if (!me || library.tangledLoading) return;
  if (tangledFor !== me.did) library.tangled = null;
  tangledFor = me.did;
  library.tangledLoading = true;
  library.tangledError = null;
  try {
    const lib = await loadTangledLibrary(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const r of lib.repos) seedRepoInfo(r);
    for (const item of [...lib.repos, ...lib.issues, ...lib.pulls]) seed(item.uri, { type: 'tangled', item });
    library.tangled = lib;
  } catch (err) {
    library.tangledError = message(err);
  } finally {
    library.tangledLoading = false;
  }
}

/** Your Skyboard boards, and the ones you joined. */
export async function loadSkyboard() {
  const me = signedIn();
  if (!me || library.skyboardLoading) return;
  if (skyboardFor !== me.did) library.skyboard = null;
  skyboardFor = me.did;
  library.skyboardLoading = true;
  library.skyboardError = null;
  try {
    const boards = await loadSkyboardLibrary(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const b of boards) seed(b.uri, { type: 'skyboardBoard', board: b });
    library.skyboard = boards;
  } catch (err) {
    library.skyboardError = message(err);
  } finally {
    library.skyboardLoading = false;
  }
}

/** The public Lichen wikis you own or write in. */
export async function loadLichen() {
  const me = signedIn();
  if (!me || library.lichenLoading) return;
  if (lichenFor !== me.did) library.lichen = null;
  lichenFor = me.did;
  library.lichenLoading = true;
  library.lichenError = null;
  try {
    const list = await loadLichenLibrary(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const w of list) seed(w.uri, { type: 'lichenWiki', wiki: w });
    library.lichen = list;
  } catch (err) {
    library.lichenError = message(err);
  } finally {
    library.lichenLoading = false;
  }
}

/** Your public bookmarks. */
export async function loadYourBookmarks() {
  const me = signedIn();
  if (!me || library.bookmarksLoading) return;
  if (bookmarksFor !== me.did) library.bookmarks = null;
  bookmarksFor = me.did;
  library.bookmarksLoading = true;
  library.bookmarksError = null;
  try {
    const list = await loadBookmarks(me.did);
    if (signedIn()?.did !== me.did) return;
    // One a card has read already stays: this list has no titles or notes when kipclip's records couldn't be read.
    for (const b of list) if (peekResolved(b.uri)?.state !== 'ok') seed(b.uri, { type: 'bookmark', bookmark: b });
    library.bookmarks = list;
  } catch (err) {
    library.bookmarksError = message(err);
  } finally {
    library.bookmarksLoading = false;
  }
}

/** Load your standard.site and WhiteWind posts. */
export async function loadLongform() {
  const me = signedIn();
  if (!me || library.articlesLoading) return;
  articlesFor = me.did;
  library.articlesLoading = true;
  library.articlesError = null;
  try {
    const list = await loadArticles(me.did);
    if (signedIn()?.did !== me.did) return;
    for (const a of list) seed(a.uri, { type: 'article', article: a });
    library.articles = list;
  } catch (err) {
    if (signedIn()?.did === me.did) library.articlesError = message(err);
  } finally {
    library.articlesLoading = false;
  }
}

/** Load a source the first time it's needed for the signed-in account. */
export function ensureLoaded(source: 'bluesky' | 'likes' | 'semble' | 'skyreader' | 'margin' | 'articles' | 'books' | 'tangled' | 'skyboard' | 'lichen' | 'popfeed' | 'events' | 'bookmarks') {
  const me = signedIn();
  if (!me) return;
  if (source === 'likes' && likesFor !== me.did) {
    likesFor = me.did;
    void moreLikes();
  }
  if (source === 'bluesky' && postsFor !== me.did) {
    postsFor = me.did;
    void morePosts();
  } else if (source === 'semble' && !library.semble && !library.sembleError) {
    void loadSemble();
  } else if (source === 'books' && !library.books && !library.booksError) {
    void loadBooks();
  } else if (source === 'popfeed' && popfeedFor !== me.did) {
    popfeedFor = me.did;
    library.popfeed = null;
    void loadPopfeed();
  } else if (source === 'skyreader' && me.skyreader && skyFor !== me.did) {
    void loadSkyreader();
  } else if (source === 'tangled' && (tangledFor !== me.did || (!library.tangled && !library.tangledError))) {
    void loadTangled();
  } else if (source === 'skyboard' && (skyboardFor !== me.did || (!library.skyboard && !library.skyboardError))) {
    void loadSkyboard();
  } else if (source === 'lichen' && (lichenFor !== me.did || (!library.lichen && !library.lichenError))) {
    void loadLichen();
  } else if (source === 'bookmarks' && (bookmarksFor !== me.did || (!library.bookmarks && !library.bookmarksError))) {
    void loadYourBookmarks();
  } else if (source === 'margin' && marginFor !== me.did) {
    marginFor = me.did;
    void loadMargin();
  } else if (source === 'events' && eventsFor !== me.did) {
    eventsFor = me.did;
    void loadEvents();
  } else if (source === 'articles' && articlesFor !== me.did) {
    void loadLongform();
  }
}
