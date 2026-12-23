/**
 * A canvas as records: each member's layer (one app.skyreader.canvas.board
 * record) and the merge of layers into the canvas you see.
 *
 * A canvas kept by one account is a single layer. A shared canvas is the merge
 * of every member's layer under the same record key. Each member's nodes,
 * connections and comments live in their own layer; what they change on
 * someone else's goes in their `patches`. Fields are merged in groups (a
 * node's place, size, color, content; a connection's meaning and route; a
 * comment's resolved flag), each group taken from whichever layer stamped it
 * last, ties going to the later DID. Taking an item off the canvas is a group
 * of its own (`removed`), so bringing it back later wins over an older removal.
 *
 * Stamps are worked out on write by comparing the canvas with what this layer
 * last wrote (`prev`) and, for other members' items, with the canvas as it was
 * last merged (`base`): only the groups that changed get a new stamp.
 *
 * Pure functions only, so the shape can be tested without a browser.
 */

import {
  acyclicParents,
  migrateCollectionFrames,
  ATTACHED_MAX,
  ATTACHED_TEXT_MAX,
  BEND_MAX,
  CANVAS_REF,
  CARD_PRESETS,
  EDGE_NOTE_MAX,
  GROUP,
  LINK,
  MIN_H,
  MIN_W,
  NOTE,
  RECORD_REF,
  SPACE_RECORD_REF,
  type AttachedNote,
  type CanvasEdge,
  type CanvasNode,
  type CanvasRecord,
  type CardPreset,
  type NodeContent,
  type PatchKind,
  type Stamps,
  type StoredCanvasRecord,
  type StoredComment,
  type StoredEdge,
  type StoredNode,
  type StoredPatch,
} from './model';
import { CANVAS_COLLECTION } from '../nsid';
import { editText, LOCAL_CLIENT, mergedText, readBytes, storedBytes } from './noteText';
import { layerMentions } from '../notes/people';
import { byRank, validRank } from './rank';

type StampGroup = keyof Stamps;
type Fields = Record<string, unknown>;

/** Which fields each group carries, per kind of item. */
const GROUPS: Record<PatchKind, Partial<Record<StampGroup, string[]>>> = {
  node: { place: ['x', 'y', 'parent'], size: ['w', 'h', 'preset'], color: ['color'], content: ['content'] },
  edge: { meaning: ['label', 'connectionType', 'note', 'semble', 'sembleBy', 'sembleAt'], route: ['shape', 'bend', 'bendAlong'] },
  comment: { place: ['rank'], content: ['text'], resolved: ['resolved'] },
};

/** What a member may change on an item in someone else's layer: anything but where it lives. */
const PATCHABLE: Record<PatchKind, StampGroup[]> = {
  node: ['place', 'size', 'color', 'content', 'removed'],
  edge: ['meaning', 'route', 'removed'],
  comment: ['place', 'content', 'resolved', 'removed'],
};

const STAMP_GROUPS: StampGroup[] = ['place', 'size', 'color', 'content', 'meaning', 'route', 'resolved', 'removed'];

/** How far ahead of the reader's clock a stamp may claim to be: anything later counts as this. */
export const MAX_SKEW = 10 * 60 * 1000;

// --- writing -------------------------------------------------------------------

/**
 * This layer as it goes to the PDS: integers only (the atproto data model has
 * no floats), sizes clamped, and edges dropped when either end is gone.
 *
 * `prev` is the record this layer last wrote (or read): unchanged groups keep
 * its stamps, changed ones get `now`. `base` is the canvas as last merged;
 * without it, nothing is patched on other members' items. Leave both out for
 * a new canvas.
 */
export function toRecord(
  canvas: CanvasRecord,
  now = new Date(),
  prev?: unknown,
  base?: CanvasRecord,
  opts: { texts?: boolean; clientID?: number } = {},
): StoredCanvasRecord {
  const before = prev === undefined ? undefined : readLayer(prev);
  // After anything this layer stamped before, so a clock that went back still moves forward,
  // but never past what readers accept: one bad clock mustn't keep this layer in the future.
  const clock = Math.max(now.getTime(), Math.min((before ? latestStamp(before) : 0) + 1, now.getTime() + MAX_SKEW));
  const kept = canvas.unknown ?? [];
  const ids = new Set([...canvas.nodes.map((n) => n.id), ...kept.map((n) => n.key)]);
  // A parent must exist, and following parents must never loop back.
  const parents = acyclicParents(canvas.nodes.map((n) => ({ id: n.id, parent: n.parent && ids.has(n.parent) ? n.parent : undefined })));

  // Your items another member has taken off (hidden at the last merge, and still): they stay in
  // your layer as they were, so bringing them back can work. Without a merge, nothing is hidden.
  const baseNodes = new Set(base?.nodes.map((n) => n.id));
  const shown = new Set(canvas.nodes.map((n) => n.id));
  const hidden = (key: string, now: Set<string>, then: Set<string>) => !!base && !now.has(key) && !then.has(key);

  const prevNodes = new Map(before?.nodes.map((n) => [n.key, n]));
  const nodes = canvas.nodes
    .filter((n) => !n.by)
    .map((n) => {
      const was = prevNodes.get(n.id);
      // A parent hidden from this merge was left off for drawing, not by you: keep it.
      const keep = !n.parent && was?.parent && hidden(was.parent, shown, baseNodes) ? was.parent : undefined;
      const out = storedNode(n, parents.get(n.id) ?? keep);
      return withStamps(out, ownStamps('node', out, was, clock));
    });
  for (const n of before?.nodes ?? []) if (hidden(n.key, shown, baseNodes)) nodes.push(n);

  const live = canvas.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const prevEdges = new Map(before?.edges.map((e) => [e.key, e]));
  const edges = live
    .filter((e) => !e.by)
    .map((e) => {
      const out = storedEdge(e);
      return withStamps(out, ownStamps('edge', out, prevEdges.get(e.id), clock));
    });
  const liveEdges = new Set(live.map((e) => e.id));
  const baseEdges = new Set(base?.edges.map((e) => e.id));
  for (const e of before?.edges ?? []) if (hidden(e.key, liveEdges, baseEdges)) edges.push(e);

  // Comments, yours: clipped to any node, yours or not.
  const prevComments = new Map(before?.comments.map((c) => [c.key, c]));
  const comments: StoredComment[] = [];
  const written = new Set<string>();
  for (const n of canvas.nodes) {
    for (const a of storedNotes(n.notes)) {
      if (a.by) continue;
      const out = storedComment(a, n.id);
      // Keys were once only unique per card (and copies of a card keep theirs): never write one twice.
      if (written.has(out.key)) out.key = `${out.key}-${n.id}`;
      if (written.has(out.key)) continue;
      written.add(out.key);
      comments.push(withStamps(out, ownStamps('comment', out, prevComments.get(out.key), clock)));
    }
  }
  // Yours that this canvas doesn't show: on a node in a layer not read now, or hidden by
  // another member (or on a node that is). Kept as they were.
  const known = new Set([...shown, ...baseNodes, ...prevNodes.keys()]);
  const baseComments = new Set(base?.nodes.flatMap((n) => (n.notes ?? []).map((a) => a.id)));
  for (const c of before?.comments ?? []) {
    if (written.has(c.key)) continue;
    if (!known.has(c.target) || hidden(c.key, written, baseComments)) {
      written.add(c.key);
      comments.push(c);
    }
  }

  const patches = base ? repatch(canvas, base, before?.patches ?? [], parents, live, clock) : (before?.patches ?? []);

  const texts = writeTexts(
    canvas,
    before,
    base,
    opts.texts || !!before?.texts.size,
    opts.clientID ?? LOCAL_CLIENT,
    new Set([...nodes.map((n) => n.key), ...comments.map((c) => textKey('comment', c.key))]),
  );

  const notesOpen = canvas.nodes.filter((n) => n.notesOpen && storedNotes(n.notes).length).map((n) => n.id);
  const name = canvas.name.trim() || 'Untitled canvas';
  const lastName = base ? base.name.trim() || 'Untitled canvas' : before?.name;
  const nameAt = !before ? undefined : name === lastName ? before.nameAt : clock;

  const out: StoredCanvasRecord = {
    $type: CANVAS_COLLECTION,
    name,
    ...(nameAt !== undefined ? { nameAt } : {}),
    nodes: [...nodes, ...kept],
    edges,
    ...(comments.length ? { comments } : {}),
    ...(patches.length ? { patches } : {}),
    ...(texts.length ? { texts } : {}),
    ...(notesOpen.length ? { view: { notesOpen } } : {}),
    createdAt: canvas.createdAt,
    updatedAt: now.toISOString(),
    explicitMembership: true,
    ...(canvas.home ? { home: canvas.home } : {}),
  };
  // Who the text mentions, so they can find out (the backlink index reads this list, not the Markdown).
  const mentions = layerMentions(out);
  return mentions.length ? { ...out, mentions } : out;
}

/**
 * This layer's Yjs updates for note text (noteText.ts), on a shared canvas:
 * each note whose words changed since the last merge (or last write) gets
 * the change added to this layer's update for it. Updates for notes this
 * canvas doesn't show now are kept as they were.
 */
function writeTexts(
  canvas: CanvasRecord,
  before: Layer | undefined,
  base: CanvasRecord | undefined,
  enabled: boolean,
  clientID: number,
  kept: Set<string>,
): { target: string; of?: 'comment'; update: { $bytes: string } }[] {
  if (!enabled) return [];
  // Notes by their key, comments as `c:` + theirs (textKey).
  const out = new Map(before?.texts ?? []);
  const was = new Map<string, string>();
  for (const n of before?.nodes ?? []) if (n.content.$type === NOTE) was.set(n.key, n.content.text);
  for (const c of before?.comments ?? []) was.set(textKey('comment', c.key), c.text);
  for (const n of base?.nodes ?? []) {
    if (n.content.$type === NOTE) was.set(n.id, n.content.text);
    for (const a of n.notes ?? []) was.set(textKey('comment', a.id), a.text);
  }
  const edit = (key: string, text: string) => {
    const then = was.get(key);
    // Unchanged since it was last merged or written: nothing new to add.
    if (then === text) return;
    const next = editText(key, text, [canvas.texts?.[key]], out.get(key), then, clientID);
    if (next) out.set(key, next);
    else out.delete(key);
  };
  for (const n of canvas.nodes) {
    if (n.content.$type === NOTE) edit(n.id, n.content.text);
    for (const a of n.notes ?? []) edit(textKey('comment', a.id), a.text);
  }
  // Kept for items this write doesn't show (another member's, in a layer not read now), but
  // not for your own you took off.
  const mine = new Set([...(before?.nodes.map((n) => n.key) ?? []), ...(before?.comments.map((c) => textKey('comment', c.key)) ?? [])]);
  return [...out]
    .filter(([key]) => !mine.has(key) || kept.has(key))
    .map(([key, update]) =>
      key.startsWith('c:') ? { target: key.slice(2), of: 'comment' as const, update: storedBytes(update) } : { target: key, update: storedBytes(update) },
    );
}

/** Where a note's or comment's text edits are kept in a layer's `texts`. */
const textKey = (of: 'node' | 'comment', key: string) => (of === 'comment' ? `c:${key}` : key);

/**
 * This layer's patches after an edit: for each item of someone else's that is
 * on the canvas now or was at the last merge, the groups that changed since
 * then take the new values, stamped now. Patches on items in neither are kept
 * as they were.
 */
function repatch(
  canvas: CanvasRecord,
  base: CanvasRecord,
  prev: StoredPatch[],
  parents: Map<string, string | undefined>,
  live: CanvasEdge[],
  clock: number,
): StoredPatch[] {
  const out = new Map(prev.map((p) => [`${p.of}:${p.target}`, p]));
  const touch = (of: PatchKind, target: string, cur: object | undefined, was: object | undefined) => {
    const key = `${of}:${target}`;
    const old = out.get(key);
    const p = (old ? { ...old, stamps: { ...old.stamps } } : { target, of, stamps: {} }) as StoredPatch & Fields;
    let changed = false;
    if (cur && was) {
      for (const g of PATCHABLE[of]) {
        const fields = GROUPS[of][g];
        if (!fields || sameGroup(cur as Fields, was as Fields, fields)) continue;
        setGroup(p, fields, cur as Fields);
        p.stamps[g] = clock;
        changed = true;
      }
    } else if (cur || was) {
      // Brought back (it was hidden at the last merge), or taken off.
      p.removed = !cur;
      p.stamps.removed = clock;
      changed = true;
    }
    if (changed) out.set(key, p);
  };

  const others = <T extends { id: string; by?: string }>(xs: T[]) => new Map(xs.filter((x) => x.by).map((x) => [x.id, x]));
  const pairs = <T>(now: Map<string, T>, then: Map<string, T>) => [...new Set([...now.keys(), ...then.keys()])].map((id) => [id, now.get(id), then.get(id)] as const);

  for (const [id, cur, was] of pairs(others(canvas.nodes), others(base.nodes))) {
    touch('node', id, cur && storedNode(cur, parents.get(id)), was && storedNode(was, was.parent));
  }
  for (const [id, cur, was] of pairs(others(live), others(base.edges))) {
    touch('edge', id, cur && storedEdge(cur), was && storedEdge(was));
  }
  const notes = (nodes: CanvasNode[]) =>
    new Map(nodes.flatMap((n) => (n.notes ?? []).filter((a) => a.by).map((a) => [a.id, storedComment(a, n.id)] as const)));
  for (const [id, cur, was] of pairs(notes(canvas.nodes), notes(base.nodes))) touch('comment', id, cur, was);

  return [...out.values()];
}

/** An item of your own: groups unchanged since `prev` keep its stamps, changed ones are stamped now. New items have none. */
function ownStamps(kind: PatchKind, cur: object, prev: { stamps?: Stamps } | undefined, clock: number): Stamps | undefined {
  if (!prev) return undefined;
  const out: Stamps = {};
  for (const [g, fields] of Object.entries(GROUPS[kind]) as [StampGroup, string[]][]) {
    const s = sameGroup(cur as Fields, prev as Fields, fields) ? prev.stamps?.[g] : clock;
    if (s !== undefined) out[g] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

function withStamps<T extends object>(item: T, stamps: Stamps | undefined): T & { stamps?: Stamps } {
  return stamps ? { ...item, stamps } : item;
}

const sameGroup = (a: Fields, b: Fields, fields: string[]) => fields.every((f) => JSON.stringify(a[f]) === JSON.stringify(b[f]));

/** Give `to` exactly `from`'s fields in a group: one `from` lacks is unset. */
function setGroup(to: Fields, fields: string[], from: Fields) {
  for (const f of fields) {
    if (from[f] === undefined) delete to[f];
    else to[f] = from[f];
  }
}

function latestStamp(layer: Layer): number {
  let max = layer.nameAt ?? 0;
  for (const x of [...layer.nodes, ...layer.edges, ...layer.comments, ...layer.patches]) {
    for (const s of Object.values(x.stamps ?? {})) if (s > max) max = s;
  }
  return max;
}

function storedNode(n: CanvasNode, parent: string | undefined): StoredNode {
  const out: StoredNode = {
    key: n.id,
    x: Math.round(n.x),
    y: Math.round(n.y),
    w: Math.max(MIN_W, Math.round(n.w)),
    h: Math.max(MIN_H, Math.round(n.h)),
    content: storedContent(n.content),
  };
  if (parent) out.parent = parent;
  if (n.color) out.color = n.color;
  if (n.preset && n.preset !== 'large') out.preset = n.preset;
  return out;
}

/** Attached notes as stored: blank ones (a note just begun) aren't kept. */
function storedNotes(notes: AttachedNote[] | undefined): AttachedNote[] {
  return (notes ?? []).filter((a) => a.text.trim()).slice(0, ATTACHED_MAX);
}

function storedComment(a: AttachedNote, target: string): StoredComment {
  const out: StoredComment = { key: a.id, target, text: [...a.text].slice(0, ATTACHED_TEXT_MAX).join('') };
  if (a.resolved) out.resolved = true;
  if (validRank(a.rank)) out.rank = a.rank;
  return out;
}

function storedContent(c: NodeContent): NodeContent {
  if (c.$type !== GROUP) return { ...c };
  // An untitled group stores no label at all.
  const label = c.label?.trim();
  return label ? { $type: GROUP, label } : { $type: GROUP };
}

function storedEdge(e: CanvasEdge): StoredEdge {
  const out: StoredEdge = { key: e.id, from: e.from, to: e.to };
  const label = e.label?.trim();
  if (label) out.label = label;
  if (e.connectionType) out.connectionType = e.connectionType;
  const note = e.note?.trim();
  if (note) out.note = [...note].slice(0, EDGE_NOTE_MAX).join('');
  if (e.semble) out.semble = e.semble;
  if (e.sembleBy) {
    out.sembleBy = e.sembleBy;
    if (e.sembleAt) out.sembleAt = e.sembleAt;
  }
  if (e.shape === 'straight') out.shape = 'straight';
  else {
    const bend = clampBend(e.bend);
    const along = clampBend(e.bendAlong);
    if (bend) out.bend = bend;
    if (along) out.bendAlong = along;
  }
  return out;
}

// --- reading -------------------------------------------------------------------

/** One layer read off the PDS, with anything malformed dropped. */
export interface Layer {
  name: string;
  nameAt?: number;
  createdAt: string;
  updatedAt?: string;
  explicitMembership: boolean;
  home?: string;
  nodes: StoredNode[];
  /** Nodes of a kind this build doesn't know, kept exactly as stored. */
  unknown: StoredNode[];
  edges: StoredEdge[];
  comments: StoredComment[];
  patches: StoredPatch[];
  /** Nodes whose comments this layer's author has open. */
  notesOpen: string[];
  /** This layer's Yjs update for each note it has typed in (noteText.ts). */
  texts: Map<string, Uint8Array>;
}

/** Read a record off the PDS defensively: anything malformed is dropped, not fatal. */
export function readLayer(value: unknown): Layer {
  const v = (value && typeof value === 'object' ? value : {}) as Fields;
  const rawNodes = Array.isArray(v.nodes) ? (v.nodes as unknown[]) : [];
  const nodes: StoredNode[] = [];
  const comments: StoredComment[] = [];
  const notesOpen: string[] = [];
  const seen = new Set<string>();
  for (const x of rawNodes) {
    const n = readNode(x);
    if (!n || seen.has(n.key)) continue;
    seen.add(n.key);
    nodes.push(n);
    // Written before comments: notes kept inside the node, and whether they were open.
    const o = x as Fields;
    const legacy = readComments(Array.isArray(o.notes) ? o.notes.map((a) => ({ ...(a as object), target: n.key })) : []);
    // Their keys were only unique on their node.
    for (const c of legacy) if (comments.some((d) => d.key === c.key)) c.key = `${c.key}-${n.key}`;
    comments.push(...legacy);
    if (o.notesOpen === true && legacy.length) notesOpen.push(n.key);
  }
  const unknown = rawNodes.filter(isUnknownKind).filter((n) => !seen.has(n.key));
  const edges: StoredEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const x of Array.isArray(v.edges) ? v.edges : []) {
    const e = readEdge(x);
    if (e && !edgeKeys.has(e.key)) {
      edgeKeys.add(e.key);
      edges.push(e);
    }
  }
  const commentKeys = new Set(comments.map((c) => c.key));
  for (const c of readComments(Array.isArray(v.comments) ? v.comments : [])) {
    if (!commentKeys.has(c.key)) {
      commentKeys.add(c.key);
      comments.push(c);
    }
  }
  const view = (v.view && typeof v.view === 'object' ? v.view : {}) as Fields;
  for (const k of Array.isArray(view.notesOpen) ? view.notesOpen : []) if (typeof k === 'string' && !notesOpen.includes(k)) notesOpen.push(k);
  const patches: StoredPatch[] = [];
  const patchKeys = new Set<string>();
  for (const x of Array.isArray(v.patches) ? v.patches : []) {
    const p = readPatch(x);
    if (p && !patchKeys.has(`${p.of}:${p.target}`)) {
      patchKeys.add(`${p.of}:${p.target}`);
      patches.push(p);
    }
  }
  const texts = new Map<string, Uint8Array>();
  for (const x of Array.isArray(v.texts) ? v.texts : []) {
    const t = (x ?? {}) as Fields;
    const update = readBytes(t.update);
    if (typeof t.target !== 'string' || !update) continue;
    const key = textKey(t.of === 'comment' ? 'comment' : 'node', t.target);
    if (!texts.has(key)) texts.set(key, update);
  }
  return {
    name: typeof v.name === 'string' ? v.name : 'Untitled canvas',
    ...(stamp(v.nameAt) !== undefined ? { nameAt: stamp(v.nameAt) } : {}),
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
    ...(typeof v.updatedAt === 'string' ? { updatedAt: v.updatedAt } : {}),
    explicitMembership: v.explicitMembership === true,
    ...(typeof v.home === 'string' ? { home: v.home } : {}),
    nodes,
    unknown,
    edges,
    comments,
    patches,
    notesOpen,
    texts,
  };
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** `key` on the PDS; some early records said `id`. */
const keyOf = (o: Fields) => (typeof o.key === 'string' ? o.key : typeof o.id === 'string' ? o.id : null);

function readNode(x: unknown): StoredNode | null {
  const o = x as Fields | null;
  const key = o && typeof o === 'object' ? keyOf(o) : null;
  if (!o || key === null) return null;
  if (!finite(o.x) || !finite(o.y) || !finite(o.w) || !finite(o.h) || !validContent(o.content)) return null;
  const n: StoredNode = { key, x: o.x, y: o.y, w: o.w, h: o.h, content: o.content as NodeContent };
  if (typeof o.parent === 'string') n.parent = o.parent;
  if (typeof o.color === 'string') n.color = o.color as StoredNode['color'];
  if (CARD_PRESETS.includes(o.preset as CardPreset)) n.preset = o.preset as CardPreset;
  const s = readStamps(o.stamps);
  if (s) n.stamps = s;
  return n;
}

function readEdge(x: unknown): StoredEdge | null {
  const o = x as Fields | null;
  const key = o && typeof o === 'object' ? keyOf(o) : null;
  if (!o || key === null || typeof o.from !== 'string' || typeof o.to !== 'string') return null;
  const e: StoredEdge = { key, from: o.from, to: o.to };
  edgeFields(o, e as Fields);
  const s = readStamps(o.stamps);
  if (s) e.stamps = s;
  return e;
}

/** A connection's optional fields, from `o` onto `out`, dropping nonsense. */
function edgeFields(o: Fields, out: Fields) {
  for (const k of ['label', 'connectionType', 'note', 'semble', 'sembleBy', 'sembleAt']) if (typeof o[k] === 'string') out[k] = o[k];
  if (o.shape === 'straight') out.shape = 'straight';
  else {
    for (const k of ['bend', 'bendAlong']) {
      const b = clampBend(o[k]);
      if (b) out[k] = b;
    }
  }
}

function readComments(raw: unknown[]): StoredComment[] {
  const seen = new Set<string>();
  const out: StoredComment[] = [];
  for (const x of raw) {
    const o = x as Fields | null;
    if (!o || typeof o.key !== 'string' || typeof o.target !== 'string' || typeof o.text !== 'string' || seen.has(o.key)) continue;
    seen.add(o.key);
    const c: StoredComment = { key: o.key, target: o.target, text: o.text };
    if (o.resolved === true) c.resolved = true;
    if (validRank(o.rank)) c.rank = o.rank;
    const s = readStamps(o.stamps);
    if (s) c.stamps = s;
    out.push(c);
  }
  return out;
}

/** A patch, keeping only the groups it stamps that it also carries whole and well-formed. */
function readPatch(x: unknown): StoredPatch | null {
  const o = x as Fields | null;
  if (!o || typeof o !== 'object' || typeof o.target !== 'string') return null;
  const of = o.of as PatchKind;
  if (typeof of !== 'string' || !Object.hasOwn(PATCHABLE, of)) return null;
  const stamps = readStamps(o.stamps) ?? {};
  const p: StoredPatch & Fields = { target: o.target, of, stamps: {} };
  for (const g of PATCHABLE[of]) {
    const s = stamps[g];
    if (s === undefined) continue;
    if (g === 'removed') {
      p.removed = o.removed === true;
    } else if (of === 'node') {
      if (g === 'place') {
        if (!finite(o.x) || !finite(o.y)) continue;
        Object.assign(p, { x: o.x, y: o.y }, typeof o.parent === 'string' ? { parent: o.parent } : {});
      } else if (g === 'size') {
        if (!finite(o.w) || !finite(o.h)) continue;
        Object.assign(p, { w: Math.max(MIN_W, o.w), h: Math.max(MIN_H, o.h) });
        if (CARD_PRESETS.includes(o.preset as CardPreset)) p.preset = o.preset as CardPreset;
      } else if (g === 'color') {
        if (typeof o.color === 'string') p.color = o.color as StoredNode['color'];
      } else if (g === 'content') {
        if (!validContent(o.content)) continue;
        p.content = o.content as NodeContent;
      }
    } else if (of === 'edge') {
      const fields: Fields = {};
      edgeFields(o, fields);
      setGroup(p, GROUPS.edge[g]!, fields);
    } else if (g === 'resolved') {
      if (o.resolved === true) p.resolved = true;
    } else if (g === 'place') {
      // No rank: back to where it came.
      if (o.rank !== undefined && !validRank(o.rank)) continue;
      if (o.rank !== undefined) p.rank = o.rank;
    } else if (g === 'content') {
      if (typeof o.text !== 'string') continue;
      p.text = [...o.text].slice(0, ATTACHED_TEXT_MAX).join('');
    }
    p.stamps[g] = s;
  }
  return Object.keys(p.stamps).length ? p : null;
}

function stamp(x: unknown): number | undefined {
  return finite(x) && x >= 0 ? Math.floor(x) : undefined;
}

function readStamps(x: unknown): Stamps | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const out: Stamps = {};
  for (const g of STAMP_GROUPS) {
    const s = stamp((x as Fields)[g]);
    if (s !== undefined) out[g] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

const KNOWN: unknown[] = [NOTE, RECORD_REF, SPACE_RECORD_REF, GROUP, CANVAS_REF, LINK];

/** A node whose content is some other, newer kind: keep it as it is. */
function isUnknownKind(x: unknown): x is StoredNode {
  const o = x as { key?: unknown; content?: { $type?: unknown } } | null;
  return (
    !!o &&
    typeof o.key === 'string' &&
    !!o.content &&
    typeof o.content === 'object' &&
    typeof o.content.$type === 'string' &&
    !KNOWN.includes(o.content.$type)
  );
}

function validContent(c: unknown): boolean {
  const o = c as { $type?: unknown; text?: unknown; uri?: unknown; label?: unknown; rkey?: unknown; url?: unknown; space?: unknown } | null;
  if (!o || typeof o !== 'object') return false;
  switch (o.$type) {
    case NOTE:
      return typeof o.text === 'string';
    case RECORD_REF:
    case SPACE_RECORD_REF:
      return typeof o.uri === 'string';
    case GROUP:
      return o.label === undefined || typeof o.label === 'string';
    case CANVAS_REF:
      return typeof o.rkey === 'string' && o.rkey.length > 0 && (o.space === undefined || typeof o.space === 'string');
    case LINK:
      return typeof o.url === 'string' && /^https?:\/\//i.test(o.url);
    default:
      return false;
  }
}

/** A bend offset as stored: a whole number within ±BEND_MAX, or undefined for none or nonsense. */
function clampBend(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.max(-BEND_MAX, Math.min(v, BEND_MAX))) || undefined;
}

// --- merging -------------------------------------------------------------------

interface Item<T> {
  did: string;
  v: T & Fields;
  /** Each group's winning stamp, and whose it is. */
  win: Partial<Record<StampGroup, [number, string]>>;
  removed: boolean;
}

/**
 * The canvas from its members' layers, the owner's first. `self` is the DID
 * of whoever is looking: items from other layers are marked with their
 * author (`by`), and only `self`'s view (which comments are open) applies.
 */
export function mergeLayers(layers: { did: string; value: unknown }[], self: string, now = Date.now()): CanvasRecord {
  return canvasOf(
    layers.map((l) => ({ did: l.did, layer: readLayer(l.value) })),
    self,
    now,
  );
}

/** A single layer read on its own, as a canvas kept by one account is. */
export function fromRecord(value: unknown): CanvasRecord {
  return canvasOf([{ did: '', layer: readLayer(value) }], '', Date.now());
}

function canvasOf(given: { did: string; layer: Layer }[], self: string, now: number): CanvasRecord {
  // The owner's first, then the rest by DID, so everyone who reads them gets the same canvas.
  const layers = [...given.slice(0, 1), ...given.slice(1).sort((a, b) => (a.did < b.did ? -1 : a.did > b.did ? 1 : 0))];
  const cap = now + MAX_SKEW;
  const at = (s: number | undefined) => Math.min(s ?? 0, cap);
  const items = { node: new Map<string, Item<StoredNode>>(), edge: new Map<string, Item<StoredEdge>>(), comment: new Map<string, Item<StoredComment>>() };
  const add = <T extends { stamps?: Stamps }>(map: Map<string, Item<T>>, key: string, did: string, x: T) => {
    // The same key in two layers: the first claim (yours, then the owner's, then in order) keeps it.
    if (map.has(key)) return;
    const win: Item<T>['win'] = {};
    for (const g of STAMP_GROUPS) win[g] = [at(x.stamps?.[g]), did];
    map.set(key, { did, v: { ...x } as T & Fields, win, removed: false });
  };
  // Your own items are claimed first, so a key copied into someone else's
  // layer can't take your item over (and then drop it from your next save).
  const claimOrder = [...layers.filter((l) => l.did === self), ...layers.filter((l) => l.did !== self)];
  for (const { did, layer } of claimOrder) {
    for (const n of layer.nodes) add(items.node, n.key, did, n);
    for (const e of layer.edges) add(items.edge, e.key, did, e);
    for (const c of layer.comments) add(items.comment, c.key, did, c);
  }
  for (const { did, layer } of layers) {
    for (const p of layer.patches) {
      const item = (items[p.of] as Map<string, Item<object>>).get(p.target);
      // A layer's patches are for other layers' items; a stale one never hides its own.
      if (!item || item.did === did) continue;
      for (const g of PATCHABLE[p.of]) {
        const s = p.stamps[g];
        if (s === undefined) continue;
        const [ws, wd] = item.win[g]!;
        const ss = at(s);
        if (ss < ws || (ss === ws && did <= wd)) continue;
        if (g === 'removed') item.removed = p.removed === true;
        else setGroup(item.v, GROUPS[p.of][g]!, p as Fields);
        item.win[g] = [ss, did];
      }
    }
  }

  const by = (did: string) => (did && did !== self ? { by: did } : {});
  const mine = layers.find((l) => l.did === self)?.layer;
  const unknown = mine?.unknown ?? [];

  const nodes: CanvasNode[] = [];
  const textBy = new Map<string, string>();
  for (const { did, v, removed, win } of items.node.values()) {
    if (removed) continue;
    textBy.set(v.key, win.content?.[1] ?? did);
    const { key, stamps: _s, ...rest } = v;
    nodes.push({ ...(rest as Omit<StoredNode, 'key' | 'stamps'>), id: key, ...by(did) });
  }
  // A note's words: every layer's Yjs edits together (noteText.ts), as long as whoever changed
  // the text last wrote edits too. Otherwise (an older build, or a note too big for them) the
  // plain text, last writer wins, is newer; the next edit here carries it into the edits.
  const texts: Record<string, Uint8Array> = {};
  for (const n of nodes) {
    if (n.content.$type !== NOTE) continue;
    const m = mergedText(layers.map((l) => l.layer.texts.get(n.id)).filter((u): u is Uint8Array => !!u));
    if (!m) continue;
    texts[n.id] = m.state;
    const last = layers.find((l) => l.did === textBy.get(n.id));
    if (last?.layer.texts.has(n.id)) n.content = { ...n.content, text: m.text };
  }
  const ids = new Set([...nodes.map((n) => n.id), ...unknown.map((n) => n.key)]);
  for (const n of nodes) if (n.parent && !ids.has(n.parent)) delete n.parent;
  const loopFree = acyclicParents(nodes);
  for (const n of nodes) if (loopFree.get(n.id) === undefined) delete n.parent;
  migrateCollectionFrames(nodes);

  const edges: CanvasEdge[] = [];
  for (const { did, v, removed } of items.edge.values()) {
    if (removed || !ids.has(v.from) || !ids.has(v.to) || v.from === v.to) continue;
    const { key, stamps: _s, ...rest } = v;
    edges.push({ ...(rest as Omit<StoredEdge, 'key' | 'stamps'>), id: key, ...by(did) });
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Owner's layer first, then by DID (each layer's in its own order), not yours first: notes
  // with no rank keep this order, and it must be the same for everyone.
  const layerAt = new Map(layers.map((l, i) => [l.did, i]));
  const comments = [...items.comment.values()].sort((a, b) => layerAt.get(a.did)! - layerAt.get(b.did)!);
  for (const { did, v, removed, win } of comments) {
    const n = byId.get(v.target);
    if (removed || !n) continue;
    // Its words as notes' are: everyone's edits together, when the last change came with them.
    let text = v.text;
    const key = textKey('comment', v.key);
    const m = mergedText(layers.map((l) => l.layer.texts.get(key)).filter((u): u is Uint8Array => !!u));
    if (m) {
      texts[key] = m.state;
      const last = layers.find((l) => l.did === (win.content?.[1] ?? did));
      if (last?.layer.texts.has(key)) text = m.text;
    }
    const a: AttachedNote = { id: v.key, text, ...(v.resolved ? { resolved: true } : {}), ...(v.rank ? { rank: v.rank } : {}), ...by(did) };
    (n.notes ??= []).push(a);
  }
  for (const n of nodes) if (n.notes) n.notes = byRank(n.notes);
  const open = new Set(mine?.notesOpen ?? []);
  for (const n of nodes) if (open.has(n.id) && n.notes?.length) n.notesOpen = true;

  // The latest rename wins; with none stamped, the owner's name.
  let named = layers[0];
  for (const l of layers) {
    const [a, b] = [at(l.layer.nameAt), at(named?.layer.nameAt)];
    if (a > b || (a === b && a > 0 && l.did > named.did)) named = l;
  }
  const owner = layers[0]?.layer;
  const updatedAt = layers
    .map((l) => l.layer.updatedAt)
    .filter((u): u is string => !!u)
    .sort()
    .pop();

  return {
    $type: CANVAS_COLLECTION,
    name: named?.layer.name ?? 'Untitled canvas',
    nodes,
    edges,
    createdAt: owner?.createdAt ?? new Date(now).toISOString(),
    ...(updatedAt ? { updatedAt } : {}),
    explicitMembership: owner?.explicitMembership ?? true,
    ...(owner?.home ? { home: owner.home } : {}),
    ...(unknown.length ? { unknown } : {}),
    ...(Object.keys(texts).length ? { texts } : {}),
  };
}
