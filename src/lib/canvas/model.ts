/**
 * The canvas as it is stored: one com.disnetdev.epsilon.canvas record per board.
 * Pure functions only, so the shape can be tested without a browser.
 */

import { parseAtUri } from '../atproto/uri';
import { CANVAS_COLLECTION, NS, POPFEED_LIST, SEMBLE_COLLECTION } from '../nsid';

export type NodeColor = 'yellow' | 'blue' | 'green' | 'pink' | 'purple' | 'gray';

/** How much a card shows: small is a title line, medium adds the summary, large shows everything. */
export type CardPreset = 'small' | 'medium' | 'large';
export const CARD_PRESETS: CardPreset[] = ['small', 'medium', 'large'];

export type NodeContent =
  | { $type: `${typeof NS}.canvas#note`; text: string }
  | { $type: `${typeof NS}.canvas#recordRef`; uri: string; cid?: string }
  | { $type: `${typeof NS}.canvas#spaceRecordRef`; uri: string }
  | { $type: `${typeof NS}.canvas#group`; label?: string }
  | { $type: `${typeof NS}.canvas#canvasRef`; rkey: string }
  | { $type: `${typeof NS}.canvas#link`; url: string };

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
}

/** A note clipped to a card: it has no place of its own and goes wherever the card does. */
export interface AttachedNote {
  id: string;
  text: string;
  /** Dealt with: kept, but out of sight unless asked for, like a resolved comment. */
  resolved?: boolean;
}

/** As many notes (resolved ones included) as one card can carry, and as long as each can be (as for a note card). */
export const ATTACHED_MAX = 50;
export const ATTACHED_TEXT_MAX = 2000;
/** As long as a note card's text can be (lexicon: maxGraphemes 2000). */
export const NOTE_TEXT_MAX = 2000;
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
  /** Drawn as one straight segment; curved when unset. */
  shape?: 'straight';
  /** Where the middle of a curved line is pulled to, square to the line between the card centres, in canvas units (route.ts). */
  bend?: number;
  /** …and along that line. */
  bendAlong?: number;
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
}

/**
 * The record as written to the PDS. Same as CanvasRecord except that nodes and
 * edges carry `key` rather than `id` (lexicon lint reserves `id`).
 */
export type StoredAttachedNote = Omit<AttachedNote, 'id'> & { key: string };
export type StoredNode = Omit<CanvasNode, 'id' | 'notes'> & { key: string; notes?: StoredAttachedNote[] };
export type StoredEdge = Omit<CanvasEdge, 'id'> & { key: string };
export interface StoredCanvasRecord extends Omit<CanvasRecord, 'nodes' | 'edges' | 'unknown'> {
  nodes: StoredNode[];
  edges: StoredEdge[];
}

export const NOTE = `${NS}.canvas#note` as const;
export const RECORD_REF = `${NS}.canvas#recordRef` as const;
export const SPACE_RECORD_REF = `${NS}.canvas#spaceRecordRef` as const;
export const GROUP = `${NS}.canvas#group` as const;
export const CANVAS_REF = `${NS}.canvas#canvasRef` as const;
export const LINK = `${NS}.canvas#link` as const;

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
 * What goes to the PDS: integers only (the atproto data model has no floats),
 * sizes clamped, and edges dropped when either end is gone.
 */
export function toRecord(canvas: CanvasRecord, now = new Date()): StoredCanvasRecord {
  const nodes = canvas.nodes.map((n) => {
    const out: StoredNode = {
      key: n.id,
      x: Math.round(n.x),
      y: Math.round(n.y),
      w: Math.max(MIN_W, Math.round(n.w)),
      h: Math.max(MIN_H, Math.round(n.h)),
      content: storedContent(n.content),
    };
    if (n.color) out.color = n.color;
    if (n.preset && n.preset !== 'large') out.preset = n.preset;
    const notes = storedNotes(n.notes);
    if (notes.length) {
      out.notes = notes;
      if (n.notesOpen) out.notesOpen = true;
    }
    return out;
  });
  const kept = canvas.unknown ?? [];
  const ids = new Set([...nodes, ...kept].map((n) => n.key));
  // A parent must exist, and following parents must never loop back.
  const parents = acyclicParents(canvas.nodes.map((n) => ({ id: n.id, parent: n.parent && ids.has(n.parent) ? n.parent : undefined })));
  nodes.forEach((out, i) => {
    const p = parents.get(canvas.nodes[i].id);
    if (p) out.parent = p;
  });
  const edges = canvas.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
    .map(storedEdge);
  return {
    $type: CANVAS_COLLECTION,
    name: canvas.name.trim() || 'Untitled canvas',
    nodes: [...nodes, ...kept],
    edges,
    createdAt: canvas.createdAt,
    updatedAt: now.toISOString(),
    explicitMembership: true,
    ...(canvas.home ? { home: canvas.home } : {}),
  };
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

/** Attached notes as stored: blank ones (a note just begun) aren't kept. */
function storedNotes(notes: AttachedNote[] | undefined): StoredAttachedNote[] {
  return (notes ?? [])
    .filter((a) => a.text.trim())
    .slice(0, ATTACHED_MAX)
    .map((a) => {
      const out: StoredAttachedNote = { key: a.id, text: [...a.text].slice(0, ATTACHED_TEXT_MAX).join('') };
      if (a.resolved) out.resolved = true;
      return out;
    });
}

/** Attached notes read off the PDS: malformed ones are dropped, and so are repeated keys. */
function readNotes(raw: unknown): AttachedNote[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AttachedNote[] = [];
  for (const x of raw) {
    const o = x as { key?: unknown; text?: unknown; resolved?: unknown } | null;
    if (!o || typeof o.key !== 'string' || typeof o.text !== 'string' || seen.has(o.key)) continue;
    seen.add(o.key);
    out.push(o.resolved === true ? { id: o.key, text: o.text, resolved: true } : { id: o.key, text: o.text });
  }
  return out;
}

function storedContent(c: NodeContent): NodeContent {
  if (c.$type !== GROUP) return { ...c };
  // An untitled group stores no label at all.
  const label = c.label?.trim();
  return label ? { $type: GROUP, label } : { $type: GROUP };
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
  const o = c as { $type?: unknown; text?: unknown; uri?: unknown; label?: unknown; rkey?: unknown; url?: unknown } | null;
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
      return typeof o.rkey === 'string' && o.rkey.length > 0;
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

function storedEdge(e: CanvasEdge): StoredEdge {
  const out: StoredEdge = { key: e.id, from: e.from, to: e.to };
  const label = e.label?.trim();
  if (label) out.label = label;
  if (e.connectionType) out.connectionType = e.connectionType;
  const note = e.note?.trim();
  if (note) out.note = [...note].slice(0, EDGE_NOTE_MAX).join('');
  if (e.semble) out.semble = e.semble;
  if (e.shape === 'straight') out.shape = 'straight';
  else {
    const bend = clampBend(e.bend);
    const along = clampBend(e.bendAlong);
    if (bend) out.bend = bend;
    if (along) out.bendAlong = along;
  }
  return out;
}

const optionalString = (o: Record<string, unknown>, k: string) => {
  if (o[k] !== undefined && typeof o[k] !== 'string') delete o[k];
};

/** Read a record off the PDS defensively: anything malformed is dropped, not fatal. */
export function fromRecord(value: unknown): CanvasRecord {
  const v = (value ?? {}) as { name?: unknown; createdAt?: unknown; updatedAt?: string; nodes?: unknown; edges?: unknown };
  // `key` on the PDS, `id` in memory.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withId = (x: unknown): any => {
    const o = (x ?? {}) as Record<string, unknown>;
    const { key, ...rest } = o;
    return { ...rest, id: typeof key === 'string' ? key : o.id };
  };
  const nodes = (Array.isArray(v.nodes) ? v.nodes.map(withId) : []).filter(
    (n): n is CanvasNode =>
      !!n &&
      typeof n.id === 'string' &&
      Number.isFinite(n.x) &&
      Number.isFinite(n.y) &&
      Number.isFinite(n.w) &&
      Number.isFinite(n.h) &&
      validContent(n.content),
  );
  for (const n of nodes) {
    if (typeof n.parent !== 'string') delete n.parent;
    if (!CARD_PRESETS.includes(n.preset as CardPreset)) delete n.preset;
    const notes = readNotes(n.notes);
    if (notes.length) n.notes = notes;
    else delete n.notes;
    if (n.notesOpen !== true || !notes.length) delete n.notesOpen;
  }
  const loopFree = acyclicParents(nodes);
  for (const n of nodes) if (loopFree.get(n.id) === undefined) delete n.parent;
  const unknown = (Array.isArray(v.nodes) ? v.nodes : []).filter(isUnknownKind);
  const ids = new Set([...nodes.map((n) => n.id), ...unknown.map((n) => n.key)]);
  const edges = (Array.isArray(v.edges) ? v.edges.map(withId) : []).filter(
    (e): e is CanvasEdge => !!e && typeof e.id === 'string' && ids.has(e.from) && ids.has(e.to),
  );
  for (const e of edges) {
    for (const k of ['label', 'connectionType', 'note', 'semble']) optionalString(e as unknown as Record<string, unknown>, k);
    if (e.shape !== 'straight') delete e.shape;
    for (const k of ['bend', 'bendAlong'] as const) {
      const v = e.shape ? undefined : clampBend(e[k]);
      if (v) e[k] = v;
      else delete e[k];
    }
  }
  return {
    $type: CANVAS_COLLECTION,
    name: typeof v.name === 'string' ? v.name : 'Untitled canvas',
    nodes,
    edges,
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
    updatedAt: v.updatedAt,
    explicitMembership: (v as { explicitMembership?: unknown }).explicitMembership === true,
    ...(typeof (v as { home?: unknown }).home === 'string' ? { home: (v as { home: string }).home } : {}),
    ...(unknown.length ? { unknown } : {}),
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Groups and Semble collections: drawn behind other nodes, and carrying their members when dragged. */
export function isFrame(n: CanvasNode): boolean {
  if (n.content.$type === GROUP) return true;
  if (n.content.$type !== RECORD_REF) return false;
  const collection = parseAtUri(n.content.uri)?.collection;
  return collection === SEMBLE_COLLECTION || collection === POPFEED_LIST;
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
      const out = { ...n, content: { ...n.content } };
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
    if (a && b) innerEdges.push({ ...e });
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
    const bare = !e.label?.trim() && !e.connectionType && !e.note?.trim() && !e.semble;
    if (bare && seen.has(`${from}>${to}`)) continue;
    seen.add(`${from}>${to}`);
    outerEdges.push({ ...e, from, to });
  }
  return {
    inner: { nodes: innerNodes, edges: innerEdges },
    outer: { nodes: [...canvas.nodes.filter((n) => !moving.has(n.id)), placed], edges: outerEdges },
  };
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
    const out: CanvasNode = { ...n, id: ids.get(n.id)!, x: n.x + dx, y: n.y + dy };
    if (n.parent) out.parent = ids.get(n.parent) ?? n.parent;
    return out;
  });
  const edges = moved.edges.map((e) => {
    let id = e.id;
    while (edgeIds.has(id)) id = makeId();
    edgeIds.add(id);
    return { ...e, id, from: ids.get(e.from) ?? e.from, to: ids.get(e.to) ?? e.to };
  });
  return { nodes: [...target.nodes, ...nodes], edges: [...target.edges, ...edges] };
}
