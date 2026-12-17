/**
 * The inbox: everything you've recently captured elsewhere, newest first, in
 * one list to drag from. Built from what the library has loaded; pure, so it
 * can be tested without a browser.
 */

import type { Payload } from './canvas/insert';
import { withoutCopies, type HighlightSource } from './sources/articleHighlights';
import { bookActivity, bookLine, type BookSummary } from './sources/bookhive';
import type { Like, PostSummary } from './sources/bluesky';
import type { SembleLibrary } from './sources/semble';
import { eventWhen, RSVP_LABEL, type EventItem } from './sources/events';
import type { ArticleSummary } from './sources/longform';
import { stars, type PopfeedLibrary } from './sources/popfeed';
import { highlightComment, highlightPassage, type MarginNoteValue, type SavedValue, type SpaceItem } from './sources/skyreader';

export type InboxKind = 'highlight' | 'save' | 'card' | 'article' | 'popfeed' | 'like' | 'post' | 'book' | 'event';

export interface InboxItem {
  key: string;
  kind: InboxKind;
  /** When it was captured: highlighted, saved, liked, posted, or a book shelved, started or finished. */
  at: string;
  title: string;
  /** A short line under the title: where it's from, or your comment. */
  sub: string;
  uri: string;
  payload: Payload;
}

export interface InboxSources {
  highlights: SpaceItem<MarginNoteValue>[];
  /** Your public Margin highlights; copies of Skyreader highlights are left out. */
  margin?: HighlightSource[];
  saves: SpaceItem<SavedValue>[];
  semble: SembleLibrary | null;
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

/** Every item of the given kind (or all), newest first. */
export function inboxItems(src: InboxSources, kind: InboxKind | 'all' = 'all'): InboxItem[] {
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
    });
  }
  for (const [uri, card] of src.semble?.cards ?? []) {
    out.push({
      key: `c:${uri}`,
      kind: 'card',
      at: card.createdAt ?? '',
      title: (card.kind === 'note' ? card.text : card.title) || 'Card',
      sub: card.kind === 'note' ? 'Semble note' : card.site ?? '',
      uri,
      payload: { kind: 'record', uri, cid: card.cid },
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
  return out
    .filter((i) => kind === 'all' || i.kind === kind)
    .sort((a, b) => time(b.at) - time(a.at))
    .filter((i) => !seen.has(i.uri) && !!seen.add(i.uri));
}
