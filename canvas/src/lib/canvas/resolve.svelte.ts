/**
 * What a node shows. Nodes store only an address; this reads the record it
 * points to, live, and caches the result for the session. Importers seed the
 * cache with what they already fetched so a drop draws immediately.
 */

import { SvelteMap } from 'svelte/reactivity';
import { getPublicRecord, resolvePds } from '../atproto/identity';
import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import { auth } from '../atproto/auth.svelte';
import type { LinkMeta } from '../links/meta';
import { fetchLinkMeta } from '../links/unfurl';
import { summarizeEvent, type EventSummary, type EventValue } from '../sources/events';
import { getBookmark, type BookmarkSummary } from '../sources/bookmarks';
import { readTask, summarizeBoard, type SkyboardBoard, type SkyboardTask } from '../sources/skyboard';
import { getNote, getWiki, type LichenWiki } from '../sources/lichen';
import { summarizeTangled, type TangledItem } from '../sources/tangled';
import {
  BOOKHIVE_BOOK,
  BOOKMARK,
  BSKY_POST,
  CALENDAR_EVENT,
  LICHEN_NOTE,
  LICHEN_WIKI,
  MARGIN_NOTE,
  MARGIN_QUOTES,
  POPFEED_LIST,
  POPFEED_LIST_ITEM,
  POPFEED_REVIEW,
  SEMBLE_CARD,
  SEMBLE_COLLECTION,
  SKYBOARD_BOARD,
  SKYBOARD_TASK,
  SKYREADER_SAVED,
  STANDARD_DOCUMENT,
  TANGLED_COLLECTIONS,
  WHTWND_ENTRY,
} from '../nsid';
import { BSKY_PROFILE } from '../nsid';
import { summarizeBook, type BookSummary, type BookValue } from '../sources/bookhive';
import { fetchArticleBody, getArticle, type ArticleSummary } from '../sources/longform';
import type { Block } from '../sources/articleBody';
import { canonicalPostUri, getPost, getProfile, type PostSummary, type ProfileSummary } from '../sources/bluesky';
import {
  summarizeList,
  summarizeListItem,
  summarizeReview,
  type PopfeedListSummary,
  type PopfeedListItemValue,
  type PopfeedListValue,
  type PopfeedReviewValue,
  type PopfeedWork,
} from '../sources/popfeed';
import {
  summarizeCard,
  type CardSummary,
  type SembleCardValue,
  type SembleCollectionValue,
} from '../sources/semble';
import {
  forgetSnapshots,
  getSaveFile,
  getSaveFileBlob,
  getSaveText,
  getSpaceRecord,
  type FileValue,
  type MarginNoteValue,
  type SavedValue,
} from '../sources/skyreader';

export type View =
  | { type: 'post'; post: PostSummary }
  | { type: 'profile'; profile: ProfileSummary }
  | { type: 'card'; card: CardSummary }
  | { type: 'bookmark'; bookmark: BookmarkSummary }
  | { type: 'collection'; name: string; description?: string }
  | { type: 'save'; save: SavedValue }
  | { type: 'highlight'; note: MarginNoteValue }
  | { type: 'event'; event: EventSummary }
  | { type: 'tangled'; item: TangledItem }
  | { type: 'skyboard'; task: SkyboardTask }
  | { type: 'skyboardBoard'; board: SkyboardBoard }
  | { type: 'lichenWiki'; wiki: LichenWiki }
  | { type: 'article'; article: ArticleSummary }
  | { type: 'book'; book: BookSummary }
  | { type: 'popfeed'; work: PopfeedWork }
  | { type: 'popfeedList'; list: PopfeedListSummary }
  | { type: 'record'; collection: string; value: Record<string, unknown> };

export type Resolved =
  | { state: 'loading' }
  | { state: 'error'; message: string; needsSkyreader?: boolean }
  | { state: 'ok'; view: View };

const cache = new SvelteMap<string, Resolved>();

export function seed(uri: string, view: View) {
  cache.set(uri, { state: 'ok', view });
}

/** Read a record afresh the next time it's shown. */
export function forget(uri: string) {
  cache.delete(uri);
}

/** What's known of a record already, without fetching it. */
export function peekResolved(uri: string): Resolved | undefined {
  return cache.get(uri);
}

export function resolved(uri: string): Resolved {
  const hit = cache.get(uri);
  if (hit) return hit;
  // Mark first so a re-render while loading doesn't fetch twice.
  const loading: Resolved = { state: 'loading' };
  queueMicrotask(() => {
    if (cache.get(uri) === undefined) {
      cache.set(uri, loading);
      load(uri).then(
        (view) => cache.set(uri, { state: 'ok', view }),
        (err) =>
          cache.set(uri, {
            state: 'error',
            message: err instanceof Error ? err.message : String(err),
            needsSkyreader: err instanceof NeedsSkyreader,
          }),
      );
    }
  });
  return loading;
}

/** Forget failed lookups, e.g. after connecting Skyreader. */
export function retryFailed() {
  for (const [uri, r] of cache) if (r.state === 'error') cache.delete(uri);
  for (const [uri, t] of texts) if (t.state === 'error' || t.state === 'none') texts.delete(uri);
  for (const [uri, f] of files) if (f.state === 'error' || f.state === 'none') files.delete(uri);
  for (const [key, b] of fileUrls) if (b.state === 'error') fileUrls.delete(key);
  for (const [key, b] of bodies) if (b.state === 'error') bodies.delete(key);
  for (const [url, l] of links) if (l.state === 'error') links.delete(url);
  forgetSnapshots();
}

/**
 * A Skyreader save's article text, loaded apart from the save itself so the
 * card draws its title at once and the (larger) body follows. `none` when
 * Skyreader keeps no capture of it in your space.
 */
export type SaveText = { state: 'loading' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; html: string };

const texts = new SvelteMap<string, SaveText>();

export function saveText(uri: string): SaveText {
  const hit = texts.get(uri);
  if (hit) return hit;
  const loading: SaveText = { state: 'loading' };
  queueMicrotask(() => {
    if (texts.get(uri) !== undefined) return;
    const state = auth.current;
    if (state.status !== 'signedIn' || !state.skyreader) {
      texts.set(uri, { state: 'error', message: 'Connect Skyreader to show the text' });
      return;
    }
    texts.set(uri, loading);
    getSaveText(state.session, uri).then(
      (html) => texts.set(uri, html ? { state: 'ok', html } : { state: 'none' }),
      (err) => texts.set(uri, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/** A save's PDF or EPUB record: whether Skyreader keeps one, and what it is. The bytes load on demand. */
export type SaveFile = { state: 'loading' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; file: FileValue };

const files = new SvelteMap<string, SaveFile>();

export function saveFile(uri: string): SaveFile {
  const hit = files.get(uri);
  if (hit) return hit;
  const loading: SaveFile = { state: 'loading' };
  queueMicrotask(() => {
    if (files.get(uri) !== undefined) return;
    const state = auth.current;
    if (state.status !== 'signedIn' || !state.skyreader) {
      files.set(uri, { state: 'error', message: 'Connect Skyreader to open the file' });
      return;
    }
    files.set(uri, loading);
    getSaveFile(state.session, uri).then(
      (file) => files.set(uri, file ? { state: 'ok', file } : { state: 'none' }),
      (err) => files.set(uri, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/**
 * The file itself, as a blob: URL for a viewer or a download. Fetched the first
 * time a card asks and kept for the session, so reopening it is instant.
 */
export type SaveFileUrl = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; url: string };

const fileUrls = new SvelteMap<string, SaveFileUrl>();

export function saveFileUrl(uri: string, file: FileValue): SaveFileUrl {
  // By the file's bytes too, so a file Skyreader replaced isn't shown from the old copy.
  const key = `${uri} ${file.body?.ref?.$link}`;
  const hit = fileUrls.get(key);
  if (hit) return hit;
  const loading: SaveFileUrl = { state: 'loading' };
  queueMicrotask(() => {
    if (fileUrls.get(key) !== undefined) return;
    const state = auth.current;
    if (state.status !== 'signedIn' || !state.skyreader) {
      fileUrls.set(key, { state: 'error', message: 'Connect Skyreader to open the file' });
      return;
    }
    fileUrls.set(key, loading);
    getSaveFileBlob(state.session, uri, file).then(
      (blob) => fileUrls.set(key, { state: 'ok', url: URL.createObjectURL(blob) }),
      (err) => fileUrls.set(key, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/** An article's blocks: inline ones at once, a content blob fetched the first time a card asks. */
export type ArticleBlocks = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; blocks: Block[] };

const bodies = new SvelteMap<string, ArticleBlocks>();

export function articleBlocks(article: ArticleSummary): ArticleBlocks {
  if (!article.body) return { state: 'ok', blocks: article.blocks };
  const key = article.body.url;
  const hit = bodies.get(key);
  if (hit) return hit;
  const loading: ArticleBlocks = { state: 'loading' };
  const body = article.body;
  queueMicrotask(() => {
    if (bodies.get(key) !== undefined) return;
    bodies.set(key, loading);
    fetchArticleBody(body).then(
      (blocks) => bodies.set(key, { state: 'ok', blocks }),
      (err) => bodies.set(key, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

/**
 * A plain link card's preview: the page's own title, description and image,
 * read through the unfurl function. A page that can't be read still draws,
 * from its address alone.
 */
export type LinkPreview = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ok'; meta: LinkMeta };

const links = new SvelteMap<string, LinkPreview>();

export function seedLink(url: string, meta: LinkMeta) {
  links.set(url, { state: 'ok', meta });
}

/** What's known of a link already, without fetching. */
export function peekLink(url: string): LinkMeta | undefined {
  const hit = links.get(url);
  return hit?.state === 'ok' ? hit.meta : undefined;
}

export function linkPreview(url: string): LinkPreview {
  const hit = links.get(url);
  if (hit) return hit;
  const loading: LinkPreview = { state: 'loading' };
  queueMicrotask(() => {
    if (links.get(url) !== undefined) return;
    links.set(url, loading);
    fetchLinkMeta(url).then(
      (meta) => links.set(url, { state: 'ok', meta }),
      (err) => links.set(url, { state: 'error', message: err instanceof Error ? err.message : String(err) }),
    );
  });
  return loading;
}

class NeedsSkyreader extends Error {}

async function load(uri: string): Promise<View> {
  const space = parseSpaceRecordUri(uri);
  if (space) {
    const state = auth.current;
    if (state.status !== 'signedIn' || !state.skyreader) throw new NeedsSkyreader('Connect Skyreader to show this');
    if (space.authority !== state.did) throw new Error('This is in someone else’s private space');
    if (space.collection === SKYREADER_SAVED) {
      const rec = await getSpaceRecord<SavedValue>(state.session, uri);
      return { type: 'save', save: rec.value };
    }
    if (space.collection === MARGIN_NOTE) {
      const rec = await getSpaceRecord<MarginNoteValue>(state.session, uri);
      return { type: 'highlight', note: rec.value };
    }
    const rec = await getSpaceRecord<Record<string, unknown>>(state.session, uri);
    return { type: 'record', collection: space.collection, value: rec.value };
  }

  const at = parseAtUri(uri);
  if (!at) throw new Error('Unrecognized address');
  switch (at.collection) {
    case BSKY_POST: {
      const post = await getPost(at.repo.startsWith('did:') ? uri : await canonicalPostUri(uri));
      if (!post) throw new Error('Post not found (deleted?)');
      return { type: 'post', post };
    }
    case BSKY_PROFILE:
      return { type: 'profile', profile: await getProfile(at.repo) };
    case SEMBLE_CARD: {
      const rec = await getPublicRecord<SembleCardValue>(uri);
      return { type: 'card', card: summarizeCard(rec) };
    }
    case BOOKMARK:
      return { type: 'bookmark', bookmark: await getBookmark(uri) };
    case SEMBLE_COLLECTION: {
      const rec = await getPublicRecord<SembleCollectionValue>(uri);
      return { type: 'collection', name: rec.value.name ?? 'Untitled collection', description: rec.value.description };
    }
    case CALENDAR_EVENT: {
      const rec = await getPublicRecord<EventValue>(uri);
      return { type: 'event', event: { ...summarizeEvent(rec), uri } };
    }
    case STANDARD_DOCUMENT:
    case WHTWND_ENTRY:
      return { type: 'article', article: await getArticle(uri) };
    case BOOKHIVE_BOOK: {
      const rec = await getPublicRecord<BookValue>(uri);
      // The cover is a blob on the same PDS; a card without it still draws.
      const pds = await resolvePds(parseAtUri(rec.uri)?.repo ?? at.repo).catch(() => undefined);
      return { type: 'book', book: summarizeBook(rec, pds) };
    }
    case POPFEED_REVIEW: {
      const [rec, pds] = await Promise.all([getPublicRecord<PopfeedReviewValue>(uri), pdsOf(at.repo)]);
      return { type: 'popfeed', work: summarizeReview(rec, pds) };
    }
    case POPFEED_LIST_ITEM: {
      const [rec, pds] = await Promise.all([getPublicRecord<PopfeedListItemValue>(uri), pdsOf(at.repo)]);
      return { type: 'popfeed', work: summarizeListItem(rec, pds) };
    }
    case POPFEED_LIST: {
      const rec = await getPublicRecord<PopfeedListValue>(uri);
      return { type: 'popfeedList', list: summarizeList(rec) };
    }
    case SKYBOARD_BOARD:
      return { type: 'skyboardBoard', board: summarizeBoard(await getPublicRecord(uri)) };
    case SKYBOARD_TASK:
      return { type: 'skyboard', task: await readTask(uri) };
    case LICHEN_WIKI:
      return { type: 'lichenWiki', wiki: await getWiki(uri) };
    case LICHEN_NOTE:
      return { type: 'article', article: await getNote(uri) };
    default: {
      if (TANGLED_COLLECTIONS.includes(at.collection)) {
        const item = summarizeTangled(at.collection, await getPublicRecord(uri));
        if (item) return { type: 'tangled', item };
      }
      if (MARGIN_QUOTES.includes(at.collection)) {
        const rec = await getPublicRecord<MarginNoteValue>(uri);
        return { type: 'highlight', note: rec.value };
      }
      const rec = await getPublicRecord(uri);
      return { type: 'record', collection: at.collection, value: rec.value };
    }
  }
}

/** A repo's PDS, for poster blobs; without it a card falls back to the record's poster address. */
function pdsOf(repo: string): Promise<string | undefined> {
  return repo.startsWith('did:') ? resolvePds(repo).catch(() => undefined) : Promise.resolve(undefined);
}
