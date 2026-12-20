/**
 * Skyreader's private data, which lives in atproto Spaces on your PDS: the
 * saved-space (one app.skyreader.feed.saved per save) and the highlights-space
 * (one at.margin.note per highlight). Read through your own session, with the
 * `space:` grants asked for at sign-in.
 */

import type { OAuthSession } from '@atproto/oauth-client-browser';
import { parseSpaceRecordUri, spaceRecordUri, spaceRef } from '../atproto/uri';
import {
  MARGIN_NOTE,
  SKYREADER_FILE,
  SKYREADER_HIGHLIGHT_META,
  SKYREADER_HIGHLIGHTS_SPACE,
  SKYREADER_SAVED,
  SKYREADER_SAVED_SPACE,
  SKYREADER_SNAPSHOT,
  SKYREADER_SPACE_KEY,
} from '../nsid';

export interface SavedValue {
  url?: string;
  title?: string;
  author?: string;
  description?: string;
  image?: string;
  domain?: string;
  contentType?: string;
  wordCount?: number;
  publishedAt?: string;
  savedAt: string;
}

/** One capture of a save's text. The body is reader HTML, fetched with com.atproto.space.getBlob. */
export interface SnapshotValue {
  save: string;
  capturedAt: string;
  url?: string;
  size?: number;
  body?: { ref?: { $link?: string }; mimeType?: string; size?: number };
}

/** A save's PDF or EPUB as Skyreader kept it. Its record key is the save's. */
export interface FileValue {
  save: string;
  savedAt?: string;
  title?: string;
  url?: string;
  filename?: string;
  size?: number;
  body?: { ref?: { $link?: string }; mimeType?: string; size?: number };
}

/** The file types Skyreader keeps, which are the only ones Canvas will turn into a viewable blob. */
export const FILE_TYPES = ['application/pdf', 'application/epub+zip'] as const;
export type FileType = (typeof FILE_TYPES)[number];

export function fileType(file: FileValue): FileType | null {
  const t = file.body?.mimeType;
  return FILE_TYPES.find((f) => f === t) ?? null;
}

export interface MarginNoteValue {
  target?: {
    source?: string;
    title?: string;
    selector?: { type?: string; exact?: string } | { type?: string; exact?: string }[];
  };
  body?: { value?: string } | string;
  tags?: string[];
  createdAt?: string;
}

export interface SpaceItem<T> {
  uri: string;
  rkey: string;
  value: T;
}

export class SpacesError extends Error {
  constructor(
    message: string,
    readonly code: 'unsupported' | 'forbidden' | 'missing' | 'other',
  ) {
    super(message);
  }
}

async function spaceGet<T>(session: OAuthSession, method: string, params: URLSearchParams): Promise<T> {
  const res = await session.fetchHandler(`/xrpc/${method}?${params}`, { method: 'GET' });
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  const detail = body.message ?? body.error ?? `HTTP ${res.status}`;
  if (res.status === 501 || body.error === 'MethodNotImplemented')
    throw new SpacesError('Your PDS does not support atproto Spaces yet.', 'unsupported');
  if (res.status === 401 || res.status === 403 || body.error === 'InsufficientScope')
    throw new SpacesError(`Skyreader Canvas isn't allowed to read this space (${detail}).`, 'forbidden');
  if (body.error === 'SpaceNotFound' || body.error === 'RecordNotFound' || res.status === 404)
    throw new SpacesError(detail, 'missing');
  throw new SpacesError(detail, 'other');
}

async function listAll<T>(
  session: OAuthSession,
  spaceType: string,
  collection: string,
  maxPages = 20,
): Promise<SpaceItem<T>[]> {
  const space = spaceRef(session.did, spaceType, SKYREADER_SPACE_KEY);
  const out: SpaceItem<T>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ space, repo: session.did, collection, limit: '100' });
    if (cursor) params.set('cursor', cursor);
    let body: { records: { collection?: string; rkey: string; value?: T }[]; cursor?: string };
    try {
      body = await spaceGet(session, 'com.atproto.space.listRecords', params);
    } catch (err) {
      // A reader who never turned the space on simply has nothing in it.
      if (err instanceof SpacesError && err.code === 'missing') return out;
      throw err;
    }
    for (const r of body.records) {
      if (!r.value) continue;
      out.push({ uri: spaceRecordUri(space, session.did, collection, r.rkey), rkey: r.rkey, value: r.value });
    }
    if (!body.cursor || body.records.length === 0) break;
    cursor = body.cursor;
  }
  return out;
}

export async function listSaves(session: OAuthSession): Promise<SpaceItem<SavedValue>[]> {
  const saves = await listAll<SavedValue>(session, SKYREADER_SAVED_SPACE, SKYREADER_SAVED);
  return saves.sort((a, b) => (b.value.savedAt ?? '').localeCompare(a.value.savedAt ?? ''));
}

export async function listHighlights(session: OAuthSession): Promise<SpaceItem<MarginNoteValue>[]> {
  const notes = await listAll<MarginNoteValue>(session, SKYREADER_HIGHLIGHTS_SPACE, MARGIN_NOTE);
  return notes.sort((a, b) => (b.value.createdAt ?? '').localeCompare(a.value.createdAt ?? ''));
}

/**
 * Skyreader's sidecar for a highlight (`app.skyreader.highlight.meta`, same key
 * as its note): which highlight it is in Skyreader, and the public Margin note
 * it was published as, if any. Only the fields Canvas reads.
 */
export interface HighlightMetaValue {
  highlightId?: string;
  marginUri?: string;
  marginRkey?: string;
  [key: string]: unknown;
}

/** Every highlight's sidecar, by its key. */
export async function listHighlightMeta(session: OAuthSession): Promise<Record<string, HighlightMetaValue>> {
  const metas = await listAll<HighlightMetaValue>(session, SKYREADER_HIGHLIGHTS_SPACE, SKYREADER_HIGHLIGHT_META);
  return Object.fromEntries(metas.map((m) => [m.rkey, m.value]));
}

/** One record by its at:space URI, for drawing a node. Only spaces you own are readable this way. */
export async function getSpaceRecord<T>(session: OAuthSession, uri: string): Promise<SpaceItem<T>> {
  const p = parseSpaceRecordUri(uri);
  if (!p) throw new Error('Not a space record address');
  const params = new URLSearchParams({ space: p.space, repo: p.repo, collection: p.collection, rkey: p.rkey });
  const body = await spaceGet<{ value: T }>(session, 'com.atproto.space.getRecord', params);
  return { uri, rkey: p.rkey, value: body.value };
}

/** A listing older than this is redone when a save isn't in it: Skyreader may have written it since. */
const INDEX_FRESH_MS = 60_000;

/**
 * One record per save from a collection in the saved-space, by the save's
 * record key. Listed once per account and session, and shared by every card;
 * a failed listing is forgotten so the next card tries again.
 */
class SaveIndex<T> {
  private entry: { did: string; at: number; index: Promise<Map<string, T>> } | null = null;

  constructor(
    private readonly collection: string,
    private readonly maxPages: number,
    private readonly build: (items: SpaceItem<T>[]) => Map<string, T>,
  ) {}

  /** Drop the listing, so the next card lists again (Retry does this). */
  forget() {
    this.entry = null;
  }

  private list(session: OAuthSession): Promise<Map<string, T>> {
    if (this.entry?.did === session.did) return this.entry.index;
    const index = listAll<T>(session, SKYREADER_SAVED_SPACE, this.collection, this.maxPages).then(this.build);
    const entry = { did: session.did, at: Date.now(), index };
    this.entry = entry;
    index.catch(() => {
      if (this.entry === entry) this.entry = null;
    });
    return index;
  }

  async get(session: OAuthSession, rkey: string): Promise<T | undefined> {
    const index = this.list(session);
    const hit = (await index).get(rkey);
    if (hit) return hit;
    // Not in the listing: use a newer one if another card already listed again, or list again if it's old.
    if (this.entry?.index === index && Date.now() - this.entry.at > INDEX_FRESH_MS) this.forget();
    if (this.entry?.index !== index) return (await this.list(session)).get(rkey);
    return undefined;
  }
}

/**
 * The latest capture of each save. A save keeps at most two captures in the
 * space (its first and its latest), and older saves past Skyreader's 100 MB cap
 * have none. Up to 50,000 captures: 100 MB of text, two captures a save at most.
 */
const snapshots = new SaveIndex<SnapshotValue>(SKYREADER_SNAPSHOT, 500, (items) => {
  const latest = new Map<string, SnapshotValue>();
  for (const { value } of items) {
    if (!value.save || !value.body?.ref?.$link) continue;
    const seen = latest.get(value.save);
    if (!seen || (value.capturedAt ?? '') > (seen.capturedAt ?? '')) latest.set(value.save, value);
  }
  return latest;
});

/** Each save's PDF or EPUB: one record per save, under the save's own key. The space holds 250 MB of files. */
const files = new SaveIndex<FileValue>(SKYREADER_FILE, 50, (items) => {
  const bySave = new Map<string, FileValue>();
  for (const { rkey, value } of items) if (value.body?.ref?.$link && fileType(value)) bySave.set(value.save || rkey, value);
  return bySave;
});

/** Drop the listings of captures and files, so the next card lists them again. */
export function forgetSnapshots() {
  snapshots.forget();
  files.forget();
}

/** Bodies bigger than this aren't drawn on a card: a PDS takes 5 MB blobs by default. */
const MAX_TEXT_BYTES = 8 * 1024 * 1024;

/**
 * A save's article text as Skyreader captured it (reader HTML, untrusted: render
 * it through `readerFragment`), or null when the space holds no capture of it.
 */
export async function getSaveText(session: OAuthSession, saveUri: string): Promise<string | null> {
  const p = parseSpaceRecordUri(saveUri);
  if (!p) throw new Error('Not a space record address');
  const snapshot = await snapshots.get(session, p.rkey);
  const cid = snapshot?.body?.ref?.$link;
  if (!snapshot || !cid) return null;
  if ((snapshot.size ?? snapshot.body?.size ?? 0) > MAX_TEXT_BYTES) return null;
  const params = new URLSearchParams({ space: p.space, repo: p.repo, cid });
  const res = await session.fetchHandler(`/xrpc/com.atproto.space.getBlob?${params}`, { method: 'GET' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new SpacesError(body.message ?? body.error ?? `HTTP ${res.status}`, res.status === 404 ? 'missing' : 'other');
  }
  return res.text();
}

/**
 * A save's PDF or EPUB record, or null when Skyreader keeps none for it (a web
 * article, a reader who turned files off, or a file past the space's cap).
 */
export async function getSaveFile(session: OAuthSession, saveUri: string): Promise<FileValue | null> {
  const p = parseSpaceRecordUri(saveUri);
  if (!p) throw new Error('Not a space record address');
  return (await files.get(session, p.rkey)) ?? null;
}

/**
 * The file's bytes, typed by what the record says it is (only a PDF or an
 * EPUB), never by what the server sends back, so a blob URL made from it can't
 * be anything a browser would run.
 */
export async function getSaveFileBlob(session: OAuthSession, saveUri: string, file: FileValue): Promise<Blob> {
  const p = parseSpaceRecordUri(saveUri);
  const cid = file.body?.ref?.$link;
  const type = fileType(file);
  if (!p || !cid || !type) throw new Error('No file to fetch');
  const params = new URLSearchParams({ space: p.space, repo: p.repo, cid });
  const res = await session.fetchHandler(`/xrpc/com.atproto.space.getBlob?${params}`, { method: 'GET' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new SpacesError(body.message ?? body.error ?? `HTTP ${res.status}`, res.status === 404 ? 'missing' : 'other');
  }
  return new Blob([await res.arrayBuffer()], { type });
}

/** "2.4 MB", "180 KB": a file's size for a card. */
export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A name to download the file as: its uploaded name, else the save's title, with the right extension. */
export function fileName(file: FileValue, title?: string): string {
  const ext = fileType(file) === 'application/epub+zip' ? '.epub' : '.pdf';
  const base = (file.filename || title || file.title || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
}

/** The quoted passage of a Margin note, whichever selector shape it carries. */
export function highlightPassage(note: MarginNoteValue): string {
  const sel = note.target?.selector;
  const list = Array.isArray(sel) ? sel : sel ? [sel] : [];
  return list.find((s) => s.exact)?.exact ?? '';
}

export function highlightComment(note: MarginNoteValue): string {
  if (typeof note.body === 'string') return note.body;
  return note.body?.value ?? '';
}
