/**
 * Canvases inside canvases. A canvas card (a `#canvasRef` node) names another
 * of your canvases by record key; opening it goes inside, and the trail of
 * canvases you came through shows in the top bar to climb back out.
 */

import { SvelteMap } from 'svelte/reactivity';
import { requireSession } from '../atproto/auth.svelte';
import { freeSpot } from './insert';
import {
  CANVAS_CARD,
  CANVAS_REF,
  canvasRef,
  emptyCanvas,
  fromRecord,
  toRecord,
  isFrame,
  liftOut,
  newId,
  withMembers,
  GROUP,
  type CanvasNode,
  type CanvasRecord,
  type NodeColor,
} from './model';
import {
  addNode,
  board,
  canvasHooks,
  ensureSaved,
  frameAtPoint,
  openCanvas,
  replaceContents,
  updateNode,
  writeNewCanvas,
  type CanvasListing,
  type Crumb,
} from './store.svelte';
import { storage } from './storage';
import { viewCenter } from './view.svelte';

/** A sketch of a canvas: where its nodes sit, for drawing a small map of it on its card. */
export interface Preview {
  name: string;
  count: number;
  /** In the canvas's own units; the card scales them to fit. */
  bounds: { x: number; y: number; w: number; h: number } | null;
  boxes: { x: number; y: number; w: number; h: number; frame: boolean; color?: NodeColor }[];
}

/** Drawing more than this many boxes on a small card adds nothing. */
const MAX_BOXES = 300;

export function previewOf(canvas: Pick<CanvasRecord, 'name' | 'nodes'>): Preview {
  const nodes = canvas.nodes.slice(0, MAX_BOXES);
  const boxes = nodes.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h, frame: isFrame(n), color: n.color }));
  if (!boxes.length) return { name: canvas.name, count: 0, bounds: null, boxes };
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const w = Math.max(...boxes.map((b) => b.x + b.w)) - x;
  const h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
  return { name: canvas.name, count: canvas.nodes.length, bounds: { x, y, w, h }, boxes };
}

type PreviewState = { state: 'loading' } | { state: 'ok'; preview: Preview } | { state: 'error'; message: string };

const previews = new SvelteMap<string, PreviewState>();

// Coming back out of a canvas, its card shows what you left there, without fetching it again.
canvasHooks.left = (rkey, canvas) => {
  previews.set(rkey, { state: 'ok', preview: previewOf(canvas) });
};

/** Your canvas with this key, as listed: which side it's on, its name and size. */
export function listingFor(rkey: string): CanvasListing | undefined {
  return board.list.find((c) => c.rkey === rkey);
}

/** The name shown above a canvas card: none until it's been given one. */
export function canvasTitle(rkey: string): string | null {
  const name = listingFor(rkey)?.name.trim();
  return name && name !== 'Untitled canvas' ? name : null;
}

/** The sketch for a canvas card, fetched once and kept. */
export function preview(rkey: string): PreviewState {
  const have = previews.get(rkey);
  if (have) return have;
  const entry = listingFor(rkey);
  if (!entry) return { state: 'error', message: 'Not found' };
  const loading: PreviewState = { state: 'loading' };
  // Set outside the read that asked, so drawing doesn't write state it depends on.
  queueMicrotask(() => {
    if (previews.has(rkey)) return;
    previews.set(rkey, loading);
    storage[entry.visibility]
      .get(requireSession(), rkey)
      .then((res) => previews.set(rkey, { state: 'ok', preview: previewOf(fromRecord(res.value)) }))
      .catch((err) => previews.set(rkey, { state: 'error', message: err instanceof Error ? err.message : String(err) }));
  });
  return loading;
}

function here(): Crumb[] {
  if (!board.rkey || !board.canvas) return [];
  return [
    ...($state.snapshot(board.trail) as Crumb[]),
    { rkey: board.rkey, visibility: board.visibility, name: board.canvas.name },
  ];
}

/** Go inside the canvas a card points at. */
export async function enterCanvas(rkey: string) {
  const entry = listingFor(rkey);
  if (!entry || rkey === board.rkey) return;
  // Already on the way in (a card pointing back up): climb back to it rather than loop the trail.
  const at = board.trail.findIndex((c) => c.rkey === rkey);
  if (at >= 0) return backTo(at);
  await openCanvas(entry.rkey, entry.visibility, here());
}

/** Climb back out to the canvas at this place in the trail. */
export async function backTo(index: number) {
  const crumb = board.trail[index];
  if (!crumb) return;
  const entry = listingFor(crumb.rkey);
  await openCanvas(crumb.rkey, entry?.visibility ?? crumb.visibility, $state.snapshot(board.trail.slice(0, index)) as Crumb[]);
}

/** Put a card for one of your canvases in the middle of the view. */
export function placeCanvas(rkey: string): CanvasNode | null {
  if (!board.canvas || rkey === board.rkey) return null;
  const c = viewCenter();
  const spot = freeSpot({ x: c.x - CANVAS_CARD.w / 2, y: c.y - CANVAS_CARD.h / 2 }, CANVAS_CARD, board.canvas.nodes);
  const n = addNode(canvasRef(rkey), spot, CANVAS_CARD);
  const host = frameAtPoint({ x: spot.x + CANVAS_CARD.w / 2, y: spot.y + CANVAS_CARD.h / 2 }, new Set([n.id]));
  if (host) updateNode(n.id, { parent: host.id });
  board.selected = [n.id];
  return n;
}

/** Make an empty canvas, put its card here, and go inside it. */
export async function newCanvasInside() {
  if (!board.canvas) return;
  await ensureSaved();
  const from = board.rkey;
  const parent = here();
  const { rkey, visibility } = await writeNewCanvas('Untitled canvas');
  // Moved on to another canvas meanwhile: the new one is in the canvases menu, but gets no card there.
  if (board.rkey !== from) return;
  placeCanvas(rkey);
  // Only go in once the card is saved, so the way back leads to it.
  await ensureSaved();
  await openCanvas(rkey, visibility, parent);
}

/**
 * Move the selection (with everything in its groups) into a new canvas, and
 * leave a card for it where it was. The new canvas is written first, so if
 * that fails nothing here has changed.
 */
export async function liftSelection(): Promise<CanvasNode | null> {
  const c = board.canvas;
  if (!c || !board.selected.length) return null;
  // Not on a canvas that can't save: the lifted nodes would end up in both.
  await ensureSaved();
  const snapshot = $state.snapshot(c) as CanvasRecord;
  const moving = withMembers(board.selected, snapshot.nodes);
  const lifted = snapshot.nodes.filter((n) => moving.has(n.id));
  if (!lifted.length) return null;
  // A single group lifted out names the canvas it becomes.
  const roots = lifted.filter((n) => !(n.parent && moving.has(n.parent)));
  const only = roots.length === 1 ? roots[0].content : null;
  const name = (only?.$type === GROUP && only.label?.trim()) || 'Untitled canvas';
  const minX = Math.min(...lifted.map((n) => n.x));
  const minY = Math.min(...lifted.map((n) => n.y));
  const maxX = Math.max(...lifted.map((n) => n.x + n.w));
  const maxY = Math.max(...lifted.map((n) => n.y + n.h));
  const card: CanvasNode = {
    id: newId(),
    x: (minX + maxX) / 2 - CANVAS_CARD.w / 2,
    y: (minY + maxY) / 2 - CANVAS_CARD.h / 2,
    ...CANVAS_CARD,
    content: canvasRef('pending'),
  };
  let { inner } = liftOut(snapshot, board.selected, card);
  const from = board.rkey;
  const { rkey, record, visibility } = await writeNewCanvas(name, undefined, inner);
  let written = record;
  // Things may have changed while it was being written (a note typed in, one dropped into the
  // group): lift from what's here now, and write the new canvas again until it holds all of it.
  for (let tries = 0; ; tries++) {
    if (board.rkey !== from || !board.canvas) return null;
    const now = liftOut($state.snapshot(board.canvas) as CanvasRecord, [...moving], { ...card, content: canvasRef(rkey) });
    if (JSON.stringify(now.inner) === JSON.stringify(inner)) {
      replaceContents(now.outer.nodes, now.outer.edges);
      break;
    }
    if (tries >= 3) throw new Error('The canvas kept changing while it was being moved. Try again.');
    inner = now.inner;
    written = toRecord({ ...emptyCanvas(name), createdAt: record.createdAt, ...inner });
    await storage[visibility].put(requireSession(), rkey, written);
  }
  previews.set(rkey, { state: 'ok', preview: previewOf(fromRecord(written)) });
  board.selected = [card.id];
  return card;
}

/** Whether a node is a card for another canvas. */
export function isCanvasCard(n: CanvasNode): n is CanvasNode & { content: { $type: typeof CANVAS_REF; rkey: string } } {
  return n.content.$type === CANVAS_REF;
}
