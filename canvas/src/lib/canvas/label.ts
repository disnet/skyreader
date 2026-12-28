/** A short text description of a node, for search. */

import type { IconName } from '../../components/Icon.svelte';
import { bookLine } from '../sources/bookhive';
import { bookmarkTitle, tagLine } from '../sources/bookmarks';
import { highlightComment, highlightPassage } from '../sources/skyreader';
import { eventWhen } from '../sources/events';
import { TANGLED_KIND } from '../sources/tangled';
import { CANVAS_REF, GROUP, LINK, NOTE, type CanvasNode } from './model';
import { displayHost } from '../links/meta';
import { recordGlance } from '../sources/generic';
import { board } from './store.svelte';
import { linkPreview, peekLink, resolved } from './resolve.svelte';

export type NodeKind = 'note' | 'group' | 'canvas' | 'post' | 'profile' | 'card' | 'bookmark' | 'collection' | 'save' | 'highlight' | 'article' | 'book' | 'tangled' | 'skyboard' | 'lichen' | 'popfeed' | 'event' | 'link' | 'record';

export const KIND_ICON: Record<NodeKind, IconName> = {
  note: 'note',
  group: 'group',
  canvas: 'canvas',
  post: 'bluesky',
  profile: 'bluesky',
  card: 'semble',
  bookmark: 'bookmark',
  collection: 'semble',
  save: 'skyreader',
  highlight: 'highlight',
  event: 'calendar',
  tangled: 'tangled',
  skyboard: 'skyboard',
  lichen: 'lichen',
  article: 'article',
  book: 'book',
  popfeed: 'popfeed',
  link: 'link',
  record: 'link',
};

export function nodeLabel(n: CanvasNode): { kind: NodeKind; title: string; sub: string } {
  if (n.content.$type === NOTE) {
    const text = n.content.text.trim();
    return { kind: 'note', title: text || 'Empty note', sub: 'Note' };
  }
  if (n.content.$type === GROUP) return { kind: 'group', title: n.content.label?.trim() || 'Untitled group', sub: 'Group' };
  if (n.content.$type === CANVAS_REF) {
    const rkey = n.content.rkey;
    return { kind: 'canvas', title: board.list.find((c) => c.rkey === rkey)?.name ?? 'Canvas', sub: 'Canvas' };
  }
  if (n.content.$type === LINK) {
    const p = linkPreview(n.content.url);
    const meta = p.state === 'ok' ? p.meta : undefined;
    return { kind: 'link', title: meta?.title ?? n.content.url, sub: ['Link', displayHost(n.content.url)].join(' · ') };
  }
  return refLabel(n.content.uri);
}

/** The same, for a record by its address: what it is called and a line about it. */
export function refLabel(uri: string): { kind: NodeKind; title: string; sub: string } {
  const r = resolved(uri);
  if (r.state !== 'ok') return { kind: 'record', title: r.state === 'loading' ? 'Loading…' : 'Couldn’t load', sub: uri };
  const v = r.view;
  switch (v.type) {
    case 'post':
      return { kind: 'post', title: v.post.text || v.post.external?.title || '(no text)', sub: `@${v.post.author.handle}` };
    case 'profile':
      return { kind: 'profile', title: v.profile.displayName || `@${v.profile.handle}`, sub: `Bluesky · @${v.profile.handle}` };
    case 'card':
      return {
        kind: 'card',
        title: (v.card.kind === 'note' ? v.card.text : v.card.title) ?? 'Card',
        sub: ['Semble', v.card.site].filter(Boolean).join(' · '),
      };
    case 'bookmark': {
      const b = v.bookmark;
      // Most apps keep no title: the page's own, once a card has read it.
      const title = b.title ?? (b.url && peekLink(b.url)?.title) ?? bookmarkTitle(b);
      return { kind: 'bookmark', title, sub: ['Bookmark', b.site, tagLine(b)].filter(Boolean).join(' · ') };
    }
    case 'collection':
      return { kind: 'collection', title: v.name, sub: 'Semble collection' };
    case 'save':
      return { kind: 'save', title: v.save.title || v.save.url || 'Untitled', sub: ['Skyreader', v.save.domain].filter(Boolean).join(' · ') };
    case 'highlight':
      return {
        kind: 'highlight',
        title: highlightPassage(v.note),
        sub: [highlightComment(v.note), v.note.target?.title].filter(Boolean).join(' · ') || 'Highlight',
      };
    case 'event':
      return { kind: 'event', title: v.event.name, sub: ['Event', eventWhen(v.event)].join(' · ') };
    case 'tangled':
      return {
        kind: 'tangled',
        title: v.item.kind === 'repo' ? v.item.name : v.item.title,
        sub: `Tangled ${TANGLED_KIND[v.item.kind]}`,
      };
    case 'skyboard':
      return { kind: 'skyboard', title: v.task.title, sub: ['Skyboard', v.task.board?.name, v.task.column].filter(Boolean).join(' · ') };
    case 'skyboardBoard':
      return { kind: 'skyboard', title: v.board.name, sub: 'Skyboard board' };
    case 'lichenWiki':
      return { kind: 'lichen', title: v.wiki.name, sub: 'Lichen wiki' };
    case 'article':
      if (v.article.wiki) return { kind: 'lichen', title: v.article.title, sub: `Lichen · ${v.article.wiki.name}` };
      return { kind: 'article', title: v.article.title, sub: v.article.site ?? 'Article' };
    case 'book':
      return { kind: 'book', title: v.book.title, sub: ['Bookhive', bookLine(v.book)].filter(Boolean).join(' · ') };
    case 'popfeed':
      return { kind: 'popfeed', title: v.work.title, sub: ['Popfeed', v.work.type, v.work.year].filter(Boolean).join(' · ') };
    case 'popfeedList':
      return { kind: 'popfeed', title: v.list.name, sub: 'Popfeed list' };
    default:
      return { kind: 'record', title: recordGlance(v.value).title ?? v.collection, sub: uri };
  }
}
