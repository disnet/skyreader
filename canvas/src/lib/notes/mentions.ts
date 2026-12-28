/**
 * `@` mentions in notes: what can be mentioned (cards on this canvas first,
 * then your library), and what clicking a mention does.
 */

import { ICON_PATHS, type IconName } from '../../components/Icon.svelte';
import { parseAtUri, parseSpaceRecordUri } from '../atproto/uri';
import * as N from '../nsid';
import { collectionGroupOn, insertPayload } from '../canvas/insert';
import { KIND_ICON, nodeLabel } from '../canvas/label';
import { contentKey, NOTE, type CanvasNode } from '../canvas/model';
import { board } from '../canvas/store.svelte';
import { focusOn } from '../canvas/view.svelte';
import { entryIs, libraryEntries, matchScore } from '../libraryItems';
import { recordBrowserUrl } from '../sources/generic';
import { auth } from '../atproto/auth.svelte';
import { profileOf } from '../atproto/identity';
import { isPersonHref, personDid, personHref } from './people';
import { ensureProfiles, people } from './people.svelte';

/** A mention of a card that isn't a record: `#card-<id>`, good on this canvas. */
export const cardHref = (id: string) => `#card-${id}`;
export const cardIdFromHref = (href: string) => (/^#card-([\w-]+)$/.exec(href)?.[1] ?? null);

/** Where in the picker a candidate is listed: the canvas's members, then cards, then anyone else. */
export type MentionSection = 'members' | 'cards' | 'people';

export const SECTION_NAME: Record<MentionSection, string> = {
  members: 'Members of this canvas',
  cards: 'Cards',
  people: 'People',
};

export interface MentionCandidate {
  key: string;
  href: string;
  /** The words the mention shows. */
  label: string;
  icon: IconName;
  title: string;
  sub?: string;
  onCanvas: boolean;
  section: MentionSection;
  /** A person's picture. */
  avatar?: string;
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
/** At most this many of the canvas's members, and of other people, are offered. */
const MEMBERS_MAX = 5;
const PEOPLE_MAX = 4;

function personCandidate(p: { did: string; handle: string; name?: string; avatar?: string }, section: MentionSection): MentionCandidate {
  return {
    key: `p:${p.did}`,
    href: personHref(p.did),
    label: `@${p.handle}`,
    icon: 'person',
    title: p.name || `@${p.handle}`,
    sub: `@${p.handle}`,
    onCanvas: false,
    section,
    ...(p.avatar ? { avatar: p.avatar } : {}),
  };
}

/**
 * People to offer for `@query`: the open shared canvas's members first (all
 * of them, with nothing typed yet), then other accounts the search found.
 */
function personCandidates(words: string[], query: string): { members: MentionCandidate[]; others: MentionCandidate[] } {
  const self = auth.current.status === 'signedIn' ? auth.current.did : null;
  const memberDids = board.members.filter((d) => d !== self);
  ensureProfiles(memberDids);
  const members = memberDids
    .map((did) => people.profiles[did])
    .filter((p) => !!p)
    .map((p) => ({ p, s: words.length ? matchScore({ title: p.name ?? p.handle, sub: p.handle }, words) : 0 }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, MEMBERS_MAX)
    .map((x) => personCandidate(x.p, 'members'));
  const taken = new Set([...memberDids, self]);
  const q = query.trim().replace(/^@/, '');
  const others = (q ? (people.found[q] ?? []) : [])
    .filter((p) => !taken.has(p.did))
    .slice(0, PEOPLE_MAX)
    .map((p) => personCandidate(p, 'people'));
  return { members, others };
}

/**
 * Things to offer for `@query`, in sections: the canvas's members, then cards
 * (best first; cards on this canvas rank above your library, and with nothing
 * typed yet the ones nearest the note come first), then other people.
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
      c: { key: `n:${n.id}`, href: nodeHref(n), label: shortLabel(title) || l.sub, icon: KIND_ICON[l.kind], title, sub: l.sub, onCanvas: true, section: 'cards' },
      s: s + CANVAS_WEIGHT - near / 100_000,
    });
  }
  if (words.length) {
    for (const e of libraryEntries()) {
      if (placed.has(e.uri) || e.also?.some((u) => placed.has(u))) continue;
      if (e.payload.kind === 'collection' && collectionGroupOn(e.payload, nodes)) continue;
      const s = matchScore(e, words);
      if (s < 0) continue;
      scored.push({ c: { key: e.key, href: e.uri, label: shortLabel(e.title), icon: e.icon, title: e.title, sub: e.sub, onCanvas: false, section: 'cards' }, s });
    }
  }
  const cards = scored
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.c);
  const { members, others } = personCandidates(words, query);
  return [...members, ...cards, ...others];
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
  if (entry?.payload.kind === 'collection') return collectionGroupOn(entry.payload, nodes);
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
  const did = personDid(href);
  if (did) {
    window.open(`https://bsky.app/profile/${did}`, '_blank', 'noreferrer');
    return;
  }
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
  if (isPersonHref(href)) return 'Open their profile';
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
  [(c) => c === N.BOOKMARK, 'bookmark'],
  [(c) => c === N.BOOKHIVE_BOOK, 'book'],
  [(c) => c.startsWith('social.popfeed.'), 'popfeed'],
  [(c) => N.MARGIN_QUOTES.includes(c) || c.startsWith('app.skyreader.space.highlights') || c === N.SKYREADER_HIGHLIGHT_META, 'highlight'],
  // Before the app.skyreader. catch-all below: canvases are app.skyreader.canvas.board.
  [(c) => c === N.CANVAS_COLLECTION, 'canvas'],
  [(c) => c.startsWith('app.skyreader.'), 'skyreader'],
  [(c) => c.startsWith('community.lexicon.calendar.'), 'calendar'],
  [(c) => c.startsWith('sh.tangled.'), 'tangled'],
  [(c) => c.startsWith('dev.skyboard.'), 'skyboard'],
  [(c) => c.startsWith('wiki.lichen.'), 'lichen'],
  [(c) => c === N.STANDARD_DOCUMENT || c === N.WHTWND_ENTRY, 'article'],
];

/** The icon of the kind of card a mention points at, as the canvas and library show it. */
export function mentionIcon(href: string): IconName {
  if (isPersonHref(href)) return 'person';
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

/**
 * What leads a mention chip: the icon of what it points at, or for a person
 * their picture, once it has loaded (the person icon until then, or if they have none).
 */
export function mentionBadge(href: string, doc: Document = document): Element {
  const icon = iconElement(mentionIcon(href), doc);
  const did = personDid(href);
  if (!did) return icon;
  icon.classList.add('person');
  void profileOf(did).then((p) => {
    if (!p.avatar) return;
    const img = doc.createElement('img');
    img.className = 'mention-avatar';
    img.alt = '';
    img.draggable = false;
    img.src = p.avatar;
    img.addEventListener('error', () => img.replaceWith(icon), { once: true });
    icon.replaceWith(img);
  });
  return icon;
}

/** Give each mention chip in a rendered note the icon of what it points at. */
export function decorateMentions(root: ParentNode) {
  for (const a of root.querySelectorAll<HTMLElement>('.mention[data-mention]')) {
    if (a.firstChild instanceof SVGElement || a.firstChild instanceof HTMLImageElement) continue;
    a.prepend(mentionBadge(a.dataset.mention!));
  }
}
