/**
 * A highlight as records in the reader's private highlights space: the
 * highlight itself as a plain `at.margin.note` (Margin's W3C Web Annotation
 * lexicon, so any app that reads Margin notes can read it), and what only
 * Skyreader needs (which item it hangs on, the review deck's state, pins) in a
 * sidecar `app.skyreader.highlight.meta` record under the same record key. See
 * docs/plans/SPACES_HIGHLIGHTS.md.
 *
 * Pure: no Env, no D1. The sync (highlights-sync.ts) decides what to write.
 */

import { canonicalJson } from '../archive/records';
import { sha256Hex } from '../../utils/sha256';
import { HIGHLIGHT_META_COLLECTION, MARGIN_NOTE_COLLECTION } from './refs';

/** A highlight as D1 holds it: one element of a `highlights` label's props array (opaque JSON). */
export type StoredHighlight = { [key: string]: unknown } & { id: string };

export interface TextQuoteSelector {
  type: 'TextQuoteSelector';
  exact: string;
  prefix?: string;
  suffix?: string;
}

const GENERATOR = { name: 'Skyreader', homepage: 'https://skyreader.app' };

/** Margin's caps (at.margin.note revision 4): at most 10 tags, each up to 64 bytes / 32 graphemes. */
const MAX_NOTE_TAGS = 10;
const MAX_TAG_BYTES = 64;
const MAX_TAG_GRAPHEMES = 32;
/** `target.title`'s maxLength. */
const MAX_TITLE_LENGTH = 500;

/** The longest prefix of `text` that fits `maxBytes` of UTF-8, cut between code points. */
function utf8Prefix(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return text;
  let out = '';
  let bytes = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (bytes + size > maxBytes) break;
    out += char;
    bytes += size;
  }
  return out;
}

const STRICT_TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
const S32 = '234567abcdefghijklmnopqrstuvwxyz';

/** Ids minted from another record's key: Margin's public import, and this space's own. */
const IMPORT_ID = /^(?:margin|space):(.+)$/;

/** The id a highlight imported from the space gets: derived from its key, so every device agrees. */
export function spaceImportId(rkey: string): string {
  return `space:${rkey}`;
}

function encodeTid(value: bigint): string {
  let tid = '';
  for (let shift = 60n; shift >= 0n; shift -= 5n) tid += S32[Number((value >> shift) & 31n)];
  return tid;
}

/**
 * A highlight's record key. Margin's lexicon says `key: tid`, and Skyreader's
 * ids aren't TIDs (base36 time and a random suffix), so the key is a TID derived
 * from the highlight: its creation time in milliseconds, with the microseconds
 * and the clock id taken from a hash of its id. Every device and every pass
 * derives the same key, so nothing has to store it, and a key sorts by when the
 * highlight was made. A highlight imported from a record (`margin:<rkey>`,
 * `space:<rkey>`) keeps that record's key.
 */
export async function highlightSpaceRkey(highlight: {
  id: string;
  createdAt?: unknown;
}): Promise<string> {
  const imported = IMPORT_ID.exec(highlight.id);
  if (imported && STRICT_TID.test(imported[1])) return imported[1];
  const hash = await sha256Hex(new TextEncoder().encode(JSON.stringify(highlight.id)));
  const h = BigInt('0x' + hash.slice(0, 16));
  const createdAt = highlight.createdAt;
  const millis =
    typeof createdAt === 'number' && Number.isSafeInteger(createdAt) && createdAt >= 0
      ? BigInt(createdAt)
      : null;
  // 53 bits of microseconds; a highlight with no usable time gets a hashed one.
  const micros =
    millis !== null && millis * 1000n < 1n << 53n
      ? millis * 1000n + (h % 1000n)
      : (h >> 11n) & ((1n << 53n) - 1n);
  // The clock id from bits the microseconds didn't use, so the two together
  // spread a shared millisecond over about a million keys.
  return encodeTid((micros << 10n) | ((h >> 20n) & 1023n));
}

function isPlainSelector(value: unknown): value is TextQuoteSelector {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const selector = value as Record<string, unknown>;
  if (selector.type !== 'TextQuoteSelector' || typeof selector.exact !== 'string') return false;
  if (!selector.exact) return false;
  return Object.entries(selector).every(
    ([key, item]) =>
      ['type', 'exact', 'prefix', 'suffix'].includes(key) &&
      typeof item === 'string' &&
      item.isWellFormed()
  );
}

function isMillis(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value < 253402300800000
  );
}

function isWebUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.isWellFormed()) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** The web page a highlight is on, from the highlight itself, else from what D1 knows of its item. */
export function highlightSourceUrl(
  highlight: StoredHighlight,
  itemUrl: string | null | undefined
): string | null {
  if (isWebUrl(highlight.sourceUrl)) return highlight.sourceUrl;
  if (isWebUrl(itemUrl)) return itemUrl;
  return null;
}

function graphemes(text: string): number {
  return [...new Intl.Segmenter().segment(text)].length;
}

/** The tags Margin's note can carry: the first ten that fit its per-tag cap. */
export function noteTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .filter(
      (tag): tag is string =>
        typeof tag === 'string' &&
        tag.length > 0 &&
        tag.isWellFormed() &&
        new TextEncoder().encode(tag).length <= MAX_TAG_BYTES &&
        graphemes(tag) <= MAX_TAG_GRAPHEMES
    )
    .slice(0, MAX_NOTE_TAGS);
}

function noteText(highlight: StoredHighlight): string {
  return typeof highlight.note === 'string' ? highlight.note.trim() : '';
}

/**
 * The `at.margin.note` for a highlight on `sourceUrl`, or null when the
 * highlight can't be one (no passage, no creation time, no web page: those stay
 * out of the space, see "Not mirrored" in the plan). Same shape Skyreader writes
 * to the public repo when a reader publishes a highlight (`buildMarginNoteRecord`
 * in routes/integrations.ts), so a private note and a public one read alike.
 */
export function highlightToNoteRecord(
  highlight: StoredHighlight,
  sourceUrl: string | null
): Record<string, unknown> | null {
  if (!sourceUrl || !isPlainSelector(highlight.selector) || !isMillis(highlight.createdAt)) {
    return null;
  }
  const selector = highlight.selector;
  const note = noteText(highlight);
  if (!note.isWellFormed()) return null;
  const title =
    typeof highlight.sourceTitle === 'string' && highlight.sourceTitle.isWellFormed()
      ? utf8Prefix(highlight.sourceTitle.trim(), MAX_TITLE_LENGTH).trim()
      : '';
  const tags = noteTags(highlight.tags);
  return {
    $type: MARGIN_NOTE_COLLECTION,
    motivation: note ? 'commenting' : 'highlighting',
    target: {
      source: sourceUrl,
      ...(title ? { title } : {}),
      selector: {
        type: 'TextQuoteSelector',
        exact: selector.exact,
        ...(selector.prefix ? { prefix: selector.prefix } : {}),
        ...(selector.suffix ? { suffix: selector.suffix } : {}),
      },
    },
    ...(note ? { body: { value: note, format: 'text/plain' } } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    generator: GENERATOR,
    createdAt: new Date(highlight.createdAt).toISOString(),
  };
}

// The sidecar's typed fields. Anything else a highlight carries (bar what the
// note holds) rides in `extra`, canonical JSON, so a field the frontend adds
// later reaches the space without a change here.
const META_DATETIMES = ['pinnedAt', 'lastReviewedAt'] as const;
const META_STRINGS = [
  'passage',
  'reviewIntent',
  'sourceUrl',
  'sourceTitle',
  'marginUri',
  'marginRkey',
  'marginNote',
] as const;
/** On the note, so neither typed nor in extra. `tags` is both (the note can't hold them all). */
const NOTE_FIELDS = new Set(['id', 'selector', 'note', 'createdAt']);
const META_RECORD_KEYS = new Set<string>([
  '$type',
  'highlightId',
  'subject',
  'tags',
  'rereadAt',
  'extra',
  ...META_DATETIMES,
  ...META_STRINGS,
]);

export interface HighlightSubject {
  itemKey: string;
  itemType: string;
}

/** The sidecar for a highlight: what only Skyreader needs, keyed like its note. */
export function highlightToMetaRecord(
  highlight: StoredHighlight,
  subject: HighlightSubject
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    $type: HIGHLIGHT_META_COLLECTION,
    highlightId: highlight.id,
    subject: { itemKey: subject.itemKey, itemType: subject.itemType },
  };
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(highlight)) {
    if (NOTE_FIELDS.has(key) || value === undefined) continue;
    if ((META_DATETIMES as readonly string[]).includes(key) && isMillis(value)) {
      record[key] = new Date(value).toISOString();
    } else if (
      (META_STRINGS as readonly string[]).includes(key) &&
      typeof value === 'string' &&
      value.isWellFormed()
    ) {
      record[key] = value;
    } else if (
      key === 'rereadAt' &&
      Array.isArray(value) &&
      value.length > 0 &&
      value.every(isMillis)
    ) {
      record.rereadAt = value.map((at) => new Date(at).toISOString());
    } else if (
      key === 'tags' &&
      Array.isArray(value) &&
      value.every((tag) => typeof tag === 'string' && tag.isWellFormed())
    ) {
      record.tags = [...value];
    } else {
      extra[key] = value;
    }
  }
  if (Object.keys(extra).length > 0) record.extra = canonicalJson(extra);
  return record;
}

/** The selector a note's target names, when it's a text quote. */
function noteSelector(record: Record<string, unknown>): TextQuoteSelector | null {
  const target = record.target as Record<string, unknown> | undefined;
  const selector = target?.selector as Record<string, unknown> | undefined;
  if (!selector || selector.type !== 'TextQuoteSelector') return null;
  if (typeof selector.exact !== 'string' || !selector.exact) return null;
  return {
    type: 'TextQuoteSelector',
    exact: selector.exact,
    ...(typeof selector.prefix === 'string' && selector.prefix ? { prefix: selector.prefix } : {}),
    ...(typeof selector.suffix === 'string' && selector.suffix ? { suffix: selector.suffix } : {}),
  };
}

function bodyText(record: Record<string, unknown>): string {
  const body = record.body as Record<string, unknown> | undefined;
  return typeof body?.value === 'string' ? body.value.trim() : '';
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/**
 * A note another app edited, onto the highlight it is: the passage, the note
 * and the tags. Everything else (review state, pins, the item) is Skyreader's,
 * and stays. Null when the record isn't a passage note any more.
 */
export function applyNoteEdit(
  highlight: StoredHighlight,
  record: Record<string, unknown>
): StoredHighlight | null {
  const selector = noteSelector(record);
  if (!selector) return null;
  const next: StoredHighlight = { ...highlight };
  const current = isPlainSelector(highlight.selector) ? highlight.selector : null;
  const moved =
    !current ||
    current.exact !== selector.exact ||
    (current.prefix ?? '') !== (selector.prefix ?? '') ||
    (current.suffix ?? '') !== (selector.suffix ?? '');
  if (moved) {
    next.selector = selector;
    // The passage with its line breaks was the old quote's (as a re-bound here drops it).
    delete next.passage;
  }
  const note = bodyText(record);
  if (note) next.note = note;
  else delete next.note;
  // Tags: only when the note's differ from what Skyreader would have written,
  // so the tags the note couldn't hold (past ten) survive an edit elsewhere.
  const tags = stringList(record.tags);
  if (!sameList(tags, noteTags(highlight.tags))) {
    if (tags.length > 0) next.tags = tags;
    else delete next.tags;
  }
  return next;
}

/**
 * A sidecar another app edited, onto the highlight: everything Skyreader-only
 * comes from the sidecar; the passage, note and creation time stay. Null when
 * the record isn't one this module wrote the shape of.
 */
export function applyMetaEdit(
  highlight: StoredHighlight,
  record: Record<string, unknown>
): StoredHighlight | null {
  if (record.highlightId !== highlight.id) return null;
  if (Object.keys(record).some((key) => !META_RECORD_KEYS.has(key))) return null;
  const next: StoredHighlight = { id: highlight.id };
  for (const key of NOTE_FIELDS) {
    if (key !== 'id' && highlight[key] !== undefined) next[key] = highlight[key];
  }
  for (const key of META_DATETIMES) {
    if (typeof record[key] === 'string') {
      const at = Date.parse(record[key] as string);
      if (Number.isFinite(at)) next[key] = at;
    }
  }
  for (const key of META_STRINGS) {
    if (typeof record[key] === 'string') next[key] = record[key];
  }
  const reread = stringList(record.rereadAt)
    .map((at) => Date.parse(at))
    .filter(Number.isFinite);
  if (reread.length > 0) next.rereadAt = reread;
  const tags = stringList(record.tags);
  if (tags.length > 0) next.tags = tags;
  if (typeof record.extra === 'string') {
    try {
      const extra = JSON.parse(record.extra) as unknown;
      if (typeof extra === 'object' && extra !== null && !Array.isArray(extra)) {
        for (const [key, value] of Object.entries(extra)) {
          if (!NOTE_FIELDS.has(key) && !Object.hasOwn(next, key)) {
            Object.defineProperty(next, key, {
              value,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          }
        }
      }
    } catch {
      return null;
    }
  }
  return next;
}

/**
 * A highlight another app wrote into the space: the note, read as a new
 * highlight on its page. Null when it isn't a passage note on a web page
 * (a bookmark, a reply, a note on something that isn't a URL).
 */
export function highlightFromNoteRecord(
  rkey: string,
  record: Record<string, unknown>
): StoredHighlight | null {
  if (record.$type !== MARGIN_NOTE_COLLECTION) return null;
  // Its id must name the same key again (highlightSpaceRkey), or the next pass
  // would take the note for one deleted here and remove it.
  if (!STRICT_TID.test(rkey)) return null;
  const selector = noteSelector(record);
  const target = record.target as Record<string, unknown> | undefined;
  if (!selector || !isWebUrl(target?.source)) return null;
  const created = typeof record.createdAt === 'string' ? Date.parse(record.createdAt) : NaN;
  const note = bodyText(record);
  const tags = stringList(record.tags);
  const title = typeof target.title === 'string' ? target.title.trim() : '';
  const highlight: StoredHighlight = {
    id: spaceImportId(rkey),
    selector,
    createdAt: Number.isFinite(created) ? created : Date.now(),
    ...(note ? { note } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    sourceUrl: target.source,
    ...(title ? { sourceTitle: title } : {}),
  };
  // Only what maps back to a note: one that didn't would look deleted here on
  // the next pass, and its record would be removed.
  return highlightToNoteRecord(highlight, target.source) ? highlight : null;
}

export { STRICT_TID };
