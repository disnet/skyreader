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
  isFrame,
  liftOut,
  adoptByPosition,
  putInto,
  takeOut,
  newId,
  withMembers,
  GROUP,
  type CanvasNode,
  type Rect,
  type CanvasRecord,
  type NodeColor,
} from './model';
import { fromRecord, toRecord } from './record';
import {
  addNode,
  board,
  canvasHooks,
  deleteCanvas,
  edgeHooks,
  ensureSaved,
  findNode,
  renameCanvas,
  frameAtPoint,
  listing,
  openCanvas,
  replaceContents,
  updateNode,
  writeNewCanvas,
  type CanvasListing,
  type Crumb,
  type Visibility,
} from './store.svelte';
import { storage } from './storage';
import { ui } from '../ui.svelte';
import { XrpcError } from '../atproto/xrpc';
import { arrival, fillView, fitView, flyTo, reducedMotion, startDive, view, viewCenter, type Camera } from './view.svelte';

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
    { rkey: board.rkey, visibility: board.visibility, name: board.canvas.name, view: { x: view.x, y: view.y, zoom: view.zoom } },
  ];
}

// --- zooming in and out ------------------------------------------------------

/** The card's map sits this far inside its edge (its 1px border and 8px padding, CanvasCard.svelte). */
const MAP_INSET = 9;
/** Room around the drawn nodes inside the map, as a share of their larger side (CanvasCard.svelte). */
export const MAP_PAD = 0.05;
/**
 * The least of a canvas a card's map shows, in its own units: about what fits
 * on a screen when it's opened (fitView zooms in no further than 120%). A
 * canvas with a note or two is drawn at the size it will really appear, rather
 * than blown up to fill the card, so going in doesn't overshoot and shrink back.
 */
const MAP_MIN = { w: 1100, h: 720 };

/** The part of a canvas its card's map shows: its nodes with some room around, and never less than MAP_MIN. */
export function mapBox(b: NonNullable<Preview['bounds']>): Rect {
  const pad = Math.max(b.w, b.h) * MAP_PAD;
  const w = Math.max(b.w + pad * 2, MAP_MIN.w);
  const h = Math.max(b.h + pad * 2, MAP_MIN.h);
  return { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
}
/** How long the camera takes to move into a card, and to settle on the other side. */
const ZOOM_IN_MS = 380;

/**
 * Where a canvas's own coordinates land on its card, in the outer canvas's
 * units: a point p is drawn at (ox + s·p.x, oy + s·p.y). Null when it's empty.
 */
export function cardMapping(card: Rect, b: Preview['bounds']): { s: number; ox: number; oy: number } | null {
  if (!b) return null;
  const vb = mapBox(b);
  const area = { x: card.x + MAP_INSET, y: card.y + MAP_INSET, w: card.w - MAP_INSET * 2, h: card.h - MAP_INSET * 2 };
  if (area.w <= 0 || area.h <= 0) return null;
  const s = Math.min(area.w / vb.w, area.h / vb.h);
  return { s, ox: area.x + (area.w - vb.w * s) / 2 - vb.x * s, oy: area.y + (area.h - vb.h * s) / 2 - vb.y * s };
}

/** A camera on the outer canvas, seen from inside a card: the same picture, in the inner canvas's units. */
export const inward = (c: Camera, m: { s: number; ox: number; oy: number }): Camera => ({
  zoom: c.zoom * m.s,
  x: c.x + c.zoom * m.ox,
  y: c.y + c.zoom * m.oy,
});

/** The reverse: a camera inside a card, as the outer canvas would show the same picture. */
export const outward = (c: Camera, m: { s: number; ox: number; oy: number }): Camera => {
  const zoom = c.zoom / m.s;
  return { zoom, x: c.x - zoom * m.ox, y: c.y - zoom * m.oy };
};

/** The card on the open canvas for this canvas: the one chosen, else the first. */
function cardFor(rkey: string, cardId?: string): CanvasNode | undefined {
  const chosen = cardId ? findNode(cardId) : undefined;
  if (chosen?.content.$type === CANVAS_REF && chosen.content.rkey === rkey) return chosen;
  return board.canvas?.nodes.find((n) => n.content.$type === CANVAS_REF && n.content.rkey === rkey);
}

/**
 * Open the canvas behind a card by flying into it: the camera dives until the
 * card fills the screen, then the canvas inside takes over exactly where its
 * map was drawn and settles to show all of it.
 */
async function zoomInto(card: CanvasNode | undefined, rkey: string, visibility: CanvasListing['visibility'], trail: Crumb[]) {
  const before = trail.at(-1)?.view ?? { x: view.x, y: view.y, zoom: view.zoom };
  // Its selection outline and toolbar would ride along into the dive.
  board.selected = [];
  const rect = card ? { x: card.x, y: card.y, w: card.w, h: card.h } : null;
  // The map the card is drawing now, which may be older than what's stored: the picture to carry on from.
  const shown = previews.get(rkey);
  const landed = rect && !reducedMotion() ? flyTo(fillView(rect), ZOOM_IN_MS) : Promise.resolve();
  const endDive = rect ? startDive() : () => {};
  try {
    await openCanvas(rkey, visibility, trail, {
      settled: landed,
      place: (incoming) => {
        const to = fitView(incoming.nodes);
        const bounds = shown?.state === 'ok' ? shown.preview.bounds : previewOf(incoming).bounds;
        const m = rect ? cardMapping(rect, bounds) : null;
        arrival.next = { rkey, from: m ? inward(view, m) : to, to };
      },
    });
  } catch (err) {
    // Couldn't open it: back out to where things were.
    endDive();
    void flyTo(before, 200);
    throw err;
  }
  // If this dive opened the canvas, its arrival has started a dive of its own by now; otherwise nothing lands from it.
  endDive();
}

/** Set while going into a card, so a second double-click doesn't start another dive from halfway in. */
let entering = false;

/** Go inside the canvas a card points at; `cardId` is the card used, to dive into that one. */
export async function enterCanvas(rkey: string, cardId?: string) {
  const entry = listingFor(rkey);
  if (!entry || rkey === board.rkey || entering) return;
  entering = true;
  try {
    // A rename from its card still being written: open what it wrote, not what was there before.
    await renames.get(rkey);
    // Already on the way in (a card pointing back up): climb back to it rather than loop the trail.
    const at = board.trail.findIndex((c) => c.rkey === rkey);
    if (at >= 0) return await backTo(at);
    await zoomInto(cardFor(rkey, cardId), entry.rkey, entry.visibility, here());
  } finally {
    entering = false;
  }
}

/**
 * Climb back out to the canvas at this place in the trail. The camera starts
 * zoomed into the card you came out of, showing what you were just looking
 * at, and pulls back to where you were on the outer canvas.
 */
export async function backTo(index: number) {
  const crumb = board.trail[index];
  if (!crumb) return;
  const entry = listingFor(crumb.rkey);
  await renames.get(crumb.rkey);
  // The canvas one step in from the one we're going to: its card is what we come out of.
  const via = board.trail[index + 1]?.rkey ?? board.rkey;
  await openCanvas(crumb.rkey, entry?.visibility ?? crumb.visibility, $state.snapshot(board.trail.slice(0, index)) as Crumb[], {
    place: (incoming) => {
      const to = crumb.view ?? fitView(incoming.nodes);
      const card = incoming.nodes.find((n) => n.content.$type === CANVAS_REF && n.content.rkey === via);
      let from = to;
      if (card) {
        // Coming straight out of the open canvas, what's on screen now carries on as its map.
        const m = via === board.rkey && board.canvas ? cardMapping(card, previewOf(board.canvas).bounds) : null;
        from = m ? outward(view, m) : fillView(card);
      }
      arrival.next = { rkey: crumb.rkey, from, to };
    },
  });
}

/** Put a card for one of your canvases in the middle of the view, or centred on `at`. */
export function placeCanvas(rkey: string, at?: { x: number; y: number }): CanvasNode | null {
  if (!board.canvas || rkey === board.rkey) return null;
  const c = at ?? viewCenter();
  const corner = { x: c.x - CANVAS_CARD.w / 2, y: c.y - CANVAS_CARD.h / 2 };
  const spot = at ? corner : freeSpot(corner, CANVAS_CARD, board.canvas.nodes);
  const n = addNode(canvasRef(rkey), spot, CANVAS_CARD);
  const host = frameAtPoint({ x: spot.x + CANVAS_CARD.w / 2, y: spot.y + CANVAS_CARD.h / 2 }, new Set([n.id]));
  if (host) updateNode(n.id, { parent: host.id });
  board.selected = [n.id];
  return n;
}

/** Make an empty canvas, put its card here (centred on `at`, or mid-view), and go inside it. */
export async function newCanvasInside(at?: { x: number; y: number }) {
  if (!board.canvas) return;
  await ensureSaved();
  const from = board.rkey;
  const parent = here();
  const { rkey, visibility } = await writeNewCanvas('Untitled canvas', undefined, { nodes: [], edges: [], home: from ?? undefined });
  // Moved on to another canvas meanwhile: the new one is in the canvases menu, but gets no card there.
  if (board.rkey !== from) return;
  // Only go in once the card is saved, so the way back leads to it.
  const card = placeCanvas(rkey, at);
  await ensureSaved();
  await zoomInto(card ?? undefined, rkey, visibility, parent);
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
  const home = from ?? undefined;
  const { rkey, record, visibility } = await writeNewCanvas(name, undefined, { ...inner, home });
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
    written = toRecord({ ...emptyCanvas(name), createdAt: record.createdAt, home, ...inner });
    await storage[visibility].put(requireSession(), rkey, written);
  }
  previews.set(rkey, { state: 'ok', preview: previewOf(fromRecord(written)) });
  board.selected = [card.id];
  // Canvases that lived here and were lifted along now live in the new one.
  void rehome(cardsIn(fromRecord(written).nodes), from, rkey);
  return card;
}

/**
 * Move the selection (with everything in its groups) onto another of your
 * canvases, beside what's there already. That canvas is written first, so if
 * it fails nothing here has changed. Connections from what moves to what
 * stays are dropped.
 */
export async function moveSelectionTo(rkey: string, visibility: Visibility): Promise<boolean> {
  const entry = board.list.find((c) => c.rkey === rkey && c.visibility === visibility);
  const from = board.rkey;
  const fromVisibility = board.visibility;
  const selected = [...board.selected];
  if (!board.canvas || !from || !entry || rkey === from || !selected.length) return false;
  // Not from a canvas that can't save: the moved nodes would end up in both.
  await ensureSaved();
  // A rename from its card still being written would be lost under this write.
  await renames.get(rkey);
  if (board.rkey !== from || !board.canvas) return false;
  const { moved } = takeOut($state.snapshot(board.canvas) as CanvasRecord, selected);
  if (!moved.nodes.length) return false;
  const ctx = requireSession();
  const store = storage[entry.visibility];
  let written: CanvasRecord | null = null;
  for (let tries = 0; !written; tries++) {
    if (tries > 3) throw new Error('That canvas kept changing while things were being moved. Try again.');
    const res = await store.get(ctx, rkey);
    const base = fromRecord(res.value);
    // Saved before membership was stored: keep where things sit as what holds them, as opening it would.
    if (!base.explicitMembership) adoptByPosition(base.nodes);
    const record = toRecord({ ...base, ...putInto(base, moved) }, new Date(), res.value, base);
    try {
      await store.put(ctx, rkey, record, res.cid ?? undefined);
      written = fromRecord(record);
    } catch (err) {
      // Changed elsewhere since it was read: read it again and put them beside what's there now.
      if (!(err instanceof XrpcError && err.error === 'InvalidSwap')) throw err;
    }
  }
  entry.nodeCount = written.nodes.length;
  entry.updatedAt = written.updatedAt;
  // Canvases that lived here and moved along now live there.
  void rehome(cardsIn(moved.nodes), from, rkey);
  previews.set(rkey, { state: 'ok', preview: previewOf(written) });
  // Take out exactly what was written, so nothing ends up in both or in neither.
  const gone = new Set(moved.nodes.map((n) => n.id));
  if (board.rkey === from && board.canvas) {
    const { rest } = removed($state.snapshot(board.canvas) as CanvasRecord, gone);
    edgeHooks.removed(board.canvas.edges.filter((e) => gone.has(e.from) !== gone.has(e.to)));
    replaceContents(rest.nodes, rest.edges);
    board.selected = [];
    await ensureSaved();
  } else {
    // Moved on to another canvas meanwhile (it was saved on the way out): take them out of the stored one.
    const src = storage[fromVisibility];
    const res = await src.get(ctx, from);
    const before = fromRecord(res.value);
    await src.put(ctx, from, toRecord({ ...before, ...removed(before, gone).rest }, new Date(), res.value, before), res.cid ?? undefined);
  }
  return true;
}

/** A canvas without these nodes and their connections; anything they held is let go. */
function removed(canvas: Pick<CanvasRecord, 'nodes' | 'edges'>, gone: Set<string>) {
  const nodes = canvas.nodes
    .filter((n) => !gone.has(n.id))
    .map((n) => {
      if (!n.parent || !gone.has(n.parent)) return n;
      const out = { ...n };
      delete out.parent;
      return out;
    });
  return { rest: { nodes, edges: canvas.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) } };
}

/** Whether a node is a card for another canvas. */
export function isCanvasCard(n: CanvasNode): n is CanvasNode & { content: { $type: typeof CANVAS_REF; rkey: string } } {
  return n.content.$type === CANVAS_REF;
}

/**
 * Rename another of your canvases from its card. Only the name changes: the
 * stored record is read fresh and written back with everything else as it was.
 */
export async function renameNested(rkey: string, name: string) {
  const entry = listingFor(rkey);
  const clean = name.trim();
  if (!entry || !clean || clean === entry.name) return;
  // A card for the canvas that's open: that's an ordinary rename of it.
  if (rkey === board.rkey) return renameCanvas(clean);
  const before = entry.name;
  entry.name = clean;
  for (const c of board.trail) if (c.rkey === rkey) c.name = clean;
  const write = writeName(rkey, entry, clean, before);
  renames.set(rkey, write.catch(() => {}));
  try {
    await write;
  } finally {
    renames.delete(rkey);
  }
}

/** Renames from a card still being written, so opening that canvas can wait for them. */
const renames = new Map<string, Promise<void>>();

async function writeName(rkey: string, entry: CanvasListing, clean: string, before: string) {
  try {
    const ctx = requireSession();
    const res = await storage[entry.visibility].get(ctx, rkey);
    const value = { ...(res.value as Record<string, unknown>), name: clean, nameAt: Date.now(), updatedAt: new Date().toISOString() };
    await storage[entry.visibility].put(ctx, rkey, value, res.cid ?? undefined);
    entry.updatedAt = value.updatedAt;
    const p = previews.get(rkey);
    if (p?.state === 'ok') previews.set(rkey, { state: 'ok', preview: { ...p.preview, name: clean } });
  } catch (err) {
    entry.name = before;
    for (const c of board.trail) if (c.rkey === rkey) c.name = before;
    throw err;
  }
}

// --- where a canvas lives ------------------------------------------------------

/**
 * A canvas made inside another lives there, like a note does (its record's
 * `home`). Taking its last card off its home deletes it, with the canvases
 * that live in it; undo writes them all back. A card for it anywhere else, or
 * for a canvas with no home, is only a reference: taking it off leaves the canvas be.
 */

/** The canvases that cards among these nodes open. */
function cardsIn(nodes: CanvasNode[]): string[] {
  return nodes.flatMap((n) => (n.content.$type === CANVAS_REF ? [n.content.rkey] : []));
}

/** Move the canvases that lived in `from` to live in `to`, as when their cards are moved there. */
async function rehome(rkeys: string[], from: string | null, to: string) {
  for (const rkey of new Set(rkeys)) {
    const entry = listingFor(rkey);
    if (!entry || !from || entry.home !== from) continue;
    // Into a canvas that lives inside it (a card moved down into its own child): homes would loop. It keeps its home.
    if (withResidents(rkey).includes(to)) continue;
    try {
      await renames.get(rkey);
      const ctx = requireSession();
      const res = await storage[entry.visibility].get(ctx, rkey);
      await storage[entry.visibility].put(ctx, rkey, { ...(res.value as Record<string, unknown>), home: to }, res.cid ?? undefined);
      entry.home = to;
    } catch (err) {
      console.warn('couldn’t move where a canvas lives', rkey, err);
      ui.canvasError = `Couldn’t move where “${entry.name}” lives: ${err instanceof Error ? err.message : err}`;
    }
  }
}

/** A canvas deleted with its card: what it held, so undo can write it back. */
interface Discarded {
  rkey: string;
  visibility: Visibility;
  value: unknown;
}

/** Canvases deleted because a card was taken off, by the card's canvas: it and those that lived in it. */
const discarded = new Map<string, Discarded[]>();

/** Deletes and restores run one at a time, in order, so an undo waits for the delete it undoes. */
let tidying: Promise<void> = Promise.resolve();
function queue(job: () => Promise<void>) {
  tidying = tidying.then(job).catch((err) => {
    console.warn('couldn’t delete or restore a canvas', err);
    ui.canvasError = `Couldn’t delete or restore a canvas: ${err instanceof Error ? err.message : err}`;
  });
}

const hasCardFor = (rkey: string) => !!board.canvas?.nodes.some((n) => n.content.$type === CANVAS_REF && n.content.rkey === rkey);
const inUse = (rkey: string) => rkey === board.rkey || board.trail.some((c) => c.rkey === rkey);

/** A canvas and every canvas living in it, however deep. */
function withResidents(rkey: string): string[] {
  const out = [rkey];
  for (let i = 0; i < out.length; i++) for (const c of board.list) if (c.home === out[i] && !out.includes(c.rkey)) out.push(c.rkey);
  return out;
}

/** The canvases to delete with this one: those living in it, less any with a card on the open canvas (or open, or on the way in). */
function goingWith(rkey: string): string[] {
  const out = [rkey];
  for (let i = 0; i < out.length; i++)
    for (const c of board.list)
      if (c.home === out[i] && c.visibility !== 'shared' && !out.includes(c.rkey) && !hasCardFor(c.rkey) && !inUse(c.rkey)) out.push(c.rkey);
  return out;
}

canvasHooks.cardsGone = (rkeys) => {
  const from = board.rkey;
  for (const rkey of rkeys) {
    // A shared canvas is never deleted along with a card: that would delete it for every member.
    if (!from || listingFor(rkey)?.home !== from || listingFor(rkey)?.visibility === 'shared') continue;
    queue(async () => {
      // Its card came back (undo), or it's open or on the way in.
      if ((board.rkey === from && hasCardFor(rkey)) || inUse(rkey)) return;
      // The card's removal must be saved first, or a reload would bring back a card for nothing.
      if (board.rkey === from) await ensureSaved();
      if ((board.rkey === from && hasCardFor(rkey)) || inUse(rkey)) return;
      const ctx = requireSession();
      const gone: Discarded[] = [];
      for (const r of goingWith(rkey)) {
        const entry = listingFor(r);
        if (!entry || inUse(r)) continue;
        await renames.get(r);
        let value: Record<string, unknown>;
        try {
          value = (await storage[entry.visibility].get(ctx, r)).value as Record<string, unknown>;
        } catch (err) {
          if (err instanceof XrpcError && (err.error === 'RecordNotFound' || err.status === 404)) continue;
          throw err;
        }
        const edges = fromRecord(value).edges;
        await deleteCanvas(r, entry.visibility);
        previews.delete(r);
        // Its shared connections leave Semble with it, and come back unshared, as undo does on a canvas.
        edgeHooks.removed(edges);
        const kept = Array.isArray(value.edges)
          ? value.edges.map((e) => {
              const { semble: _, ...rest } = e as Record<string, unknown>;
              // One added from Semble stayed there, so it comes back as it was.
              return rest.sembleBy ? e : rest;
            })
          : value.edges;
        gone.push({ rkey: r, visibility: entry.visibility, value: { ...value, edges: kept } });
        discarded.set(rkey, gone);
      }
    });
  }
};

/** Undo brought back the card for a canvas deleted with it: write it back, and what lived in it, under the same keys. */
canvasHooks.cardsBack = (rkeys) => {
  for (const rkey of rkeys) {
    queue(async () => {
      const gone = discarded.get(rkey);
      if (!gone) return;
      const ctx = requireSession();
      // Each is let go only once it's written back, so a failed write can be undone again.
      while (gone.length) {
        const g = gone[0];
        await storage[g.visibility].put(ctx, g.rkey, g.value, null);
        gone.shift();
        if (!listingFor(g.rkey)) board.list = [listing(g.rkey, g.visibility, g.value), ...board.list];
        previews.set(g.rkey, { state: 'ok', preview: previewOf(fromRecord(g.value)) });
      }
      discarded.delete(rkey);
    });
  }
};
