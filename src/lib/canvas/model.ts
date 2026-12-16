/**
 * The canvas as it is stored: one com.disnetdev.epsilon.canvas record per board.
 * Pure functions only, so the shape can be tested without a browser.
 */

import { CANVAS_COLLECTION, NS } from '../nsid';

export type NodeColor = 'yellow' | 'blue' | 'green' | 'pink' | 'purple' | 'gray';

export type NodeContent =
  | { $type: `${typeof NS}.canvas#note`; text: string }
  | { $type: `${typeof NS}.canvas#recordRef`; uri: string; cid?: string }
  | { $type: `${typeof NS}.canvas#spaceRecordRef`; uri: string }
  | { $type: `${typeof NS}.canvas#group`; label?: string };

export interface CanvasNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color?: NodeColor;
  content: NodeContent;
}

export interface CanvasEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface CanvasRecord {
  $type: typeof CANVAS_COLLECTION;
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  createdAt: string;
  updatedAt?: string;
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
export type StoredNode = Omit<CanvasNode, 'id'> & { key: string };
export type StoredEdge = Omit<CanvasEdge, 'id'> & { key: string };
export interface StoredCanvasRecord extends Omit<CanvasRecord, 'nodes' | 'edges' | 'unknown'> {
  nodes: StoredNode[];
  edges: StoredEdge[];
}

export const NOTE = `${NS}.canvas#note` as const;
export const RECORD_REF = `${NS}.canvas#recordRef` as const;
export const SPACE_RECORD_REF = `${NS}.canvas#spaceRecordRef` as const;
export const GROUP = `${NS}.canvas#group` as const;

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
    return out;
  });
  const kept = canvas.unknown ?? [];
  const ids = new Set([...nodes, ...kept].map((n) => n.key));
  const edges = canvas.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
    .map((e): StoredEdge => (e.label ? { key: e.id, from: e.from, to: e.to, label: e.label } : { key: e.id, from: e.from, to: e.to }));
  return {
    $type: CANVAS_COLLECTION,
    name: canvas.name.trim() || 'Untitled canvas',
    nodes: [...nodes, ...kept],
    edges,
    createdAt: canvas.createdAt,
    updatedAt: now.toISOString(),
  };
}

function storedContent(c: NodeContent): NodeContent {
  if (c.$type !== GROUP) return { ...c };
  // An untitled group stores no label at all.
  const label = c.label?.trim();
  return label ? { $type: GROUP, label } : { $type: GROUP };
}

const KNOWN: unknown[] = [NOTE, RECORD_REF, SPACE_RECORD_REF, GROUP];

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
  const o = c as { $type?: unknown; text?: unknown; uri?: unknown; label?: unknown } | null;
  if (!o || typeof o !== 'object') return false;
  switch (o.$type) {
    case NOTE:
      return typeof o.text === 'string';
    case RECORD_REF:
    case SPACE_RECORD_REF:
      return typeof o.uri === 'string';
    case GROUP:
      return o.label === undefined || typeof o.label === 'string';
    default:
      return false;
  }
}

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
  const unknown = (Array.isArray(v.nodes) ? v.nodes : []).filter(isUnknownKind);
  const ids = new Set([...nodes.map((n) => n.id), ...unknown.map((n) => n.key)]);
  const edges = (Array.isArray(v.edges) ? v.edges.map(withId) : []).filter(
    (e): e is CanvasEdge => !!e && typeof e.id === 'string' && ids.has(e.from) && ids.has(e.to),
  );
  return {
    $type: CANVAS_COLLECTION,
    name: typeof v.name === 'string' ? v.name : 'Untitled canvas',
    nodes,
    edges,
    createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
    updatedAt: v.updatedAt,
    ...(unknown.length ? { unknown } : {}),
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Nodes whose centre sits inside a frame: they move with it. */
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
