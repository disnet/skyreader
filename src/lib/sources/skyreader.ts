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
