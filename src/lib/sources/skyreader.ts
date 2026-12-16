/**
 * Skyreader's private data, which lives in atproto Spaces on your PDS: the
 * saved-space (one app.skyreader.feed.saved per save) and the highlights-space
 * (one at.margin.note per highlight). Read through your own session, with the
 * `space:` grants asked for when you first open the Skyreader tab.
 */

import type { OAuthSession } from '@atproto/oauth-client-browser';
import { parseSpaceRecordUri, spaceRecordUri, spaceRef } from '../atproto/uri';
import {
  MARGIN_NOTE,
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
    throw new SpacesError(`epsilon isn't allowed to read this space (${detail}).`, 'forbidden');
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

/** One record by its at:space URI, for drawing a node. Only spaces you own are readable this way. */
export async function getSpaceRecord<T>(session: OAuthSession, uri: string): Promise<SpaceItem<T>> {
  const p = parseSpaceRecordUri(uri);
  if (!p) throw new Error('Not a space record address');
  const params = new URLSearchParams({ space: p.space, repo: p.repo, collection: p.collection, rkey: p.rkey });
  const body = await spaceGet<{ value: T }>(session, 'com.atproto.space.getRecord', params);
  return { uri, rkey: p.rkey, value: body.value };
}

/**
 * The latest capture of each save, by the save's record key. A save keeps at
 * most two captures in the space (its first and its latest), and older saves
 * past Skyreader's 100 MB cap have none. Listed once per account and session;
 * a failed listing is forgotten so the next card tries again.
 */
let snapshotIndex: { did: string; at: number; index: Promise<Map<string, SnapshotValue>> } | null = null;

/** Drop the listing, so the next card lists the captures again (Retry does this). */
export function forgetSnapshots() {
  snapshotIndex = null;
}

/** A listing older than this is redone when a save isn't in it: Skyreader may have captured it since. */
const SNAPSHOT_INDEX_FRESH_MS = 60_000;

function latestSnapshots(session: OAuthSession): Promise<Map<string, SnapshotValue>> {
  if (snapshotIndex?.did === session.did) return snapshotIndex.index;
  // Up to 50,000 captures: the space holds 100 MB of text, two captures a save at most.
  const index = listAll<SnapshotValue>(session, SKYREADER_SAVED_SPACE, SKYREADER_SNAPSHOT, 500).then((items) => {
    const latest = new Map<string, SnapshotValue>();
    for (const { value } of items) {
      if (!value.save || !value.body?.ref?.$link) continue;
      const seen = latest.get(value.save);
      if (!seen || (value.capturedAt ?? '') > (seen.capturedAt ?? '')) latest.set(value.save, value);
    }
    return latest;
  });
  const entry = { did: session.did, at: Date.now(), index };
  snapshotIndex = entry;
  index.catch(() => {
    if (snapshotIndex === entry) snapshotIndex = null;
  });
  return index;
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
  const index = latestSnapshots(session);
  let snapshot = (await index).get(p.rkey);
  if (!snapshot) {
    // Not in the listing: use a newer one if another card already listed again, or list again if it's old.
    if (snapshotIndex?.index === index && Date.now() - snapshotIndex.at > SNAPSHOT_INDEX_FRESH_MS) forgetSnapshots();
    if (snapshotIndex?.index !== index) snapshot = (await latestSnapshots(session)).get(p.rkey);
  }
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
