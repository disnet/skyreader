/**
 * Hover previews: the card a row in a panel (the library, Backlinks) would
 * put on the canvas, drawn beside the panel. One at a time, shown by
 * CardPreview.svelte; rows take part with the `previewOf` attachment.
 */

import type { Attachment } from 'svelte/attachments';
import { link, recordRef, spaceRecordRef, type NodeContent } from './model';
import type { Payload } from './insert';

export interface Preview {
  content: NodeContent;
  /** The panel the row is in, and the row's top, in window pixels when it was hovered. */
  panel: { left: number; right: number };
  rowTop: number;
  /** The side to try first. */
  prefer: 'left' | 'right';
}

export const preview = $state<{ current: Preview | null; owner: Element | null }>({ current: null, owner: null });

/** What a library payload would make, if it's one card. */
export function payloadContent(p: Payload): NodeContent | null {
  switch (p.kind) {
    case 'record':
      return recordRef(p.uri);
    case 'space':
      return spaceRecordRef(p.uri);
    case 'link':
      return link(p.url);
    default:
      // A collection makes a frame of cards: no one card to show.
      return null;
  }
}

function clear(el: Element) {
  if (preview.owner !== el) return;
  preview.current = null;
  preview.owner = null;
}

/** Show `content` beside the row's panel while the pointer is on the row (not for touch, and not while dragging). */
export function previewOf(content: NodeContent | null, prefer: () => 'left' | 'right' = () => 'right'): Attachment<HTMLElement> {
  return (el) => {
    if (!content) return;
    const enter = (e: PointerEvent) => {
      if (e.pointerType === 'touch' || e.buttons) return;
      const row = el.getBoundingClientRect();
      const panel = (el.closest('.island') ?? el).getBoundingClientRect();
      preview.current = { content, panel: { left: panel.left, right: panel.right }, rowTop: row.top, prefer: prefer() };
      preview.owner = el;
    };
    const leave = () => clear(el);
    el.addEventListener('pointerenter', enter);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('dragstart', leave);
    return () => {
      el.removeEventListener('pointerenter', enter);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('dragstart', leave);
      // The row went (filtered out, panel closed) with the pointer still on it. A row that's only
      // being re-attached (its list was rebuilt around it) stays, and keeps its preview.
      queueMicrotask(() => {
        if (!el.isConnected) clear(el);
      });
    };
  };
}

/** Scrolling moves the row away from its preview. */
export function dropPreview() {
  preview.current = null;
  preview.owner = null;
}
