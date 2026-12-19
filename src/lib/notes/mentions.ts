/**
 * `@` mentions in notes: what can be mentioned (cards on this canvas first,
 * then your library), and what clicking a mention does.
 */

import { ICON_PATHS, type IconName } from '../../components/Icon.svelte';
import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import * as N from '../nsid';
import { insertPayload } from '../canvas/insert';
import { KIND_ICON, nodeLabel } from '../canvas/label';
import { contentKey, NOTE, type CanvasNode } from '../canvas/model';
import { board } from '../canvas/store.svelte';
import { focusOn } from '../canvas/view.svelte';
import { entryIs, libraryEntries, matchScore } from '../libraryItems';
import { recordBrowserUrl } from '../sources/generic';

/** A mention of a card that isn't a record: `#card-<id>`, good on this canvas. */
export const cardHref = (id: string) => `#card-${id}`;
export const cardIdFromHref = (href: string) => (/^#card-([\w-]+)$/.exec(href)?.[1] ?? null);

export interface MentionCandidate {
  key: string;
  href: string;
  /** The words the mention shows. */
  label: string;
  icon: IconName;
  title: string;
  sub?: string;
  onCanvas: boolean;
}

/** A short, one-line name for a mention: a note's first line, without its Markdown markers. */
export function shortLabel(text: string, max = 60): string {
  const line =
    text
      .split('\n')
      .map((l) => l.replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)/, '').replace(/[*_~`]/g, '').trim())
      .find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** What a node is mentioned by: its record, so the mention outlives the card, or else the card itself. */
export function nodeHref(n: CanvasNode): string {
  return contentKey(n.content) ?? cardHref(n.id);
}

/** Canvas cards count for this much more than library items with the same match. */
const CANVAS_WEIGHT = 25;

/**
 * Things to offer for `@query`, best first. Cards on this canvas rank above
 * your library; with nothing typed yet, the cards nearest the note come first.
 */
export function mentionCandidates(query: string, from: CanvasNode | undefined, limit = 8): MentionCandidate[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const nodes = (board.canvas?.nodes ?? []).filter((n) => n.id !== from?.id);
  const placed = new Set(nodes.map((n) => contentKey(n.content)).filter(Boolean));
  const scored: { c: MentionCandidate; s: number }[] = [];
  for (const n of nodes) {
    const l = nodeLabel(n);
    const title = n.content.$type === NOTE ? shortLabel(l.title, 90) || 'Empty note' : l.title;
    const s = words.length ? matchScore({ title, sub: l.sub }, words) : 0;
    if (s < 0) continue;
    // Nearest first when nothing is typed; a tie-break otherwise.
    const near = from ? Math.hypot(n.x + n.w / 2 - (from.x + from.w / 2), n.y + n.h / 2 - (from.y + from.h / 2)) : 0;
    scored.push({
      c: { key: `n:${n.id}`, href: nodeHref(n), label: shortLabel(title) || l.sub, icon: KIND_ICON[l.kind], title, sub: l.sub, onCanvas: true },
      s: s + CANVAS_WEIGHT - near / 100_000,
    });
  }
  if (words.length) {
    for (const e of libraryEntries()) {
      if (placed.has(e.uri) || e.also?.some((u) => placed.has(u))) continue;
      const s = matchScore(e, words);
      if (s < 0) continue;
      scored.push({ c: { key: e.key, href: e.uri, label: shortLabel(e.title), icon: e.icon, title: e.title, sub: e.sub, onCanvas: false }, s });
    }
  }
  return scored
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.c);
}

/**
 * The card a mention points at: the record itself, or else one that stands
 * for the same page (another copy of a Semble card, or the Skyreader save
 * a card was folded into).
 */
function mentionedNode(href: string, nodes: CanvasNode[]): CanvasNode | undefined {
  const exact = nodes.find((n) => contentKey(n.content) === href);
  if (exact) return exact;
  const entry = libraryEntries().find((e) => entryIs(e, href));
  if (!entry?.also) return undefined;
  const same = new Set([entry.uri, ...entry.also]);
  return nodes.find((n) => same.has(contentKey(n.content) ?? ''));
}

/**
 * Follow a mention: fly to its card. One that's only in your library is put
 * on the canvas beside the note that mentions it; one that can't be found
 * opens its record on the web, if it is one.
 */
export function openMention(href: string, fromId?: string): void {
  const nodes = board.canvas?.nodes ?? [];
  const id = cardIdFromHref(href);
  const target = id ? nodes.find((n) => n.id === id) : mentionedNode(href, nodes);
  if (target) {
    board.selected = [target.id];
    focusOn(target);
    return;
  }
  if (id) return;
  const entry = libraryEntries().find((e) => entryIs(e, href));
  const from = nodes.find((n) => n.id === fromId);
  if (entry && from && board.canvas) {
    const ids = insertPayload(entry.payload, { x: from.x + from.w + 40, y: from.y });
    const placed = board.canvas.nodes.find((n) => n.id === ids[0]);
    board.selected = ids.slice(0, 1);
    if (placed) focusOn(placed);
    return;
  }
  if (href.startsWith('at://')) window.open(recordBrowserUrl(href), '_blank', 'noreferrer');
}

/** A mention's target, as the view shows it: whether it can be followed right now. */
export function mentionTitle(href: string): string {
  const id = cardIdFromHref(href);
  const nodes = board.canvas?.nodes ?? [];
  if (id) return nodes.some((n) => n.id === id) ? 'Go to this card' : 'This card is no longer on the canvas';
  if (mentionedNode(href, nodes)) return 'Go to this card';
  return 'Put this on the canvas beside the note';
}

/** What kind of thing a record is, by its collection, for when its card hasn't loaded. */
const COLLECTION_ICON: [test: (c: string) => boolean, icon: IconName][] = [
  [(c) => c === N.BSKY_POST || c === N.BSKY_PROFILE, 'bluesky'],
  [(c) => c.startsWith('network.cosmik.'), 'semble'],
  [(c) => c === N.BOOKHIVE_BOOK, 'book'],
  [(c) => c.startsWith('social.popfeed.'), 'popfeed'],
  [(c) => N.MARGIN_QUOTES.includes(c) || c.startsWith('app.skyreader.space.highlights') || c === N.SKYREADER_HIGHLIGHT_META, 'highlight'],
  [(c) => c.startsWith('app.skyreader.'), 'skyreader'],
  [(c) => c.startsWith('community.lexicon.calendar.'), 'calendar'],
  [(c) => c.startsWith('sh.tangled.'), 'tangled'],
  [(c) => c === N.STANDARD_DOCUMENT || c === N.WHTWND_ENTRY, 'article'],
  [(c) => c === N.CANVAS_COLLECTION, 'canvas'],
];

/** The icon of the kind of card a mention points at, as the canvas and library show it. */
export function mentionIcon(href: string): IconName {
  const nodes = board.canvas?.nodes ?? [];
  const id = cardIdFromHref(href);
  const node = id ? nodes.find((n) => n.id === id) : nodes.find((n) => contentKey(n.content) === href);
  if (node) {
    const kind = nodeLabel(node).kind;
    // A record still loading reads as 'record'; its collection says more.
    if (kind !== 'record') return KIND_ICON[kind];
  }
  if (id) return 'note';
  // An entry standing in for this record (a save a card was folded into) has its own icon, not this record's.
  const entry = libraryEntries().find((e) => e.uri === href);
  if (entry) return entry.icon;
  const collection = parseAtUri(href)?.collection ?? parseSpaceRecordUri(href)?.collection ?? '';
  return COLLECTION_ICON.find(([test]) => test(collection))?.[1] ?? 'link';
}

/** The icon as an SVG element, drawn like Icon.svelte. */
export function iconElement(name: IconName, doc: Document = document): SVGSVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mention-icon');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICON_PATHS[name]);
  svg.appendChild(path);
  return svg;
}

/** Give each mention chip in a rendered note the icon of what it points at. */
export function decorateMentions(root: ParentNode) {
  for (const a of root.querySelectorAll<HTMLElement>('.mention[data-mention]')) {
    if (a.firstChild instanceof SVGElement) continue;
    a.prepend(iconElement(mentionIcon(a.dataset.mention!)));
  }
}
