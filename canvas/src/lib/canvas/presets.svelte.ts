/**
 * Size presets for cards: small shows a title line, medium adds the summary
 * (description, text, details), large shows everything (cover images, full
 * text, reviews). Picking one also gives the card the size that suits it.
 */

import { isFrame, isRef, LINK, type CanvasNode, type CardPreset } from './model';
import { resolved, type View } from './resolve.svelte';
import { applyLayout, findNode } from './store.svelte';

/** The kinds of card a preset changes: a link, or what a record resolves to (frames excluded). */
export type PresetKind = 'link' | Exclude<View['type'], 'collection' | 'popfeedList' | 'skyboardBoard' | 'lichenWiki'>;

type Size = { w: number; h: number };

/** The size each preset gives each kind of card. Large is about what a new card of that kind gets. */
const SIZES: Record<PresetKind, Record<CardPreset, Size>> = {
  link: { small: { w: 260, h: 52 }, medium: { w: 280, h: 130 }, large: { w: 280, h: 250 } },
  post: { small: { w: 280, h: 60 }, medium: { w: 300, h: 120 }, large: { w: 300, h: 220 } },
  profile: { small: { w: 240, h: 60 }, medium: { w: 280, h: 130 }, large: { w: 300, h: 170 } },
  card: { small: { w: 260, h: 60 }, medium: { w: 280, h: 140 }, large: { w: 280, h: 250 } },
  bookmark: { small: { w: 260, h: 60 }, medium: { w: 280, h: 140 }, large: { w: 280, h: 250 } },
  save: { small: { w: 280, h: 60 }, medium: { w: 300, h: 150 }, large: { w: 320, h: 340 } },
  article: { small: { w: 280, h: 60 }, medium: { w: 300, h: 170 }, large: { w: 320, h: 400 } },
  highlight: { small: { w: 260, h: 60 }, medium: { w: 280, h: 150 }, large: { w: 280, h: 200 } },
  book: { small: { w: 260, h: 60 }, medium: { w: 300, h: 110 }, large: { w: 300, h: 165 } },
  event: { small: { w: 290, h: 70 }, medium: { w: 280, h: 110 }, large: { w: 280, h: 200 } },
  tangled: { small: { w: 260, h: 60 }, medium: { w: 280, h: 130 }, large: { w: 280, h: 200 } },
  skyboard: { small: { w: 260, h: 60 }, medium: { w: 280, h: 130 }, large: { w: 280, h: 200 } },
  popfeed: { small: { w: 260, h: 60 }, medium: { w: 300, h: 140 }, large: { w: 300, h: 220 } },
  record: { small: { w: 240, h: 60 }, medium: { w: 260, h: 120 }, large: { w: 260, h: 170 } },
};

/** The size a kind of card has at a preset. */
export const sizeAt = (kind: PresetKind, preset: CardPreset): Size => SIZES[kind][preset];

/** What kind of card this is for presets, or null when presets don't apply (notes, groups, frames, canvases, still loading). */
export function presetKind(n: CanvasNode): PresetKind | null {
  if (n.content.$type === LINK) return 'link';
  if (!isRef(n.content) || isFrame(n)) return null;
  const r = resolved(n.content.uri);
  if (r.state !== 'ok') return null;
  const t = r.view.type;
  return t === 'collection' || t === 'popfeedList' || t === 'skyboardBoard' || t === 'lichenWiki' ? null : t;
}

/** The preset a card is showing: absent means large. */
export const presetOf = (n: CanvasNode): CardPreset => n.preset ?? 'large';

/** The preset all these cards share, or null when they differ. */
export function sharedPreset(nodes: CanvasNode[]): CardPreset | null {
  const p = nodes.length ? presetOf(nodes[0]) : null;
  return nodes.every((n) => presetOf(n) === p) ? p : null;
}

/**
 * Give these cards a preset, resizing each to suit its kind, top-left corner
 * kept. Cards presets don't apply to are left alone. One undoable change.
 */
export function applyPreset(ids: string[], preset: CardPreset) {
  const plan = new Map<string, Pick<CanvasNode, 'w' | 'h' | 'preset'>>();
  for (const id of ids) {
    const n = findNode(id);
    const kind = n && presetKind(n);
    if (!kind) continue;
    // Large is what a card shows with no preset, so it's stored as none.
    plan.set(id, { ...SIZES[kind][preset], preset: preset === 'large' ? undefined : preset });
  }
  applyLayout(plan);
}
