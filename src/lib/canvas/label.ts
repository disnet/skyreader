/** A short text description of a node, for search. */

import { highlightComment, highlightPassage } from '../sources/skyreader';
import { GROUP, NOTE, type CanvasNode } from './model';
import { resolved } from './resolve.svelte';

export type NodeKind = 'note' | 'group' | 'post' | 'card' | 'collection' | 'save' | 'highlight' | 'record';

export function nodeLabel(n: CanvasNode): { kind: NodeKind; title: string; sub: string } {
  if (n.content.$type === NOTE) {
    const text = n.content.text.trim();
    return { kind: 'note', title: text || 'Empty note', sub: 'Note' };
  }
  if (n.content.$type === GROUP) return { kind: 'group', title: n.content.label?.trim() || 'Untitled group', sub: 'Group' };
  const r = resolved(n.content.uri);
  if (r.state !== 'ok') return { kind: 'record', title: r.state === 'loading' ? 'Loading…' : 'Couldn’t load', sub: n.content.uri };
  const v = r.view;
  switch (v.type) {
    case 'post':
      return { kind: 'post', title: v.post.text || v.post.external?.title || '(no text)', sub: `@${v.post.author.handle}` };
    case 'card':
      return {
        kind: 'card',
        title: (v.card.kind === 'note' ? v.card.text : v.card.title) ?? 'Card',
        sub: ['Semble', v.card.site].filter(Boolean).join(' · '),
      };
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
    default:
      return { kind: 'record', title: v.collection, sub: n.content.uri };
  }
}
