/**
 * The open canvas and your list of canvases, kept in sync with your PDS.
 * Every edit marks the canvas dirty; a short debounce then writes the whole
 * record back. Private canvases live in your epsilon space, public ones in
 * your repo (storage.ts); public writes are guarded by swapRecord so two tabs
 * can't silently overwrite each other.
 */

import { TID } from '@atproto/common-web';
import { auth, requireSession } from '../atproto/auth.svelte';
import { XrpcError } from '../atproto/xrpc';
import {
  emptyCanvas,
  fromRecord,
  group,
  groupBounds,
  newId,
  nodesInside,
  toRecord,
  type CanvasEdge,
  type CanvasNode,
  type CanvasRecord,
  type NodeContent,
} from './model';
import { storage, type Visibility } from './storage';

export type { Visibility };

export interface CanvasListing {
  rkey: string;
  name: string;
  visibility: Visibility;
  updatedAt?: string;
  nodeCount: number;
}

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error';

export const board = $state<{
  list: CanvasListing[];
  listLoaded: boolean;
  /** Set when private canvases couldn't be listed (e.g. a PDS without Spaces). */
  listWarning: string | null;
  rkey: string | null;
  visibility: Visibility;
  canvas: CanvasRecord | null;
  cid: string | null;
  status: SaveStatus;
  error: string | null;
  selected: string[];
}>({
  list: [],
  listLoaded: false,
  listWarning: null,
  rkey: null,
  visibility: 'private',
  canvas: null,
  cid: null,
  status: 'idle',
  error: null,
  selected: [],
});

const LAST_KEY = 'epsilon:lastCanvas';

/** Where a new canvas goes: private, unless this session can't use your space. */
export function defaultVisibility(): Visibility {
  const state = auth.current;
  return state.status === 'signedIn' && state.privateCanvases ? 'private' : 'public';
}

function listing(rkey: string, visibility: Visibility, value: unknown): CanvasListing {
  const rec = fromRecord(value);
  return { rkey, visibility, name: rec.name, updatedAt: rec.updatedAt ?? rec.createdAt, nodeCount: rec.nodes.length };
}

export async function loadCanvasList() {
  const ctx = requireSession();
  const [pub, priv] = await Promise.all([
    storage.public.list(ctx),
    ctx.privateCanvases
      ? storage.private.list(ctx).catch((err) => {
          console.warn('private canvases unavailable', err);
          board.listWarning = `Couldn’t read your private canvases: ${err instanceof Error ? err.message : err}`;
          return [];
        })
      : Promise.resolve([]),
  ]);
  const out = [
    ...priv.map((r) => listing(r.rkey, 'private', r.value)),
    ...pub.map((r) => listing(r.rkey, 'public', r.value)),
  ];
  out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  board.list = out;
  board.listLoaded = true;
  return out;
}

export async function openCanvas(rkey: string, visibility: Visibility) {
  await flushSave();
  const res = await storage[visibility].get(requireSession(), rkey);
  board.rkey = rkey;
  board.visibility = visibility;
  board.canvas = fromRecord(res.value);
  board.cid = res.cid ?? null;
  board.status = 'idle';
  board.error = null;
  board.selected = [];
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

export async function openLastOrFirst() {
  const list = board.listLoaded ? board.list : await loadCanvasList();
  const last = localStorage.getItem(LAST_KEY);
  const pick = list.find((c) => `${c.visibility}:${c.rkey}` === last) ?? list[0];
  if (pick) await openCanvas(pick.rkey, pick.visibility);
  else await createCanvas('My first canvas');
}

export async function createCanvas(name: string, visibility: Visibility = defaultVisibility()) {
  await flushSave();
  const rkey = TID.nextStr();
  const record = toRecord(emptyCanvas(name));
  const cid = await storage[visibility].put(requireSession(), rkey, record, null);
  board.list = [listing(rkey, visibility, record), ...board.list];
  board.rkey = rkey;
  board.visibility = visibility;
  board.canvas = fromRecord(record);
  board.cid = cid ?? null;
  board.status = 'saved';
  board.selected = [];
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

export async function deleteCanvas(rkey: string, visibility: Visibility) {
  if (board.rkey === rkey) {
    clearTimeout(timer);
    board.canvas = null;
    board.rkey = null;
  }
  await storage[visibility].delete(requireSession(), rkey);
  board.list = board.list.filter((c) => !(c.rkey === rkey && c.visibility === visibility));
}

/**
 * Move the open canvas between your space and your repo: write it to the new
 * side first, then delete it from the old one, so a failure part-way leaves a
 * copy rather than nothing.
 */
export async function setVisibility(visibility: Visibility) {
  if (!board.canvas || !board.rkey || board.visibility === visibility) return;
  await flushSave();
  const ctx = requireSession();
  const rkey = board.rkey;
  const from = board.visibility;
  const record = toRecord($state.snapshot(board.canvas) as CanvasRecord);
  const cid = await storage[visibility].put(ctx, rkey, record, null);
  await storage[from].delete(ctx, rkey);
  board.visibility = visibility;
  board.cid = cid ?? null;
  board.status = 'saved';
  const entry = board.list.find((c) => c.rkey === rkey && c.visibility === from);
  if (entry) entry.visibility = visibility;
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

// --- saving -----------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<void> | null = null;

function touch() {
  if (board.status === 'conflict') return;
  board.status = 'dirty';
  clearTimeout(timer);
  timer = setTimeout(() => void save(), 800);
}

async function save() {
  if (inflight) await inflight;
  if (!board.canvas || !board.rkey || board.status !== 'dirty') return;
  const rkey = board.rkey;
  const visibility = board.visibility;
  const record = toRecord($state.snapshot(board.canvas) as CanvasRecord);
  board.status = 'saving';
  inflight = (async () => {
    try {
      const cid = await storage[visibility].put(requireSession(), rkey, record, board.cid ?? undefined);
      if (board.rkey !== rkey) return;
      board.cid = cid ?? null;
      if (board.status === 'saving') board.status = 'saved';
      board.error = null;
      const entry = board.list.find((c) => c.rkey === rkey && c.visibility === visibility);
      if (entry) {
        entry.name = record.name;
        entry.updatedAt = record.updatedAt;
        entry.nodeCount = record.nodes.length;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof XrpcError && err.error === 'InvalidSwap') {
        board.status = 'conflict';
        board.error = 'This canvas was changed somewhere else. Reload it to keep going.';
      } else {
        board.status = 'error';
        board.error = message;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (board.status === 'error') {
            board.status = 'dirty';
            void save();
          }
        }, 5000);
      }
    } finally {
      inflight = null;
    }
  })();
  await inflight;
  if ((board.status as SaveStatus) === 'dirty') touch();
}

export async function flushSave() {
  clearTimeout(timer);
  if (board.status === 'dirty') await save();
  else if (inflight) await inflight;
}

export async function reloadCanvas() {
  if (board.rkey) {
    board.status = 'idle';
    await openCanvas(board.rkey, board.visibility);
  }
}

// --- edits --------------------------------------------------------------------

function canvas(): CanvasRecord {
  if (!board.canvas) throw new Error('No canvas open');
  return board.canvas;
}

export function renameCanvas(name: string) {
  canvas().name = name;
  touch();
}

export function addNode(content: NodeContent, at: { x: number; y: number }, size = { w: 260, h: 170 }): CanvasNode {
  const node: CanvasNode = { id: newId(), x: at.x, y: at.y, w: size.w, h: size.h, content };
  canvas().nodes.push(node);
  touch();
  return node;
}

/** Add many nodes at once (an imported collection), returning their ids in order. */
export function addNodes(items: { content: NodeContent; x: number; y: number; w: number; h: number; color?: CanvasNode['color'] }[]) {
  const nodes = items.map((i) => ({ id: newId(), ...i }));
  canvas().nodes.push(...nodes);
  touch();
  return nodes.map((n) => n.id);
}

export function findNode(id: string): CanvasNode | undefined {
  return board.canvas?.nodes.find((n) => n.id === id);
}

export function updateNode(id: string, patch: Partial<Omit<CanvasNode, 'id'>>) {
  const n = findNode(id);
  if (!n) return;
  Object.assign(n, patch);
  touch();
}

export function moveNodes(ids: string[], dx: number, dy: number) {
  for (const id of ids) {
    const n = findNode(id);
    if (n) {
      n.x += dx;
      n.y += dy;
    }
  }
  touch();
}

/** A frame and everything sitting on it, for dragging together. */
export function dragGroup(ids: string[], isFrame: (n: CanvasNode) => boolean): string[] {
  const out = new Set(ids);
  for (const id of ids) {
    const n = findNode(id);
    if (n && isFrame(n)) for (const inner of nodesInside(n, canvas().nodes, n.id)) out.add(inner.id);
  }
  return [...out];
}

/**
 * Draw a new group around some nodes (or an empty one at `at`). Frames draw in
 * the order they're stored, so it goes just behind the first frame it holds,
 * and so in front of any larger frame it sits inside.
 */
export function groupNodes(ids: string[], at?: { x: number; y: number }, isFrame?: (n: CanvasNode) => boolean): CanvasNode | null {
  const c = canvas();
  const inside = ids.map(findNode).filter((n): n is CanvasNode => !!n);
  const rect = inside.length ? groupBounds(inside) : at ? { x: at.x, y: at.y, w: 480, h: 320 } : null;
  if (!rect) return null;
  const node: CanvasNode = { id: newId(), ...rect, content: group() };
  const held = new Set(inside.filter((n) => isFrame?.(n)).map((n) => n.id));
  const first = c.nodes.findIndex((n) => held.has(n.id));
  if (first >= 0) c.nodes.splice(first, 0, node);
  else c.nodes.push(node);
  touch();
  return node;
}

export function removeNodes(ids: string[]) {
  const gone = new Set(ids);
  const c = canvas();
  c.nodes = c.nodes.filter((n) => !gone.has(n.id));
  c.edges = c.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
  board.selected = board.selected.filter((id) => !gone.has(id));
  touch();
}

export function bringToFront(id: string) {
  const c = canvas();
  const i = c.nodes.findIndex((n) => n.id === id);
  if (i < 0 || i === c.nodes.length - 1) return;
  const [n] = c.nodes.splice(i, 1);
  c.nodes.push(n);
  touch();
}

export function sendToBack(id: string) {
  const c = canvas();
  const i = c.nodes.findIndex((n) => n.id === id);
  if (i <= 0) return;
  const [n] = c.nodes.splice(i, 1);
  c.nodes.unshift(n);
  touch();
}

export function addEdge(from: string, to: string): CanvasEdge | null {
  if (from === to) return null;
  const c = canvas();
  if (c.edges.some((e) => e.from === from && e.to === to)) return null;
  const edge = { id: newId(), from, to };
  c.edges.push(edge);
  touch();
  return edge;
}

export function updateEdge(id: string, patch: Partial<Omit<CanvasEdge, 'id'>>) {
  const e = canvas().edges.find((x) => x.id === id);
  if (!e) return;
  Object.assign(e, patch);
  if (patch.label === '') delete e.label;
  touch();
}

export function removeEdge(id: string) {
  const c = canvas();
  c.edges = c.edges.filter((e) => e.id !== id);
  touch();
}
