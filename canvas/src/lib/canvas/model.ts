/**
 * The canvas in memory, and the shapes it is stored as (written and read in
 * record.ts). Pure functions only, so they can be tested without a browser.
 */

import { parseAtUri } from '../atproto/uri';
import { CANVAS_COLLECTION, LICHEN_WIKI, POPFEED_LIST, SEMBLE_COLLECTION, SKYBOARD_BOARD } from '../nsid';

export type NodeColor = 'yellow' | 'blue' | 'green' | 'pink' | 'purple' | 'gray';

/** How much a card shows: small is a title line, medium adds the summary, large shows everything. */
export type CardPreset = 'small' | 'medium' | 'large';
export const CARD_PRESETS: CardPreset[] = ['small', 'medium', 'large'];

export type NodeContent =
  | { $type: `${typeof CANVAS_COLLECTION}#note`; text: string }
  | { $type: `${typeof CANVAS_COLLECTION}#recordRef`; uri: string; cid?: string }
  | { $type: `${typeof CANVAS_COLLECTION}#spaceRecordRef`; uri: string }
  | { $type: `${typeof CANVAS_COLLECTION}#group`; label?: string }
  | { $type: `${typeof CANVAS_COLLECTION}#canvasRef`; rkey: string; space?: string }
  | { $type: `${typeof CANVAS_COLLECTION}#link`; url: string };

export interface CanvasNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color?: NodeColor;
  /** The group or frame this node belongs to and moves with. */
  parent?: string;
  content: NodeContent;
  /** Notes clipped to this card, in the order they're shown. */
  notes?: AttachedNote[];
  /** Whether the attached notes are shown beside the card, or folded into its tab. */
  notesOpen?: boolean;
  /** How much the card shows. Absent means everything, as large does. */
  preset?: CardPreset;
  /** The member whose layer it's in, when that isn't you (a shared canvas; record.ts). */
  by?: string;
  /**
   * A group that was once a Semble collection's frame (migrateCollectionFrames):
   * the collection's address, so an unnamed one can show its name. Never stored.
   */
  fromCollection?: string;
}

/** A note clipped to a card: it has no place of its own and goes wherever the card does. */
export interface AttachedNote {
  id: string;
  text: string;
  /** Dealt with: kept, but out of sight unless asked for, like a resolved comment. */
  resolved?: boolean;
  /** Where it sits in the card's stack, the same for everyone (rank.ts). */
  rank?: string;
  /** Who wrote it, when that isn't you. */
  by?: string;
}

/** As many notes (resolved ones included) as one card can carry, and as long as each can be (as for a note card). */
export const ATTACHED_MAX = 50;
export const ATTACHED_TEXT_MAX = 2000;
/** As long as a note card's text can be (lexicon: maxGraphemes 2000). */
export const NOTE_TEXT_MAX = 2000;
/** As long as a group's name can be (lexicon: maxGraphemes 64). */
export const GROUP_LABEL_MAX = 64;
/** How far open attached notes reach out to the left of their card: their width and the gap (AttachedNotes.svelte). */
export const ATTACHED_SPAN = 220 + 14;

/** The notes a card shows by default: written, and not yet resolved. */
export const openNotes = (n: { notes?: AttachedNote[] }) => (n.notes ?? []).filter((a) => !a.resolved && a.text.trim());

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
  /** Free text, shown instead of the type's name when set. */
  label?: string;
  /** How the ends relate, from Semble's list (SUPPORTS, OPPOSES, …; see connectionTypes.ts). */
  connectionType?: string;
  /** Why they're connected. */
  note?: string;
  /** The network.cosmik.connection record this was shared to Semble as. */
  semble?: string;
  /**
   * Set when it was added from Semble rather than drawn here: the DID whose public connection it is.
   * Its type and note are that record's, so only they may change them, and taking it off the canvas leaves the record be.
   */
  sembleBy?: string;
  /** With `sembleBy`: when that record was made, which finds it in its author's repo (its address changes when its type does). */
  sembleAt?: string;
  /** Drawn as one straight segment; curved when unset. */
  shape?: 'straight';
  /** Where the middle of a curved line is pulled to, square to the line between the card centres, in canvas units (route.ts). */
  bend?: number;
  /** …and along that line. */
  bendAlong?: number;
  /** The member whose layer it's in, when that isn't you. */
  by?: string;
}

export const EDGE_NOTE_MAX = 1000;
/** Largest bend kept, in canvas units either way. */
export const BEND_MAX = 2000;

export interface CanvasRecord {
  $type: typeof CANVAS_COLLECTION;
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  createdAt: string;
  updatedAt?: string;
  /** Set on every save; absent on canvases saved before membership was stored. */
  explicitMembership?: boolean;
  /** Record key of the canvas this one was made inside: removing its last card there deletes it. */
  home?: string;
  /**
   * Nodes of a kind this build doesn't know (written by a newer one), kept
   * exactly as stored so saving doesn't erase them. They aren't drawn.
   */
  unknown?: StoredNode[];
  /** Each note's merged Yjs state, where members have typed in it on a shared canvas (noteText.ts). Not stored as is. */
  texts?: Record<string, Uint8Array>;
}

/**
 * When each group of an item's fields was last changed by the layer's author,
 * in milliseconds since the epoch (lexicon #stamps). Absent means not since
 * the item was made.
 */
export interface Stamps {
  place?: number;
  size?: number;
  color?: number;
  content?: number;
  meaning?: number;
  route?: number;
  resolved?: number;
  removed?: number;
}

/**
 * The record as written to the PDS: one member's layer of the canvas
 * (record.ts). Nodes and edges carry `key` rather than `id` (lexicon lint
 * reserves `id`), and comments are kept apart from the nodes they're on.
 */
export type StoredNode = Omit<CanvasNode, 'id' | 'notes' | 'notesOpen' | 'by'> & { key: string; stamps?: Stamps };
export type StoredEdge = Omit<CanvasEdge, 'id' | 'by'> & { key: string; stamps?: Stamps };
export interface StoredComment {
  key: string;
  target: string;
  text: string;
  resolved?: boolean;
  rank?: string;
  stamps?: Stamps;
}
export type PatchKind = 'node' | 'edge' | 'comment';
/** A change to an item in someone else's layer: the groups named in `stamps` take this patch's fields. */
export type StoredPatch = Partial<Omit<StoredNode, 'key' | 'stamps'>> &
  Partial<Omit<StoredEdge, 'key' | 'from' | 'to' | 'stamps'>> & {
    target: string;
    of: PatchKind;
    stamps: Stamps;
    removed?: boolean;
    /** A comment's place in its card's stack. */
    rank?: string;
    resolved?: boolean;
    /** A comment's words, changed by someone other than its author. */
    text?: string;
  };
export interface StoredCanvasRecord {
  $type: typeof CANVAS_COLLECTION;
  name: string;
  nameAt?: number;
  nodes: StoredNode[];
  edges: StoredEdge[];
  comments?: StoredComment[];
  patches?: StoredPatch[];
  view?: { notesOpen?: string[] };
  createdAt: string;
  updatedAt?: string;
  explicitMembership?: boolean;
  home?: string;
  texts?: { target: string; of?: 'comment'; update: { $bytes: string } }[];
  /** Accounts this layer's text mentions (notes/people.ts). */
  mentions?: string[];
}

export const NOTE = `${CANVAS_COLLECTION}#note` as const;
export const RECORD_REF = `${CANVAS_COLLECTION}#recordRef` as const;
export const SPACE_RECORD_REF = `${CANVAS_COLLECTION}#spaceRecordRef` as const;
export const GROUP = `${CANVAS_COLLECTION}#group` as const;
export const CANVAS_REF = `${CANVAS_COLLECTION}#canvasRef` as const;
export const LINK = `${CANVAS_COLLECTION}#link` as const;

export const MIN_W = 40;
export const MIN_H = 30;

export function newId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function emptyCanvas(name: string, now = new Date()): CanvasRecord {
  return { $type: CANVAS_COLLECTION, name, nodes: [], edges: [], createdAt: now.toISOString() };
}

export const note = (text: string): NodeContent => ({ $type: NOTE, text });
export const recordRef = (uri: string, cid?: string): NodeContent =>
  cid ? { $type: RECORD_REF, uri, cid } : { $type: RECORD_REF, uri };
export const spaceRecordRef = (uri: string): NodeContent => ({ $type: SPACE_RECORD_REF, uri });
export const group = (label = ''): NodeContent => (label ? { $type: GROUP, label } : { $type: GROUP });
export const canvasRef = (rkey: string): NodeContent => ({ $type: CANVAS_REF, rkey });
export const link = (url: string): NodeContent => ({ $type: LINK, url });

/** A web page's address can be long, but not unbounded. */
export const LINK_MAX = 2048;

/** The size a canvas card is drawn at when it's made. */
export const CANVAS_CARD = { w: 320, h: 220 };

/** Content that points at a record elsewhere, as opposed to something written on the canvas. */
export type RefContent = Extract<NodeContent, { uri: string }>;

export function isRef(content: NodeContent): content is RefContent {
  return content.$type === RECORD_REF || content.$type === SPACE_RECORD_REF;
}

/** The key a node's content is drawn from: its record address, or null for a note or group. */
export function contentKey(content: NodeContent): string | null {
  return isRef(content) ? content.uri : null;
}

/**
 * Each node's parent, with loops broken: where following parents comes back
 * round, the link that closes the loop is dropped and the rest are kept.
 */
export function acyclicParents(nodes: { id: string; parent?: string }[]): Map<string, string | undefined> {
  const parent = new Map(nodes.map((n) => [n.id, n.parent]));
  const ok = new Set<string>(); // known to reach a root
  for (const n of nodes) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let cur: string | undefined = n.id;
    while (cur && !ok.has(cur)) {
      if (onPath.has(cur)) {
        // `path`'s last node points back into the path: cut that link.
        parent.set(path[path.length - 1], undefined);
        break;
      }
      onPath.add(cur);
      path.push(cur);
      cur = parent.get(cur);
    }
    for (const id of path) ok.add(id);
  }
  return parent;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Groups: drawn behind other nodes, and carrying their members when dragged. */
export function isFrame(n: CanvasNode): boolean {
  return n.content.$type === GROUP;
}

/** A Semble collection, Popfeed list, Skyboard board or Lichen wiki: a card that lists what's in it, read live. */
export function isCollectionRef(content: NodeContent): content is Extract<NodeContent, { $type: typeof RECORD_REF }> {
  if (content.$type !== RECORD_REF) return false;
  const collection = parseAtUri(content.uri)?.collection;
  return collection === SEMBLE_COLLECTION || collection === POPFEED_LIST || collection === SKYBOARD_BOARD || collection === LICHEN_WIKI;
}

/**
 * Canvases from before collections were cards kept a collection as a frame
 * holding copies of its cards. Such a frame (one something still belongs to)
 * becomes a plain group of them, as a collection dropped then would be now,
 * remembering the collection so an unnamed one can show its name. Changes
 * `nodes` in place.
 */
export function migrateCollectionFrames(nodes: CanvasNode[]) {
  const holding = new Set(nodes.flatMap((n) => (n.parent ? [n.parent] : [])));
  for (const n of nodes) {
    if (!holding.has(n.id) || !isCollectionRef(n.content)) continue;
    n.fromCollection = n.content.uri;
    n.content = { $type: GROUP };
  }
}

/** These nodes and everything that belongs to them, however deeply. */
export function withMembers(ids: Iterable<string>, nodes: CanvasNode[]): Set<string> {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes) {
      if (n.parent && out.has(n.parent) && !out.has(n.id)) {
        out.add(n.id);
        grew = true;
      }
    }
  }
  return out;
}

/** The topmost frame (last drawn) whose area holds a point, skipping `exclude`. */
export function frameAt(
  p: { x: number; y: number },
  nodes: CanvasNode[],
  exclude: Set<string> = new Set(),
): CanvasNode | undefined {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (!isFrame(n) || exclude.has(n.id)) continue;
    if (p.x >= n.x && p.x <= n.x + n.w && p.y >= n.y && p.y <= n.y + n.h) return n;
  }
}

/**
 * Canvases saved before membership was stored: give each node the smallest
 * frame its centre sits in (and that is bigger than it), as it behaved then.
 */
export function adoptByPosition(nodes: CanvasNode[]) {
  const frames = nodes.filter(isFrame);
  for (const n of nodes) {
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    let best: CanvasNode | undefined;
    for (const f of frames) {
      if (f === n || f.w * f.h <= n.w * n.h) continue;
      if (cx < f.x || cx > f.x + f.w || cy < f.y || cy > f.y + f.h) continue;
      if (!best || f.w * f.h < best.w * best.h) best = f;
    }
    if (best) n.parent = best.id;
  }
}

/** Nodes whose centre sits inside a frame. */
export function nodesInside(frame: Rect, nodes: CanvasNode[], exceptId?: string): CanvasNode[] {
  return nodes.filter((n) => {
    if (n.id === exceptId) return false;
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h;
  });
}

/** Room around the nodes a new group is drawn around, and for its title above them. */
export const GROUP_PAD = 32;
export const GROUP_HEADER = 56;

/** The frame a new group needs to hold these nodes, with padding and room for its title. */
export function groupBounds(nodes: Rect[]): Rect {
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.w));
  const maxY = Math.max(...nodes.map((n) => n.y + n.h));
  return {
    x: minX - GROUP_PAD,
    y: minY - GROUP_HEADER,
    w: maxX - minX + GROUP_PAD * 2,
    h: maxY - minY + GROUP_HEADER + GROUP_PAD,
  };
}

/**
 * Lay out `count` boxes in a grid inside a frame starting at (x, y), returning
 * each box's position and the frame size that holds them.
 */
export function gridLayout(
  count: number,
  origin: { x: number; y: number },
  box = { w: 260, h: 170 },
  opts = { gap: 24, pad: 32, header: 56, columns: 0 },
): { positions: { x: number; y: number }[]; frame: Rect } {
  const columns = opts.columns || Math.max(1, Math.min(5, Math.ceil(Math.sqrt(count))));
  const rows = Math.max(1, Math.ceil(count / columns));
  const positions = Array.from({ length: count }, (_, i) => ({
    x: origin.x + opts.pad + (i % columns) * (box.w + opts.gap),
    y: origin.y + opts.header + Math.floor(i / columns) * (box.h + opts.gap),
  }));
  const cols = Math.min(columns, Math.max(count, 1));
  return {
    positions,
    frame: {
      x: origin.x,
      y: origin.y,
      w: opts.pad * 2 + cols * box.w + (cols - 1) * opts.gap,
      h: opts.header + rows * box.h + (rows - 1) * opts.gap + opts.pad,
    },
  };
}

/** The point where the segment from a rect's centre toward `toward` leaves the rect. */
export function edgeAnchor(r: Rect, toward: { x: number; y: number }): { x: number; y: number } {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const sx = dx === 0 ? Infinity : r.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : r.h / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: cx + dx * s, y: cy + dy * s };
}

/**
 * Lift some nodes (and everything that belongs to them) out of a canvas into
 * a new one, leaving a card for that canvas in their place. Connections
 * between lifted nodes go with them; ones that reached in from outside now
 * end at the card instead. A bare connection that would double up another is
 * dropped; one with a type, label, note or Semble link is always kept, and a
 * Semble link stays on it so removing it later still unshares it.
 */
export function liftOut(
  canvas: Pick<CanvasRecord, 'nodes' | 'edges'>,
  ids: Iterable<string>,
  card: CanvasNode,
): { inner: { nodes: CanvasNode[]; edges: CanvasEdge[] }; outer: { nodes: CanvasNode[]; edges: CanvasEdge[] } } {
  const moving = withMembers(ids, canvas.nodes);
  const known = new Set(canvas.nodes.map((n) => n.id));
  for (const id of [...moving]) if (!known.has(id)) moving.delete(id);
  const innerNodes = canvas.nodes
    .filter((n) => moving.has(n.id))
    .map((n) => {
      const out = { ...owned(n), content: { ...n.content } };
      if (out.parent && !moving.has(out.parent)) delete out.parent;
      return out;
    });
  // The card sits where the lifted nodes' top level did: in their shared group, if they had one.
  const rootParents = new Set(canvas.nodes.filter((n) => moving.has(n.id) && !(n.parent && moving.has(n.parent))).map((n) => n.parent));
  const shared = rootParents.size === 1 ? [...rootParents][0] : undefined;
  const placed: CanvasNode = { ...card };
  if (shared) placed.parent = shared;
  else delete placed.parent;
  const innerEdges: CanvasEdge[] = [];
  const outerEdges: CanvasEdge[] = [];
  const seen = new Set<string>();
  for (const e of canvas.edges) {
    const a = moving.has(e.from);
    const b = moving.has(e.to);
    if (a && b) innerEdges.push(owned(e));
    else if (!a && !b) {
      outerEdges.push(e);
      seen.add(`${e.from}>${e.to}`);
    }
  }
  for (const e of canvas.edges) {
    const a = moving.has(e.from);
    const b = moving.has(e.to);
    if (a === b) continue;
    const from = a ? placed.id : e.from;
    const to = b ? placed.id : e.to;
    const bare = !e.label?.trim() && !e.connectionType && !e.note?.trim() && !e.semble && !e.sembleBy;
    if (bare && seen.has(`${from}>${to}`)) continue;
    seen.add(`${from}>${to}`);
    outerEdges.push({ ...e, from, to });
  }
  return {
    inner: { nodes: innerNodes, edges: innerEdges },
    outer: { nodes: [...canvas.nodes.filter((n) => !moving.has(n.id)), placed], edges: outerEdges },
  };
}

/**
 * A copy that is yours: put on another canvas, a node (and any notes on it)
 * or connection from someone else's layer becomes an item of your own there.
 */
export function owned<T extends { by?: string; notes?: AttachedNote[] }>(x: T): T {
  const { by: _, ...rest } = x;
  const out = rest as T;
  if (out.notes) out.notes = out.notes.map(({ by: _b, ...a }) => a);
  return out;
}

/** Room left between what's already on a canvas and what's moved onto it. */
export const MOVE_GAP = 80;

/**
 * Take the selection (with everything in its groups) out of a canvas, to put
 * on another one. Connections between moved nodes go with them; ones that
 * cross between what moves and what stays can't, and are dropped.
 */
export function takeOut(
  canvas: Pick<CanvasRecord, 'nodes' | 'edges'>,
  ids: Iterable<string>,
): { moved: { nodes: CanvasNode[]; edges: CanvasEdge[] }; rest: { nodes: CanvasNode[]; edges: CanvasEdge[] } } {
  const moving = withMembers(ids, canvas.nodes);
  const nodes = canvas.nodes
    .filter((n) => moving.has(n.id))
    .map((n) => {
      const out = { ...n, content: { ...n.content } };
      if (out.parent && !moving.has(out.parent)) delete out.parent;
      return out;
    });
  return {
    moved: { nodes, edges: canvas.edges.filter((e) => moving.has(e.from) && moving.has(e.to)).map((e) => ({ ...e })) },
    rest: {
      nodes: canvas.nodes.filter((n) => !moving.has(n.id)),
      edges: canvas.edges.filter((e) => !moving.has(e.from) && !moving.has(e.to)),
    },
  };
}

/**
 * Put nodes taken out of one canvas onto another: to the right of what's
 * there already, tops lined up, or where they were if it's empty. Any id the
 * canvas already uses is given a fresh one.
 */
export function putInto(
  target: Pick<CanvasRecord, 'nodes' | 'edges'>,
  moved: { nodes: CanvasNode[]; edges: CanvasEdge[] },
  makeId: () => string = newId,
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  if (!moved.nodes.length) return { nodes: target.nodes, edges: target.edges };
  let dx = 0;
  let dy = 0;
  if (target.nodes.length) {
    const right = Math.max(...target.nodes.map((n) => n.x + n.w));
    const top = Math.min(...target.nodes.map((n) => n.y));
    dx = right + MOVE_GAP - Math.min(...moved.nodes.map((n) => n.x));
    dy = top - Math.min(...moved.nodes.map((n) => n.y));
  }
  const taken = new Set(target.nodes.map((n) => n.id));
  const ids = new Map<string, string>();
  for (const n of moved.nodes) {
    let id = n.id;
    while (taken.has(id)) id = makeId();
    taken.add(id);
    ids.set(n.id, id);
  }
  const edgeIds = new Set(target.edges.map((e) => e.id));
  const nodes = moved.nodes.map((n) => {
    const out: CanvasNode = { ...owned(n), id: ids.get(n.id)!, x: n.x + dx, y: n.y + dy };
    if (n.parent) out.parent = ids.get(n.parent) ?? n.parent;
    return out;
  });
  const edges = moved.edges.map((e) => {
    let id = e.id;
    while (edgeIds.has(id)) id = makeId();
    edgeIds.add(id);
    return { ...owned(e), id, from: ids.get(e.from) ?? e.from, to: ids.get(e.to) ?? e.to };
  });
  return { nodes: [...target.nodes, ...nodes], edges: [...target.edges, ...edges] };
}
