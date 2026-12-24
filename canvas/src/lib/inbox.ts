/**
 * The inbox: everything you've recently captured elsewhere, newest first, in
 * one list to drag from. Built from what the library has loaded; pure, so it
 * can be tested without a browser.
 */

import type { Payload } from './canvas/insert';
import { withoutCopies, type HighlightSource } from './sources/articleHighlights';
import { bookActivity, bookLine, type BookSummary } from './sources/bookhive';
import { bookmarkTitle, tagLine, type BookmarkSummary } from './sources/bookmarks';
import type { Like, PostSummary } from './sources/bluesky';
import { cardCopies, isFirstCopy, type SembleLibrary } from './sources/semble';
import { urlKey } from './sources/sameUrl';
import { eventWhen, RSVP_LABEL, type EventItem } from './sources/events';
import type { ArticleSummary } from './sources/longform';
import { stars, type PopfeedLibrary } from './sources/popfeed';
import { highlightComment, highlightPassage, type MarginNoteValue, type SavedValue, type SpaceItem } from './sources/skyreader';

export type InboxKind = 'highlight' | 'save' | 'card' | 'bookmark' | 'article' | 'popfeed' | 'like' | 'post' | 'book' | 'event';

export interface InboxItem {
  key: string;
  kind: InboxKind;
  /** When it was captured: highlighted, saved, liked, posted, or a book shelved, started or finished. */
  at: string;
  title: string;
  /** A short line under the title: where it's from, or your comment. */
  sub: string;
  /** More words a search finds it by, not shown. */
  terms?: string;
  uri: string;
  payload: Payload;
  /** The page it saves, for showing a page saved in several places once. */
  url?: string;
  /** Other records this item also stands for: copies of a Semble card, or a card or bookmark of a page you also saved in Skyreader. */
  also?: string[];
}

export interface InboxSources {
  highlights: SpaceItem<MarginNoteValue>[];
  /** Your public Margin highlights; copies of Skyreader highlights are left out. */
  margin?: HighlightSource[];
  saves: SpaceItem<SavedValue>[];
  semble: SembleLibrary | null;
  /** Your public bookmarks. */
  bookmarks?: BookmarkSummary[] | null;
  /** Your Popfeed reviews and list items. */
  popfeed?: PopfeedLibrary | null;
  likes: Like[];
  posts: PostSummary[];
  /** Events you made or answered, dated by when you did. */
  events?: EventItem[];
  /** Your long-form posts (standard.site, WhiteWind). */
  articles?: ArticleSummary[];
  /** Your Bookhive books. */
  books?: BookSummary[] | null;
}

/**
 * Likes and your posts load a page at a time; the rest load whole. Below the
 * oldest loaded item of a source that has more to load, the list would be
 * missing that source's items, so it stops there until more is loaded.
 * Returns that time (ms), or -Infinity when everything is loaded.
 */
export function inboxCutoff(paged: { times: string[]; more: boolean }[]): number {
  let cutoff = -Infinity;
  for (const p of paged) {
    if (!p.more || !p.times.length) continue;
    const oldest = Math.min(...p.times.map((t) => Date.parse(t)).filter((t) => !Number.isNaN(t)));
    if (Number.isFinite(oldest)) cutoff = Math.max(cutoff, oldest);
  }
  return cutoff;
}

/** Every item of the given kind (or all but the `hidden` ones), newest first. */
export function inboxItems(src: InboxSources, kind: InboxKind | 'all' = 'all', hidden: readonly InboxKind[] = []): InboxItem[] {
  const out: InboxItem[] = [];
  for (const h of src.highlights) {
    const comment = highlightComment(h.value);
    out.push({
      key: `h:${h.uri}`,
      kind: 'highlight',
      at: h.value.createdAt ?? '',
      title: highlightPassage(h.value) || comment || 'Highlight',
      sub: [comment && highlightPassage(h.value) ? comment : '', h.value.target?.title].filter(Boolean).join(' · '),
      uri: h.uri,
      payload: { kind: 'space', uri: h.uri },
    });
  }
  const sky = src.highlights.map((h) => ({ uri: h.uri, note: h.value }));
  for (const m of withoutCopies(src.margin ?? [], sky)) {
    const comment = highlightComment(m.note);
    const passage = highlightPassage(m.note);
    out.push({
      key: `m:${m.uri}`,
      kind: 'highlight',
      at: m.note.createdAt ?? '',
      title: passage || comment || 'Highlight',
      sub: ['Margin', comment && passage ? comment : '', m.note.target?.title].filter(Boolean).join(' · '),
      uri: m.uri,
      payload: { kind: 'record', uri: m.uri },
    });
  }
  for (const s of src.saves) {
    out.push({
      key: `s:${s.uri}`,
      kind: 'save',
      at: s.value.savedAt ?? '',
      title: s.value.title || s.value.url || 'Untitled',
      sub: [s.value.domain, s.value.author].filter(Boolean).join(' · '),
      uri: s.uri,
      payload: { kind: 'space', uri: s.uri },
      url: s.value.url,
    });
  }
  const semble = src.semble;
  const collectionsOf = new Map<string, string[]>();
  for (const c of semble?.collections ?? []) for (const u of c.cardUris) collectionsOf.set(u, [...(collectionsOf.get(u) ?? []), c.uri]);
  for (const [uri, card] of semble?.cards ?? []) {
    // Semble makes a card per collection; show the first, saying how many collections it's in.
    if (!isFirstCopy(semble, uri)) continue;
    const copies = cardCopies(semble, uri);
    const inCollections = copies.length > 1 ? new Set(copies.flatMap((u) => collectionsOf.get(u) ?? [])).size : 0;
    out.push({
      key: `c:${uri}`,
      kind: 'card',
      // Putting the page in another collection counts as capturing it again.
      at: copies.length > 1 ? newest(copies.map((u) => semble?.cards.get(u)?.createdAt ?? '')) : card.createdAt ?? '',
      title: (card.kind === 'note' ? card.text : card.title) || 'Card',
      sub: card.kind === 'note' ? 'Semble note' : [card.site, inCollections > 1 ? `in ${inCollections} collections` : ''].filter(Boolean).join(' · '),
      uri,
      payload: { kind: 'record', uri, cid: card.cid },
      url: card.url,
      also: copies.length > 1 ? copies.slice(1) : undefined,
    });
  }
  for (const b of src.bookmarks ?? []) {
    out.push({
      key: `bm:${b.uri}`,
      kind: 'bookmark',
      at: b.createdAt ?? '',
      title: bookmarkTitle(b),
      sub: [b.site, tagLine(b)].filter(Boolean).join(' · '),
      uri: b.uri,
      payload: { kind: 'record', uri: b.uri, cid: b.cid },
      url: b.url,
      terms: [b.subject, b.description, b.note].filter(Boolean).join(' '),
    });
  }
  for (const a of src.articles ?? []) {
    out.push({
      key: `a:${a.uri}`,
      kind: 'article',
      at: a.publishedAt ?? '',
      title: a.title,
      sub: [a.draft ? 'Draft' : '', a.site].filter(Boolean).join(' · '),
      uri: a.uri,
      payload: { kind: 'record', uri: a.uri, cid: a.cid },
    });
  }
  for (const b of src.books ?? []) {
    out.push({
      key: `b:${b.uri}`,
      kind: 'book',
      at: bookActivity(b),
      title: b.title,
      sub: bookLine(b),
      uri: b.uri,
      payload: { kind: 'record', uri: b.uri, cid: b.cid },
    });
  }
  const listNames = new Map((src.popfeed?.lists ?? []).flatMap((l) => l.itemUris.map((u) => [u, l.name] as const)));
  for (const w of [...(src.popfeed?.reviews ?? []), ...(src.popfeed?.items.values() ?? [])]) {
    out.push({
      key: `pf:${w.uri}`,
      kind: 'popfeed',
      at: w.at ?? '',
      title: w.title,
      sub: [
        w.kind === 'review' ? 'Review' : listNames.get(w.uri),
        w.rating !== undefined ? stars(w.rating) : '',
        w.type,
      ]
        .filter(Boolean)
        .join(' · '),
      uri: w.uri,
      payload: { kind: 'record', uri: w.uri, cid: w.cid },
    });
  }
  for (const l of src.likes) {
    out.push({
      key: `l:${l.post.uri}`,
      kind: 'like',
      at: l.likedAt,
      title: l.post.text || l.post.external?.title || '(no text)',
      sub: `@${l.post.author.handle}`,
      uri: l.post.uri,
      payload: { kind: 'record', uri: l.post.uri, cid: l.post.cid },
    });
  }
  for (const p of src.posts) {
    out.push({
      key: `p:${p.uri}`,
      kind: 'post',
      at: p.createdAt ?? '',
      title: p.text || p.external?.title || '(no text)',
      sub: '',
      uri: p.uri,
      payload: { kind: 'record', uri: p.uri, cid: p.cid },
    });
  }
  for (const e of src.events ?? []) {
    out.push({
      key: `e:${e.uri}`,
      kind: 'event',
      at: e.at,
      title: e.event.name,
      sub: [eventWhen(e.event), e.rsvp ? RSVP_LABEL[e.rsvp] : e.mine ? 'Your event' : ''].filter(Boolean).join(' · '),
      uri: e.uri,
      payload: { kind: 'record', uri: e.uri, cid: e.cid },
    });
  }
  // Newest first; anything without a date goes last. A post you liked and also wrote shows once.
  const time = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? -Infinity : t;
  };
  const seen = new Set<string>();
  // Hidden after merging, so a page that's a save and a card goes with the save rather than coming back as the card.
  return mergeSamePage(out.filter((i) => kind === 'all' || i.kind === kind))
    .filter((i) => kind !== 'all' || !hidden.includes(i.kind))
    .sort((a, b) => time(b.at) - time(a.at))
    .filter((i) => !seen.has(i.uri) && !!seen.add(i.uri));
}

/** The latest of these times, as given; '' when none is a date. */
function newest(times: string[]): string {
  let best = '';
  for (const t of times) if (!Number.isNaN(Date.parse(t)) && (!best || Date.parse(t) > Date.parse(best))) best = t;
  return best;
}

/**
 * A page saved in Skyreader and also carded in Semble or bookmarked shows once,
 * as the save (it has the article's text), or else the card, dated by whichever
 * was newest.
 */
function mergeSamePage(items: InboxItem[]): InboxItem[] {
  const first = new Map<string, InboxItem>();
  const out: InboxItem[] = [];
  for (const i of items) {
    const folds = i.kind === 'card' || i.kind === 'bookmark';
    const k = i.kind === 'save' || folds ? urlKey(i.url) : undefined;
    const kept = k ? first.get(k) : undefined;
    // Only a card or bookmark folds in; two saves of a page stay two saves.
    if (!k || !kept || !folds) {
      if (k && !kept) first.set(k, i);
      out.push(i);
      continue;
    }
    // Saves come before cards, and cards before bookmarks, so the kept item is the save when there is one.
    const also = i.kind === kept.kind ? '' : i.kind === 'card' ? 'also on Semble' : 'also bookmarked';
    const merged: InboxItem = {
      ...kept,
      at: newest([kept.at, i.at]) || kept.at,
      sub: also && !kept.sub.includes(also) ? [kept.sub, also].filter(Boolean).join(' · ') : kept.sub,
      // A folded bookmark is still found by its title, tags and note.
      terms: i.kind === 'bookmark' ? [kept.terms, i.title, i.sub, i.terms].filter(Boolean).join(' ') : kept.terms,
      also: [...(kept.also ?? []), i.uri, ...(i.also ?? [])],
    };
    first.set(k, merged);
    out[out.indexOf(kept)] = merged;
  }
  return out;
}
