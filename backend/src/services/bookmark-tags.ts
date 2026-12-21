/**
 * Public bookmarks by tag — the reader's `community.lexicon.bookmarks.bookmark`
 * records carrying one tag, read and written as if they were a collection, so a
 * Shelf collection can be linked to them (services/shelf-link.ts).
 *
 * The community bookmark lexicon is shared: kipclip writes it (with tags), Margin
 * writes it for its saves (without), and any app may. A bookmark is
 * `{ subject: <url>, createdAt, tags? }` in the reader's own public repo. There's
 * no collection record, so "the collection" is the tag: a bookmark is in it while
 * its `tags` hold the tag, compared without case, as kipclip does.
 *
 * Membership record and item are the same record here, so a member's `linkUri`
 * and `itemUri` are both the bookmark's at-uri. Leaving the collection means
 * losing the tag, not losing the bookmark: removal takes the tag off, and deletes
 * the bookmark only when Skyreader made it and no other tag is left on it.
 *
 * Every edit to a record another app may also edit is a compare-and-swap on the
 * cid the listing saw, and keeps every field we don't know about.
 *
 * Reads are auth-free (the repo is public); writes use the reader's session and
 * need `repo:community.lexicon.bookmarks.bookmark` (BOOKMARK_SCOPES).
 */

import type { PDSClient } from './pds-client';
import {
  listAllRecordsPublic,
  sortByAddedAt,
  type BackedMember,
  type SkippedMember,
  type SnapshotResult,
} from './backing/read';
import { resolvePdsUrl } from '../utils/did-resolver';
import { normalizeArticleUrl } from '../utils/url-normalize';
import { parseAtUri } from '../utils/canonical-url';
import { generateTid } from '../utils/tid';

export const BOOKMARK_COLLECTION = 'community.lexicon.bookmarks.bookmark';
/** kipclip's own enrichment record: title, description, image, keyed by `subject`. */
export const KIPCLIP_ANNOTATION_COLLECTION = 'com.kipclip.annotation';
/** kipclip's limit on a tag (com.kipclip.tag `value`). */
export const MAX_TAG_LENGTH = 64;
/**
 * Pages of 100 the bookmark listing may read: 15,000 bookmarks. The listing is a
 * reconcile's whole fetch cost (it runs at most twice a reconcile, inside the
 * 1,000-subrequest cap). A repo past it lists short, and a short listing writes
 * nothing back (shelf-link.ts), so the link only brings bookmarks in.
 */
const BOOKMARK_MAX_PAGES = 150;
/** kipclip's annotations are only for titles: never worth more than this. */
const ANNOTATION_MAX_PAGES = 50;

/**
 * A tag as Skyreader keys it: trimmed, a leading `#` dropped, lowercased (tags
 * match without case), at most MAX_TAG_LENGTH. Null when nothing is left, or it
 * holds a control character. The Shelf link dialog checks a typed tag with a
 * mirror of this (frontend utils/bookmarkTag.ts): a change to one is a change to both.
 */
export function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const tag = raw.trim().replace(/^#+/, '').trim().toLowerCase();
  if (!tag || tag.length > MAX_TAG_LENGTH) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(tag)) return null;
  return tag;
}

/**
 * The stand-in for a collection uri: the reader's bookmark collection with the
 * tag as a fragment. Stored as the Shelf collection's `link_uri`, so it must be
 * one string per (reader, tag): the tag is normalized first.
 */
export function bookmarkTagLinkUri(did: string, tag: string): string {
  return `at://${did}/${BOOKMARK_COLLECTION}#tag=${encodeURIComponent(tag)}`;
}

/** The reader and tag a `bookmarkTagLinkUri` names; null for anything else. */
export function parseBookmarkTagLinkUri(uri: string): { did: string; tag: string } | null {
  const m = /^at:\/\/(did:[^/]+)\/community\.lexicon\.bookmarks\.bookmark#tag=(.+)$/.exec(uri);
  if (!m) return null;
  let tag: string | null;
  try {
    tag = normalizeTag(decodeURIComponent(m[2]));
  } catch {
    return null;
  }
  return tag ? { did: m[1], tag } : null;
}

type BookmarkValue = Record<string, unknown> & { subject?: unknown; tags?: unknown };

export interface BookmarkRecord {
  uri: string;
  cid: string;
  value: BookmarkValue;
}

/** Whether one entry of a bookmark's `tags` is `tag` (normalized), as normalizeTag sees it. */
function isTag(t: unknown, tag: string): boolean {
  return normalizeTag(t) === tag;
}

/** Whether a bookmark's `tags` hold `tag` (normalized), without case. */
export function hasTag(value: BookmarkValue, tag: string): boolean {
  return Array.isArray(value.tags) && value.tags.some((t) => isTag(t, tag));
}

/** The bookmark's web address, if it's an http(s) one. */
function bookmarkUrl(value: BookmarkValue): string | null {
  const subject = value.subject;
  if (typeof subject !== 'string') return null;
  return /^https?:\/\//i.test(subject) ? subject : null;
}

export interface BookmarkTagSnapshot extends SnapshotResult {
  /** Every bookmark with the tag, by at-uri, as the listing saw it (for a later
   *  compare-and-swap). */
  tagged: Map<string, BookmarkRecord>;
  /** The reader's bookmarks WITHOUT the tag, by normalized URL: an article added
   *  here gets the tag on one of these rather than a second bookmark. */
  untagged: Map<string, BookmarkRecord>;
}

export interface BookmarkSnapshotOptions {
  /** Bookmarks (by at-uri) already in the baseline: listed, but not returned as
   *  members again. */
  skipLinks?: ReadonlySet<string>;
  /** The reader's PDS, when the caller knows it (their session does). */
  pdsUrl?: string;
}

/**
 * The reader's bookmarks with `tag`, in the shape a linked collection's
 * reconcile diffs against. The listing IS the data (no record behind a
 * membership to resolve), so `complete` is just whether the listing finished.
 */
export async function snapshotBookmarkTag(
  did: string,
  tag: string,
  opts: BookmarkSnapshotOptions = {}
): Promise<BookmarkTagSnapshot> {
  const result: BookmarkTagSnapshot = {
    complete: false,
    members: [],
    skipped: [],
    typeMix: {},
    listed: [],
    listingComplete: false,
    tagged: new Map(),
    untagged: new Map(),
  };
  const pds = opts.pdsUrl || (await resolvePdsUrl(did));
  if (!pds) return result;

  let listing;
  try {
    listing = await listAllRecordsPublic<BookmarkValue>(
      pds,
      did,
      BOOKMARK_COLLECTION,
      undefined,
      BOOKMARK_MAX_PAGES
    );
  } catch (err) {
    console.error('[bookmark-tags] listing bookmarks failed:', err);
    return result;
  }

  const skip = opts.skipLinks ?? new Set<string>();
  const members: BackedMember[] = [];
  const skipped: SkippedMember[] = [];
  for (const r of listing.records) {
    const url = bookmarkUrl(r.value);
    const key = url ? normalizeArticleUrl(url) : null;
    if (!hasTag(r.value, tag)) {
      if (key && !result.untagged.has(key)) result.untagged.set(key, r);
      continue;
    }
    result.listed.push(r.uri);
    result.tagged.set(r.uri, r);
    if (skip.has(r.uri)) continue;
    if (!url || !key) {
      // A post URI, a bare string: not something Skyreader can save.
      skipped.push({ reason: 'no-url', linkUri: r.uri, itemUri: r.uri });
      continue;
    }
    members.push({
      url,
      urlNormalized: key,
      itemUri: r.uri,
      linkUri: r.uri,
      itemType: BOOKMARK_COLLECTION,
      addedAt: typeof r.value.createdAt === 'string' ? r.value.createdAt : undefined,
    });
  }
  if (members.length > 0) await addKipclipTitles(pds, did, members);
  if (listing.truncated) {
    console.warn('[bookmark-tags] more bookmarks than one listing reads; writes wait', { did });
  }

  result.members = sortByAddedAt(members);
  result.skipped = skipped;
  result.typeMix = members.length > 0 ? { [BOOKMARK_COLLECTION]: members.length } : {};
  result.listingComplete = !listing.truncated;
  result.complete = !listing.truncated;
  return result;
}

/** One tag on the reader's bookmarks: normalized, and how many carry it. */
export interface BookmarkTagCount {
  tag: string;
  count: number;
}

/**
 * Every tag on the reader's public bookmarks, most used first, so the link
 * dialog can offer them like collections. Each bookmark counts once per tag,
 * however many spellings of it it carries. `truncated` when the repo has more
 * bookmarks than one listing reads.
 */
export async function listBookmarkTags(
  did: string,
  opts: { pdsUrl?: string } = {}
): Promise<{ tags: BookmarkTagCount[]; truncated: boolean } | null> {
  const pds = opts.pdsUrl || (await resolvePdsUrl(did));
  if (!pds) return null;
  let listing;
  try {
    listing = await listAllRecordsPublic<BookmarkValue>(
      pds,
      did,
      BOOKMARK_COLLECTION,
      undefined,
      BOOKMARK_MAX_PAGES
    );
  } catch (err) {
    console.error('[bookmark-tags] listing bookmarks failed:', err);
    return null;
  }
  const counts = new Map<string, number>();
  for (const r of listing.records) {
    if (!Array.isArray(r.value.tags)) continue;
    const seen = new Set<string>();
    for (const t of r.value.tags) {
      const tag = normalizeTag(t);
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
  }
  const tags = [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return { tags, truncated: listing.truncated === true };
}

/**
 * Titles for new members from kipclip's annotation records, so an import shows
 * real titles before extraction runs. Best-effort: a reader who never used
 * kipclip has none, and a failure leaves the titles to extraction.
 */
async function addKipclipTitles(pds: string, did: string, members: BackedMember[]): Promise<void> {
  let listing;
  try {
    listing = await listAllRecordsPublic<Record<string, unknown>>(
      pds,
      did,
      KIPCLIP_ANNOTATION_COLLECTION,
      undefined,
      ANNOTATION_MAX_PAGES
    );
  } catch {
    return;
  }
  const bySubject = new Map<string, Record<string, unknown>>();
  for (const r of listing.records) {
    if (typeof r.value.subject === 'string') bySubject.set(r.value.subject, r.value);
  }
  const str = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  for (const m of members) {
    const a = bySubject.get(m.linkUri);
    if (!a) continue;
    m.title = str(a.title, 1000);
    m.description = str(a.description, 2000);
    const image = str(a.image, 2000);
    if (image && /^https:\/\//i.test(image)) m.image = image;
  }
}

export class BookmarkWriteError extends Error {}

function rkeyOf(uri: string): string {
  const ref = parseAtUri(uri);
  if (!ref || ref.collection !== BOOKMARK_COLLECTION || !ref.rkey) {
    throw new BookmarkWriteError(`not a bookmark: ${uri}`);
  }
  return ref.rkey;
}

/** Put `tag` on an existing bookmark, keeping everything else on it. */
export async function addBookmarkTag(
  pds: PDSClient,
  record: BookmarkRecord,
  tag: string
): Promise<void> {
  if (hasTag(record.value, tag)) return;
  const tags = Array.isArray(record.value.tags)
    ? record.value.tags.filter((t) => typeof t === 'string')
    : [];
  const res = await pds.putRecord(
    BOOKMARK_COLLECTION,
    rkeyOf(record.uri),
    { ...record.value, tags: [...tags, tag] },
    { swapRecord: record.cid }
  );
  if (!res.success) throw new BookmarkWriteError(`tagging a bookmark failed: ${res.error}`);
}

/**
 * Take `tag` off a bookmark. With `deleteIfLast` (Skyreader made it), a bookmark
 * left with no tags is deleted instead: it only existed to carry this one.
 */
export async function removeBookmarkTag(
  pds: PDSClient,
  record: BookmarkRecord,
  tag: string,
  opts: { deleteIfLast?: boolean } = {}
): Promise<'untagged' | 'deleted'> {
  const before = Array.isArray(record.value.tags) ? record.value.tags : [];
  const tags = before.filter((t) => !isTag(t, tag));
  const rkey = rkeyOf(record.uri);
  if (tags.length === 0 && opts.deleteIfLast) {
    // Swapped on the cid the listing saw: a tag another app added since keeps it.
    const res = await pds.deleteRecord(BOOKMARK_COLLECTION, rkey, { swapRecord: record.cid });
    if (!res.success) throw new BookmarkWriteError(`deleting a bookmark failed: ${res.error}`);
    return 'deleted';
  }
  const value: BookmarkValue = { ...record.value };
  if (tags.length > 0) value.tags = tags;
  else delete value.tags;
  const res = await pds.putRecord(BOOKMARK_COLLECTION, rkey, value, { swapRecord: record.cid });
  if (!res.success) throw new BookmarkWriteError(`untagging a bookmark failed: ${res.error}`);
  return 'untagged';
}

/** A new public bookmark of `url` carrying `tag`. Returns its at-uri. */
export async function createTaggedBookmark(
  pds: PDSClient,
  did: string,
  url: string,
  tag: string
): Promise<string> {
  const rkey = generateTid();
  const res = await pds.putRecord(BOOKMARK_COLLECTION, rkey, {
    $type: BOOKMARK_COLLECTION,
    subject: url,
    createdAt: new Date().toISOString(),
    tags: [tag],
  });
  if (!res.success) throw new BookmarkWriteError(`creating a bookmark failed: ${res.error}`);
  return res.data.uri || `at://${did}/${BOOKMARK_COLLECTION}/${rkey}`;
}
