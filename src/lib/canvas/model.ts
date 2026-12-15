/**
 * The canvas as it is stored: one com.disnetdev.epsilon.canvas record per board.
 * Pure functions only, so the shape can be tested without a browser.
 */

import { CANVAS_COLLECTION, NS } from '../nsid';

export type NodeColor = 'yellow' | 'blue' | 'green' | 'pink' | 'purple' | 'gray';

export type NodeContent =
  | { $type: `${typeof NS}.canvas#note`; text: string }
  | { $type: `${typeof NS}.canvas#recordRef`; uri: string; cid?: string }
  | { $type: `${typeof NS}.canvas#spaceRecordRef`; uri: string };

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
}

/**
 * The record as written to the PDS. Same as CanvasRecord except that nodes and
 * edges carry `key` rather than `id` (lexicon lint reserves `id`).
 */
export type StoredNode = Omit<CanvasNode, 'id'> & { key: string };
export type StoredEdge = Omit<CanvasEdge, 'id'> & { key: string };
export interface StoredCanvasRecord extends Omit<CanvasRecord, 'nodes' | 'edges'> {
  nodes: StoredNode[];
  edges: StoredEdge[];
}

export const NOTE = `${NS}.canvas#note` as const;
export const RECORD_REF = `${NS}.canvas#recordRef` as const;
export const SPACE_RECORD_REF = `${NS}.canvas#spaceRecordRef` as const;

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

/** The key a node's content is drawn from: its record address, or null for a note. */
export function contentKey(content: NodeContent): string | null {
  return content.$type === NOTE ? null : content.uri;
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
      content: { ...n.content },
    };
    if (n.color) out.color = n.color;
    return out;
  });
  const ids = new Set(nodes.map((n) => n.key));
  const edges = canvas.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
    .map((e): StoredEdge => (e.label ? { key: e.id, from: e.from, to: e.to, label: e.label } : { key: e.id, from: e.from, to: e.to }));
  return {
    $type: CANVAS_COLLECTION,
    name: canvas.name.trim() || 'Untitled canvas',
    nodes,
    edges,
    createdAt: canvas.createdAt,
    updatedAt: now.toISOString(),
  };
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
      !!n.content &&
      (n.content.$type === NOTE
        ? typeof (n.content as { text?: unknown }).text === 'string'
        : (n.content.$type === RECORD_REF || n.content.$type === SPACE_RECORD_REF) &&
          typeof (n.content as { uri?: unknown }).uri === 'string'),
  );
  const ids = new Set(nodes.map((n) => n.id));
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
