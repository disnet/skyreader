/**
 * Making a highlight in a Skyreader save: one `at.margin.note` written into
 * your private highlights-space, the same record Skyreader writes for its own
 * highlights (`highlightToNoteRecord` in the backend's
 * services/spaces/highlight-records.ts). Skyreader's sync reads a note it
 * didn't write back in as a highlight on your save of that page, so a
 * highlight made here shows up in Skyreader on its next pass. No sidecar
 * (`app.skyreader.highlight.meta`): that's Skyreader's to keep.
 */

import { TID } from '@atproto/common-web';
import { spaceRecordUri, spaceRef } from '../atproto/uri';
import { atUri } from '../atproto/uri';
import { XrpcError, xrpcPost, type FetchSession } from '../atproto/xrpc';
import { MARGIN_NOTE, SKYREADER_HIGHLIGHTS_SPACE, SKYREADER_SPACE_KEY } from '../nsid';
import type { TextQuoteSelector } from '../../../../shared/reader/textSelector';
import type { MarginNoteValue } from './skyreader';

/**
 * Who wrote the note. Skyreader looks for this name on a public note to know
 * it's a copy of a highlight it already has (planMarginHighlightLinks in the
 * frontend's utils/marginHighlightImport.ts), so keep the two in step.
 */
export const CANVAS_GENERATOR = { name: 'Skyreader Canvas', homepage: 'https://canvas.skyreader.app' };

/** `target.title`'s cap in Margin's lexicon, in bytes. */
const MAX_TITLE_BYTES = 500;

export interface NewHighlight {
  /** The page the save is of. Skyreader files the highlight under your save of it. */
  url: string;
  title?: string;
  selector: TextQuoteSelector;
  note?: string;
  createdAt: Date;
}

/** The longest prefix of `text` that fits `max` bytes of UTF-8, cut between code points. */
function utf8Prefix(text: string, max: number): string {
  const enc = new TextEncoder();
  if (enc.encode(text).length <= max) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const n = enc.encode(ch).length;
    if (bytes + n > max) break;
    out += ch;
    bytes += n;
  }
  return out;
}

export function isWebUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** The note for a new highlight, shaped as Skyreader shapes its own. */
export function highlightNoteRecord(h: NewHighlight): MarginNoteValue {
  const note = h.note?.trim() ?? '';
  const title = h.title ? utf8Prefix(h.title.trim(), MAX_TITLE_BYTES).trim() : '';
  const { exact, prefix, suffix } = h.selector;
  const record = {
    $type: MARGIN_NOTE,
    motivation: note ? 'commenting' : 'highlighting',
    target: {
      source: h.url,
      ...(title ? { title } : {}),
      selector: {
        type: 'TextQuoteSelector',
        exact,
        ...(prefix ? { prefix } : {}),
        ...(suffix ? { suffix } : {}),
      },
    },
    ...(note ? { body: { value: note, format: 'text/plain' } } : {}),
    generator: CANVAS_GENERATOR,
    createdAt: h.createdAt.toISOString(),
  };
  return record;
}

export class HighlightWriteError extends Error {}

/**
 * Write the note: a new one under a fresh TID (Skyreader only reads back notes
 * keyed by one), or over an existing one's key. Returns its address.
 */
export async function writeHighlight(
  session: FetchSession,
  did: string,
  record: MarginNoteValue,
  rkey: string = TID.nextStr(),
): Promise<{ uri: string; rkey: string }> {
  const space = spaceRef(did, SKYREADER_HIGHLIGHTS_SPACE, SKYREADER_SPACE_KEY);
  try {
    await xrpcPost(session, 'com.atproto.space.putRecord', { space, repo: did, collection: MARGIN_NOTE, rkey, record });
  } catch (err) {
    if (err instanceof XrpcError && (err.error === 'SpaceNotFound' || err.error === 'SpaceDeleted')) {
      throw new HighlightWriteError(
        'Your Skyreader highlights aren’t kept in your private space yet. Sign in to Skyreader once, then try again.',
      );
    }
    throw err;
  }
  return { uri: spaceRecordUri(space, did, MARGIN_NOTE, rkey), rkey };
}

/**
 * A highlight's note with its note set to `note` (none when empty): the body
 * and the motivation that goes with it change, and everything else, Skyreader's
 * tags and generator included, stays as it was.
 */
export function withNote<T extends MarginNoteValue>(record: T, note: string): T {
  const text = note.trim();
  const next: Record<string, unknown> = { ...(record as Record<string, unknown>) };
  if (text) next.body = { value: text, format: 'text/plain' };
  else delete next.body;
  const motivation = (record as Record<string, unknown>).motivation;
  if (motivation === undefined || motivation === 'highlighting' || motivation === 'commenting') {
    next.motivation = text ? 'commenting' : 'highlighting';
  }
  return next as T;
}

/**
 * Make a highlight public: a copy of its note in your public repo, under the
 * same record key, so Skyreader can tell which highlight it copies. Written by
 * Canvas, whatever wrote the private one. Returns its address and what was written.
 */
export async function publishHighlight(
  session: FetchSession,
  did: string,
  record: MarginNoteValue,
  rkey: string,
): Promise<{ uri: string; record: MarginNoteValue }> {
  const copy = publicNoteRecord(record);
  await xrpcPost(session, 'com.atproto.repo.putRecord', { repo: did, collection: MARGIN_NOTE, rkey, record: copy });
  return { uri: atUri(did, MARGIN_NOTE, rkey), record: copy };
}

/**
 * The public copy of a private note: only the passage, the note on it and when
 * it was made, as Skyreader publishes one (`buildMarginNoteRecord` in the
 * backend's routes/integrations.ts). Tags, and anything else kept on the
 * private note, stay private.
 */
export function publicNoteRecord(record: MarginNoteValue): MarginNoteValue {
  const r = record as Record<string, unknown>;
  const out: Record<string, unknown> = { $type: MARGIN_NOTE };
  for (const key of ['motivation', 'target', 'body', 'createdAt']) if (r[key] !== undefined) out[key] = r[key];
  out.generator = CANVAS_GENERATOR;
  return out as MarginNoteValue;
}

/** Take a highlight's public copy down. */
export async function unpublishHighlight(session: FetchSession, did: string, rkey: string): Promise<void> {
  await xrpcPost(session, 'com.atproto.repo.deleteRecord', { repo: did, collection: MARGIN_NOTE, rkey });
}

/**
 * Skyreader's sidecar for a highlight (`app.skyreader.highlight.meta`), saying
 * which public note it was published as, or that it's private again. The
 * fields Skyreader keeps there when it publishes one itself.
 */
export function withMarginLink<T extends Record<string, unknown>>(
  meta: T,
  link: { uri: string; rkey: string; note: string } | null,
): T {
  const next: Record<string, unknown> = { ...meta };
  delete next.marginUri;
  delete next.marginRkey;
  delete next.marginNote;
  if (link) Object.assign(next, { marginUri: link.uri, marginRkey: link.rkey, marginNote: link.note });
  return next as T;
}
