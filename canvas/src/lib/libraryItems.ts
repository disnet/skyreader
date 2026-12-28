/**
 * Everything in your library that can go on a canvas, as one list: for
 * search (⌘K) and for `@` mentions in notes. Each entry carries what placing
 * it would add.
 */

import type { IconName } from '../components/Icon.svelte';
import type { Payload } from './canvas/insert';
import { ensureLoaded, library } from './library.svelte';
import { bookLine } from './sources/bookhive';
import { bookmarkTitle, tagLine } from './sources/bookmarks';
import { highlightComment, highlightPassage } from './sources/skyreader';
import { withoutCopies } from './sources/articleHighlights';
import { eventWhen } from './sources/events';
import { cardCopies, isFirstCopy } from './sources/semble';
import { urlKey } from './sources/sameUrl';

export interface LibraryEntry {
  key: string;
  uri: string;
  icon: IconName;
  title: string;
  sub?: string;
  /** Extra text that matches but isn't shown. */
  terms?: string;
  payload: Payload;
  /** Other records this entry stands for: later copies of a Semble card, or the cards and bookmarks of a page you also saved in Skyreader. */
  also?: string[];
}

/** Whether an entry is, or stands for, this record. */
export function entryIs(e: LibraryEntry, uri: string): boolean {
  return e.uri === uri || !!e.also?.includes(uri);
}

export function libraryEntries(): LibraryEntry[] {
  const all: LibraryEntry[] = [];
  for (const p of library.posts) {
    all.push({
      key: `p:${p.uri}`,
      uri: p.uri,
      icon: 'bluesky',
      title: p.text || p.external?.title || '(no text)',
      sub: 'Your Bluesky post',
      terms: p.external?.title,
      payload: { kind: 'record', uri: p.uri, cid: p.cid },
    });
  }
  const semble = library.semble;
  if (semble) {
    for (const c of semble.collections) {
      all.push({
        key: `sc:${c.uri}`,
        uri: c.uri,
        icon: 'semble',
        title: c.name,
        sub: `Semble collection · ${c.cardUris.length} cards`,
        terms: c.description,
        payload: { kind: 'collection', uri: c.uri, cid: c.cid, name: c.name, cardUris: c.cardUris },
      });
    }
    for (const [uri, card] of semble.cards) {
      // Semble writes a card per collection; list a page once.
      if (!isFirstCopy(semble, uri)) continue;
      const copies = cardCopies(semble, uri);
      all.push({
        key: `s:${uri}`,
        uri,
        icon: 'semble',
        title: (card.kind === 'note' ? card.text : card.title) ?? 'Card',
        sub: ['Semble card', card.site].filter(Boolean).join(' · '),
        terms: card.description,
        payload: { kind: 'record', uri, cid: card.cid },
        also: copies.length > 1 ? copies.slice(1) : undefined,
      });
    }
  }
  const pf = library.popfeed;
  if (pf) {
    for (const l of pf.lists) {
      all.push({
        key: `pl:${l.uri}`,
        uri: l.uri,
        icon: 'popfeed',
        title: l.name,
        sub: `Popfeed list · ${l.itemUris.length} items`,
        terms: l.description,
        payload: { kind: 'collection', uri: l.uri, cid: l.cid, name: l.name, cardUris: l.itemUris },
      });
    }
    for (const w of [...pf.reviews, ...pf.items.values()]) {
      all.push({
        key: `pf:${w.uri}`,
        uri: w.uri,
        icon: 'popfeed',
        title: w.title,
        sub: [w.kind === 'review' ? 'Popfeed review' : 'Popfeed', w.type, w.year].filter(Boolean).join(' · '),
        terms: [w.credit, w.spoilers ? '' : w.text].filter(Boolean).join(' '),
        payload: { kind: 'record', uri: w.uri, cid: w.cid },
      });
    }
  }
  for (const b of library.skyboard ?? []) {
    all.push({
      key: `sb:${b.uri}`,
      uri: b.uri,
      icon: 'skyboard',
      title: b.name,
      sub: 'Skyboard board',
      terms: b.description,
      // Its tasks are read once it's on the canvas.
      payload: { kind: 'collection', uri: b.uri, cid: b.cid, name: b.name, cardUris: [] },
    });
  }
  for (const w of library.lichen ?? []) {
    all.push({
      key: `lw:${w.uri}`,
      uri: w.uri,
      icon: 'lichen',
      title: w.name,
      sub: 'Lichen wiki',
      terms: w.description,
      payload: { kind: 'collection', uri: w.uri, name: w.name, cardUris: [] },
    });
  }
  // A page saved in Skyreader and carded in Semble is listed once, as the save.
  const cardsByPage = new Map<string, LibraryEntry>();
  for (const e of all) {
    const card = e.key.startsWith('s:') ? semble?.cards.get(e.uri) : undefined;
    const k = card?.kind === 'url' ? urlKey(card.url) : undefined;
    if (k) cardsByPage.set(k, e);
  }
  const savesByPage = new Map<string, LibraryEntry>();
  for (const sv of library.saves) {
    const k = urlKey(sv.value.url);
    const card = k ? cardsByPage.get(k) : undefined;
    if (card) {
      all.splice(all.indexOf(card), 1);
      cardsByPage.delete(k!);
    }
    const entry: LibraryEntry = {
      key: `sv:${sv.uri}`,
      uri: sv.uri,
      icon: 'skyreader',
      title: sv.value.title || sv.value.url || 'Untitled',
      sub: ['Skyreader save', sv.value.domain, card ? 'also on Semble' : ''].filter(Boolean).join(' · '),
      terms: [sv.value.author, sv.value.url, card?.terms].filter(Boolean).join(' '),
      payload: { kind: 'space', uri: sv.uri },
      also: card ? [card.uri, ...(card.also ?? [])] : undefined,
    };
    all.push(entry);
    if (k && !savesByPage.has(k)) savesByPage.set(k, entry);
  }
  // A bookmark of a page that's a save or a card already is listed as that; two of one page, as the newest.
  const bookmarksByPage = new Map<string, LibraryEntry>();
  for (const b of library.bookmarks ?? []) {
    const k = urlKey(b.url);
    const tags = tagLine(b);
    const saved = k ? (savesByPage.get(k) ?? cardsByPage.get(k)) : undefined;
    const held = saved ?? (k ? bookmarksByPage.get(k) : undefined);
    if (held) {
      held.also = [...(held.also ?? []), b.uri];
      held.terms = [held.terms, b.title, tags, b.note].filter(Boolean).join(' ');
      if (saved && !saved.sub?.includes('also bookmarked')) saved.sub = [saved.sub, 'also bookmarked'].filter(Boolean).join(' · ');
      continue;
    }
    const entry: LibraryEntry = {
      key: `bm:${b.uri}`,
      uri: b.uri,
      icon: 'bookmark',
      title: bookmarkTitle(b),
      sub: ['Bookmark', b.site, tags].filter(Boolean).join(' · '),
      terms: [b.subject, b.description, b.note].filter(Boolean).join(' '),
      payload: { kind: 'record', uri: b.uri, cid: b.cid },
    };
    all.push(entry);
    if (k) bookmarksByPage.set(k, entry);
  }
  for (const h of library.highlights) {
    all.push({
      key: `h:${h.uri}`,
      uri: h.uri,
      icon: 'highlight',
      title: highlightPassage(h.value),
      sub: ['Highlight', h.value.target?.title].filter(Boolean).join(' · '),
      terms: highlightComment(h.value),
      payload: { kind: 'space', uri: h.uri },
    });
  }
  const sky = library.highlights.map((h) => ({ uri: h.uri, note: h.value }));
  for (const m of withoutCopies(library.margin, sky)) {
    all.push({
      key: `m:${m.uri}`,
      uri: m.uri,
      icon: 'highlight',
      title: highlightPassage(m.note),
      sub: ['Margin highlight', m.note.target?.title].filter(Boolean).join(' · '),
      terms: highlightComment(m.note),
      payload: { kind: 'record', uri: m.uri },
    });
  }
  for (const e of library.events) {
    all.push({
      key: `ev:${e.uri}`,
      uri: e.uri,
      icon: 'calendar',
      title: e.event.name,
      sub: ['Event', eventWhen(e.event)].join(' · '),
      terms: [e.event.description, ...e.event.places].filter(Boolean).join(' '),
      payload: { kind: 'record', uri: e.uri, cid: e.cid },
    });
  }
  for (const a of library.articles) {
    all.push({
      key: `a:${a.uri}`,
      uri: a.uri,
      icon: 'article',
      title: a.title,
      sub: ['Your article', a.site].filter(Boolean).join(' · '),
      terms: a.description,
      payload: { kind: 'record', uri: a.uri, cid: a.cid },
    });
  }
  for (const b of library.books ?? []) {
    all.push({
      key: `b:${b.uri}`,
      uri: b.uri,
      icon: 'book',
      title: b.title,
      sub: ['Bookhive', bookLine(b)].filter(Boolean).join(' · '),
      terms: b.review,
      payload: { kind: 'record', uri: b.uri, cid: b.cid },
    });
  }
  return all;
}

/** Start loading the library sources that haven't loaded yet, so they can be searched. */
export function ensureSearchable() {
  for (const s of ['bluesky', 'semble', 'skyreader', 'margin', 'events', 'articles', 'books', 'popfeed', 'skyboard', 'lichen', 'bookmarks'] as const) ensureLoaded(s);
}

/** How well an entry matches: every word must appear somewhere; earlier and title matches rank higher. -1: no match. */
export function matchScore(item: { title: string; sub?: string; terms?: string }, words: string[]): number {
  const title = item.title.toLowerCase();
  const all = `${title} ${item.sub ?? ''} ${item.terms ?? ''}`.toLowerCase();
  let s = 0;
  for (const w of words) {
    const i = all.indexOf(w);
    if (i < 0) return -1;
    const t = title.indexOf(w);
    s += t === 0 ? 30 : t > 0 && /\W/.test(title[t - 1]) ? 20 : t >= 0 ? 10 : 2;
  }
  return s;
}
