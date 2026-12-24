/**
 * Public bookmarks: `community.lexicon.bookmarks.bookmark` records in the
 * reader's repo, the bookmark lexicon several apps share. kipclip writes them
 * with tags, and Margin and Skyreader's Margin saves write them without. The
 * record is only an address, a date and tags; kipclip keeps a title,
 * description, picture and your note beside it in a `com.kipclip.annotation`
 * under the same record key. Without one, the card reads the page itself.
 *
 * Skyreader's backend reads the same two records in
 * `backend/src/services/bookmark-tags.ts`.
 */

import { getPublicRecord, listPublicRecords, type PublicRecord } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { BOOKMARK, KIPCLIP_ANNOTATION } from '../nsid';

export interface BookmarkValue {
  subject?: unknown;
  createdAt?: unknown;
  tags?: unknown;
  /** Where kipclip kept its annotation before that had a record of its own. */
  $enriched?: AnnotationValue;
}

export interface AnnotationValue {
  title?: unknown;
  description?: unknown;
  image?: unknown;
  note?: unknown;
}

export interface BookmarkSummary {
  uri: string;
  cid: string;
  /** What it bookmarks, as written: nearly always a web address. */
  subject: string;
  /** The same, when it's a web address. */
  url?: string;
  /** Its host, without `www.`. */
  site?: string;
  /** From kipclip, when it was saved there. */
  title?: string;
  description?: string;
  image?: string;
  /** What you wrote about it in kipclip. */
  note?: string;
  /** As written, each once however it's capitalized. */
  tags: string[];
  createdAt?: string;
}

/** Anyone's bookmark can be shown, and the lexicon caps neither: kipclip's own limit on a tag's length, and plenty of tags. */
const MAX_TAG_LENGTH = 64;
const MAX_TAGS = 50;
/** Bookmarks read at most, in pages of 100. The newest come first, so it's the oldest that are left out. */
const MAX_PAGES = 50;

const rkeyOf = (uri: string) => parseAtUri(uri)?.rkey;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A tag as it's compared: without case, a leading `#` or outer spaces, as kipclip and Skyreader do. */
export const tagKey = (tag: string) => tag.trim().replace(/^#+/, '').trim().toLowerCase();

function tagsOf(v: unknown): string[] {
  const out = new Map<string, string>();
  for (const t of Array.isArray(v) ? v : []) {
    if (typeof t !== 'string') continue;
    const key = tagKey(t);
    if (key && key.length <= MAX_TAG_LENGTH && !out.has(key)) out.set(key, t.trim().replace(/^#+/, '').trim());
    if (out.size === MAX_TAGS) break;
  }
  return [...out.values()];
}

export function summarizeBookmark(rec: PublicRecord<BookmarkValue>, about: AnnotationValue | undefined = rec.value.$enriched): BookmarkSummary {
  const subject = str(rec.value.subject) ?? '';
  let url: string | undefined;
  let site: string | undefined;
  try {
    const u = new URL(subject);
    // The slashes too: `https:page` parses, but as a link it's an address on this site.
    if (/^https?:\/\//i.test(subject)) {
      url = subject;
      site = u.hostname.replace(/^www\./, '');
    }
  } catch {
    // Not an address: the card shows it as it is.
  }
  const image = str(about?.image);
  return {
    uri: rec.uri,
    cid: rec.cid,
    subject,
    url,
    site,
    title: str(about?.title),
    description: str(about?.description),
    image: image && /^https:\/\//i.test(image) ? image : undefined,
    note: str(about?.note),
    tags: tagsOf(rec.value.tags),
    createdAt: str(rec.value.createdAt),
  };
}

/** What to call a bookmark: its title, or the address less its scheme. */
export const bookmarkTitle = (b: BookmarkSummary) => b.title ?? (b.subject.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '') || 'Bookmark');

/** Its tags as one line: `#toread #atproto`. */
export const tagLine = (b: BookmarkSummary) => b.tags.map((t) => `#${t}`).join(' ');

/** Every bookmark in one repo, newest first. Titles are a bonus: without them the bookmarks still list. */
export async function loadBookmarks(did: string): Promise<BookmarkSummary[]> {
  const [recs, notes] = await Promise.all([
    listPublicRecords<BookmarkValue>(did, BOOKMARK, MAX_PAGES),
    listPublicRecords<AnnotationValue>(did, KIPCLIP_ANNOTATION, MAX_PAGES).catch(() => []),
  ]);
  const about = new Map(notes.map((n) => [rkeyOf(n.uri), n.value]));
  const time = (b: BookmarkSummary) => Date.parse(b.createdAt ?? '') || 0;
  return recs.map((r) => summarizeBookmark(r, about.get(rkeyOf(r.uri)))).sort((a, b) => time(b) - time(a));
}

/** One bookmark, anyone's. */
export async function getBookmark(uri: string): Promise<BookmarkSummary> {
  const at = parseAtUri(uri);
  const [rec, note] = await Promise.all([
    getPublicRecord<BookmarkValue>(uri),
    at ? getPublicRecord<AnnotationValue>(atUri(at.repo, KIPCLIP_ANNOTATION, at.rkey)).catch(() => undefined) : undefined,
  ]);
  return summarizeBookmark(rec, note?.value);
}

export interface TagCount {
  /** As compared (`tagKey`). */
  key: string;
  name: string;
  count: number;
}

/** Every tag on these bookmarks, most used first. */
export function tagCounts(bookmarks: BookmarkSummary[]): TagCount[] {
  const out = new Map<string, TagCount>();
  for (const name of bookmarks.flatMap((b) => b.tags)) {
    const key = tagKey(name);
    const have = out.get(key);
    if (have) have.count++;
    else out.set(key, { key, name, count: 1 });
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}
