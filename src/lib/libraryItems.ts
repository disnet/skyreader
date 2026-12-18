/**
 * Everything in your library that can go on a canvas, as one list: for
 * search (⌘K) and for `@` mentions in notes. Each entry carries what placing
 * it would add.
 */

import type { IconName } from '../components/Icon.svelte';
import type { Payload } from './canvas/insert';
import { ensureLoaded, library } from './library.svelte';
import { bookLine } from './sources/bookhive';
import { highlightComment, highlightPassage } from './sources/skyreader';
import { withoutCopies } from './sources/articleHighlights';
import { eventWhen } from './sources/events';

export interface LibraryEntry {
  key: string;
  uri: string;
  icon: IconName;
  title: string;
  sub?: string;
  /** Extra text that matches but isn't shown. */
  terms?: string;
  payload: Payload;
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
        payload: { kind: 'collection', uri: c.uri, cid: c.cid, cardUris: c.cardUris },
      });
    }
    for (const [uri, card] of semble.cards) {
      all.push({
        key: `s:${uri}`,
        uri,
        icon: 'semble',
        title: (card.kind === 'note' ? card.text : card.title) ?? 'Card',
        sub: ['Semble card', card.site].filter(Boolean).join(' · '),
        terms: card.description,
        payload: { kind: 'record', uri, cid: card.cid },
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
        payload: { kind: 'collection', uri: l.uri, cid: l.cid, cardUris: l.itemUris },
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
  for (const sv of library.saves) {
    all.push({
      key: `sv:${sv.uri}`,
      uri: sv.uri,
      icon: 'skyreader',
      title: sv.value.title || sv.value.url || 'Untitled',
      sub: ['Skyreader save', sv.value.domain].filter(Boolean).join(' · '),
      terms: [sv.value.author, sv.value.url].filter(Boolean).join(' '),
      payload: { kind: 'space', uri: sv.uri },
    });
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
  for (const s of ['bluesky', 'semble', 'skyreader', 'margin', 'events', 'articles', 'books', 'popfeed'] as const) ensureLoaded(s);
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
