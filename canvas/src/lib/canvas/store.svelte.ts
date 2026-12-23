/**
 * The open canvas and your list of canvases, kept in sync with your PDS.
 * Every edit marks the canvas dirty; a short debounce then writes the whole
 * record back. Private canvases live in your canvas space (storage.ts), where
 * writes are last-write-wins (Spaces have no swapRecord yet). A shared canvas is your layer in its
 * own member space, merged with every other member's layer (shared.ts,
 * record.ts); while one is open, other members' changes are polled for and
 * merged in.
 */

import { arrival } from './view.svelte';
import { TID } from '@atproto/common-web';
import { requireSession } from '../atproto/auth.svelte';
import { XrpcError } from '../atproto/xrpc';
import {
  emptyCanvas,
  adoptByPosition,
  frameAt,
  group,
  groupBounds,
  isFrame,
  withMembers,
  newId,
  ATTACHED_MAX,
  CANVAS_REF,
  type AttachedNote,
  type CanvasEdge,
  type CanvasNode,
  type CanvasRecord,
  type NodeContent,
} from './model';
import { exampleCanvas, EXAMPLE_NAME } from './example';
import { fromRecord, mergeLayers, toRecord } from './record';
import { rankAt } from './rank';
import { sharedAuthority, storage, type Visibility } from './storage';
import { createSharedSpace, getOwnLayer, listMembers, listWriters, membersIn, putOwnLayer, readLayerOf, type Ctx, type Writer } from './shared';

export type { Visibility };

export interface CanvasListing {
  rkey: string;
  name: string;
  visibility: Visibility;
  updatedAt?: string;
  nodeCount: number;
  /** The canvas it was made inside, which it lives in (model.ts CanvasRecord.home). */
  home?: string;
  /** A shared canvas: whose space it's in (you, if you shared it). */
  authority?: string;
}

/** A canvas you came from, on the way into the one that's open. */
export interface Crumb {
  rkey: string;
  visibility: Visibility;
  name: string;
  /** Where the camera was on it, to return there. */
  view?: { x: number; y: number; zoom: number };
}

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error';

export const board = $state<{
  list: CanvasListing[];
  listLoaded: boolean;
  /** Set when private canvases couldn't be listed (e.g. a PDS without Spaces). */
  listWarning: string | null;
  /** Set when other members' changes to the open shared canvas couldn't be read. */
  syncWarning: string | null;
  rkey: string | null;
  visibility: Visibility;
  canvas: CanvasRecord | null;
  cid: string | null;
  status: SaveStatus;
  error: string | null;
  selected: string[];
  /** The canvases above this one, outermost first, when it was opened from a card on them. */
  trail: Crumb[];
  /** On a shared canvas: everyone else in it (DIDs), as last heard, for mentioning them. */
  members: string[];
}>({
  list: [],
  listLoaded: false,
  listWarning: null,
  syncWarning: null,
  rkey: null,
  visibility: 'private',
  canvas: null,
  cid: null,
  status: 'idle',
  error: null,
  selected: [],
  trail: [],
  members: [],
});

/**
 * Told whenever other members' layers of the open shared canvas are read, so
 * what they wrote there (mentions of you) is noticed without reading it again.
 */
export const sharedHooks: { layers: (authority: string, rkey: string, layers: Map<string, unknown>, partial: boolean) => void } = { layers: () => {} };

/**
 * Told when a canvas is closed, with what it held last, so a card for it can
 * show it without fetching; and when the last card on the open canvas for
 * another canvas goes (`cardsGone`) or comes back on undo (`cardsBack`), so a
 * canvas that lives here can go with its card and come back with it (nested.svelte.ts).
 */
export const canvasHooks: {
  left: (rkey: string, canvas: CanvasRecord) => void;
  cardsGone: (rkeys: string[]) => void;
  cardsBack: (rkeys: string[]) => void;
} = { left: () => {}, cardsGone: () => {}, cardsBack: () => {} };

/** The canvases that cards among these nodes open. */
function cardTargets(nodes: CanvasNode[]): Set<string> {
  return new Set(nodes.flatMap((n) => (n.content.$type === CANVAS_REF ? [n.content.rkey] : [])));
}

/** Tell canvasHooks which canvases lost or regained their last card here between two states of the open canvas. */
function reportCards(before: Set<string>, after: Set<string>) {
  const gone = [...before].filter((r) => !after.has(r));
  const back = [...after].filter((r) => !before.has(r));
  if (gone.length) canvasHooks.cardsGone(gone);
  if (back.length) canvasHooks.cardsBack(back);
}

const LAST_KEY = 'canvas:lastCanvas';

/**
 * The open canvas's record as last written or read, and the canvas as it was
 * then: what the next save is compared with, so only what changed since gets
 * a new stamp (record.ts).
 */
let written: { value: unknown; canvas: CanvasRecord } | null = null;

function wrote(value: unknown, canvas: CanvasRecord) {
  written = { value, canvas };
}

/** The open canvas as it goes to the PDS. */
function outgoing(snapshot: CanvasRecord): ReturnType<typeof toRecord> {
  // Note text merges character by character only where several people type (noteText.ts).
  return toRecord(snapshot, new Date(), written?.value, written?.canvas, { texts: board.visibility === 'shared' });
}

const NO_PRIVATE = 'Your PDS can’t keep canvases (it has no Spaces), so a new canvas can’t be made.';

/** Where a new canvas goes: always private, until it's shared. */
export function defaultVisibility(): Visibility {
  return 'private';
}

export function listing(rkey: string, visibility: Visibility, value: unknown): CanvasListing {
  const rec = fromRecord(value);
  const authority = visibility === 'shared' ? sharedAuthority.get(rkey) : undefined;
  return {
    rkey,
    visibility,
    name: rec.name,
    updatedAt: rec.updatedAt ?? rec.createdAt,
    nodeCount: rec.nodes.length,
    ...(rec.home ? { home: rec.home } : {}),
    ...(authority ? { authority } : {}),
  };
}

export async function loadCanvasList() {
  const ctx = requireSession();
  const [priv, shared] = await Promise.all([
    ctx.privateCanvases
      ? storage.private.list(ctx).catch((err) => {
          console.warn('private canvases unavailable', err);
          board.listWarning = `Couldn’t read your private canvases: ${err instanceof Error ? err.message : err}`;
          return [];
        })
      : Promise.resolve([]),
    ctx.sharing
      ? storage.shared.list(ctx).catch((err) => {
          console.warn('shared canvases unavailable', err);
          board.listWarning = `Couldn’t read your shared canvases: ${err instanceof Error ? err.message : err}`;
          return [];
        })
      : Promise.resolve([]),
  ]);
  const out = [
    ...priv.map((r) => listing(r.rkey, 'private', r.value)),
    ...shared.map((r) => listing(r.rkey, 'shared', r.value)),
  ];
  out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  board.list = out;
  board.listLoaded = true;
  return out;
}

let opening = 0;

/**
 * Open a canvas. `trail` is the way in, when it was opened from a card; opened
 * any other way it starts afresh. `transition` lets a camera move into a
 * card finish (`settled`) before the canvases swap, and `place` runs just
 * before the swap, with nothing awaited after it, to set where the camera starts.
 */
export async function openCanvas(
  rkey: string,
  visibility: Visibility,
  trail: Crumb[] = [],
  transition?: { settled?: Promise<void>; place: (incoming: CanvasRecord) => void },
) {
  const mine = ++opening;
  arrival.next = null;
  await flushSave();
  const res = visibility === 'shared' ? await loadShared(rkey) : { ...(await storage[visibility].get(requireSession(), rkey)), shared: null };
  // Another canvas was asked for meanwhile: that one wins.
  if (mine !== opening) return;
  if (transition?.settled) {
    await transition.settled;
    if (mine !== opening) return;
  }
  // Edits made while it loaded go out before the canvas they were made on closes.
  await flushSave();
  if (mine !== opening) return;
  const incoming = res.shared?.canvas ?? fromRecord(res.value);
  transition?.place(incoming);
  if (board.rkey && board.canvas) canvasHooks.left(board.rkey, $state.snapshot(board.canvas) as CanvasRecord);
  board.trail = trail;
  board.rkey = rkey;
  board.visibility = visibility;
  board.canvas = incoming;
  // Saved before membership was stored: membership is still where things sit.
  if (!board.canvas.explicitMembership) adoptByPosition(board.canvas.nodes);
  wrote(res.value, $state.snapshot(board.canvas) as CanvasRecord);
  following(res.shared?.state ?? null);
  board.cid = res.cid ?? null;
  board.status = 'idle';
  board.error = null;
  board.selected = [];
  historyHooks.opened();
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

/**
 * Open the canvas you were last on, or the newest. With none at all, make one:
 * on arrival (`firstRun`) the example canvas, so a new account starts on cards
 * that show how it works; otherwise (the last one deleted) an empty one.
 */
export async function openLastOrFirst({ firstRun = false } = {}) {
  const list = board.listLoaded ? board.list : await loadCanvasList();
  const last = localStorage.getItem(LAST_KEY);
  const pick = list.find((c) => `${c.visibility}:${c.rkey}` === last) ?? list[0];
  if (pick) await openCanvas(pick.rkey, pick.visibility);
  // Only for someone new: a list that couldn't be read may hide canvases, and a remembered last
  // canvas means this browser has had one (since shared, say, and not listed without the grant).
  else if (firstRun && !board.listWarning && !last) await createCanvas(EXAMPLE_NAME, defaultVisibility(), [], exampleCanvas());
  else await createCanvas('Untitled canvas');
}

/** Write a new canvas and list it, without opening it. */
export async function writeNewCanvas(
  name: string,
  visibility: Visibility = defaultVisibility(),
  content: Pick<CanvasRecord, 'nodes' | 'edges' | 'home'> = { nodes: [], edges: [] },
) {
  const ctx = requireSession();
  if (visibility === 'private' && !ctx.privateCanvases) throw new Error(NO_PRIVATE);
  const rkey = TID.nextStr();
  const record = toRecord({ ...emptyCanvas(name), ...content });
  const cid = await storage[visibility].put(ctx, rkey, record, null);
  board.list = [listing(rkey, visibility, record), ...board.list];
  return { rkey, record, cid, visibility };
}

export async function createCanvas(
  name: string,
  visibility: Visibility = defaultVisibility(),
  trail: Crumb[] = [],
  content?: Pick<CanvasRecord, 'nodes' | 'edges'>,
) {
  await flushSave();
  const { rkey, record, cid } = await writeNewCanvas(name, visibility, content);
  if (board.rkey && board.canvas) canvasHooks.left(board.rkey, $state.snapshot(board.canvas) as CanvasRecord);
  following(null);
  board.trail = trail;
  board.rkey = rkey;
  board.visibility = visibility;
  board.canvas = fromRecord(record);
  wrote(record, $state.snapshot(board.canvas) as CanvasRecord);
  board.cid = cid ?? null;
  board.status = 'saved';
  board.selected = [];
  historyHooks.opened();
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

export async function deleteCanvas(rkey: string, visibility: Visibility) {
  if (board.rkey === rkey) {
    clearTimeout(timer);
    // Its shared connections leave Semble with it.
    if (board.canvas) edgeHooks.removed(board.canvas.edges);
    board.canvas = null;
    board.rkey = null;
    board.error = null;
    written = null;
    following(null);
    historyHooks.opened();
  }
  board.trail = board.trail.filter((c) => c.rkey !== rkey);
  await storage[visibility].delete(requireSession(), rkey);
  board.list = board.list.filter((c) => !(c.rkey === rkey && c.visibility === visibility));
}

/**
 * Share the open canvas, moving it from your space to a member space of its
 * own: write it to the new side first, then delete it from the old one, so a failure part-way leaves a
 * copy rather than nothing.
 */
export async function setVisibility(visibility: Visibility) {
  if (!board.canvas || !board.rkey || board.visibility === visibility) return;
  // A shared canvas is other members' too: it doesn't go back to being only yours.
  if (board.visibility === 'shared') throw new Error('A shared canvas stays shared.');
  await flushSave();
  const ctx = requireSession();
  const rkey = board.rkey;
  const from = board.visibility;
  if (visibility === 'shared') {
    await createSharedSpace(ctx, rkey);
    sharedAuthority.set(rkey, ctx.did);
  }
  const snapshot = $state.snapshot(board.canvas) as CanvasRecord;
  const record = outgoing(snapshot);
  const cid = await storage[visibility].put(ctx, rkey, record, null);
  await storage[from].delete(ctx, rkey);
  if (board.rkey === rkey) {
    wrote(record, snapshot);
    if (visibility === 'shared') following({ rkey, authority: ctx.did, revs: new Map(), others: new Map() });
  }
  board.visibility = visibility;
  board.cid = cid ?? null;
  board.status = 'saved';
  const entry = board.list.find((c) => c.rkey === rkey && c.visibility === from);
  if (entry) {
    entry.visibility = visibility;
    if (visibility === 'shared') entry.authority = ctx.did;
  }
  localStorage.setItem(LAST_KEY, `${visibility}:${rkey}`);
}

// --- shared canvases ------------------------------------------------------------

/** The open shared canvas: whose space it's in, and every other member's layer as last read. */
interface Following {
  rkey: string;
  authority: string;
  /** Each member's repo revision when their layer was last read. */
  revs: Map<string, string>;
  others: Map<string, unknown>;
  /** Polls so far, for the occasional full re-read. */
  polls?: number;
  /** When another member's change last came in (or the canvas opened), for polling faster while people are at work. */
  lastChange?: number;
  /** The owner's member list as last published in their layer (only the owner keeps this). */
  members?: string[];
  /** Shown when the canvas opens: whose changes couldn't be read. */
  warning?: string | null;
  /** Everyone else in it, as last heard (board.members while it's open). */
  people?: string[];
}

const unreadable = (err: unknown) => `Couldn’t read the other members’ changes: ${err instanceof Error ? err.message : err}`;
const someUnreadable = (n: number) => `Couldn’t read ${n === 1 ? 'one member’s' : `${n} members’`} changes. Trying again shortly.`;

let follow: Following | null = null;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
/** How often other members' changes are looked for: often while someone else is working, less when it's quiet or hidden. */
export const POLL_ACTIVE_MS = 3_000;
export const POLL_QUIET_MS = 15_000;
const POLL_HIDDEN_MS = 30_000;
/** How long after the last change from someone else polling stays fast. */
const ACTIVE_FOR_MS = 2 * 60_000;
/** Up to this many members, every poll re-reads every layer. */
const SWEEP_ALL = 6;
/** With more, every layer is re-read once in this many polls. */
const SWEEP_EVERY = 4;

function following(f: Following | null) {
  follow = f;
  board.syncWarning = f?.warning ?? null;
  board.members = f?.people ?? [];
  clearTimeout(pollTimer);
  if (!f) return;
  f.lastChange ??= Date.now();
  sharedHooks.layers(f.authority, f.rkey, f.others, !!f.warning);
  schedulePoll(f);
}

/** Note who else is in the open shared canvas: everyone whose layer is read, and the owner. */
function notePeople(f: Following, writers: Writer[]) {
  const self = requireSession().did;
  const people = [...new Set([f.authority, ...writers.map((w) => w.did)])].filter((d) => d !== self);
  if (JSON.stringify(people) === JSON.stringify(f.people)) return;
  f.people = people;
  if (follow === f) board.members = people;
}

function schedulePoll(f: Following) {
  clearTimeout(pollTimer);
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const active = Date.now() - (f.lastChange ?? 0) < ACTIVE_FOR_MS;
  pollTimer = setTimeout(
    async () => {
      if (follow !== f) return;
      await pollShared();
      if (follow === f) schedulePoll(f);
    },
    hidden ? POLL_HIDDEN_MS : active ? POLL_ACTIVE_MS : POLL_QUIET_MS,
  );
}

// Coming back to the tab: look straight away.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && follow) {
      const f = follow;
      void pollShared().then(() => follow === f && schedulePoll(f));
    }
  });
}

/** Every layer, the owner's first: yours as `own`, everyone else's as last read. */
function layersOf(f: Following, own: unknown, self: string) {
  const all = new Map(f.others);
  all.set(self, own);
  const owner = all.get(f.authority);
  return [
    ...(owner !== undefined ? [{ did: f.authority, value: owner }] : []),
    ...[...all].filter(([did]) => did !== f.authority).map(([did, value]) => ({ did, value })),
  ];
}

/** Read every member's layer of a shared canvas. Opening one from a link for the first time adds your (empty) layer. */
async function loadShared(rkey: string) {
  const ctx = requireSession();
  const authority = sharedAuthority.get(rkey);
  if (!authority) throw new Error('That shared canvas isn’t known here. Open it from its link again.');
  const f: Following = { rkey, authority, revs: new Map(), others: new Map() };
  try {
    const writers = await writersOf(ctx, f);
    notePeople(f, writers);
    const { failed } = await readOthers(f, writers);
    f.warning = failed ? someUnreadable(failed) : null;
  } catch (err) {
    console.warn('could not read other members', err);
    f.warning = unreadable(err);
    notePeople(f, []);
  }
  let own = await getOwnLayer(ctx, authority, rkey);
  if (!own) {
    const seen = mergeLayers(layersOf(f, { name: '', nodes: [], edges: [] }, ctx.did), ctx.did);
    const value = toRecord(emptyCanvas(seen.name || 'Shared canvas'));
    own = { value, cid: await putOwnLayer(ctx, authority, rkey, value) };
  }
  // What your layer already publishes, so an unchanged member list isn't written again.
  if (authority === ctx.did) f.members = membersIn(own.value) ?? undefined;
  const canvas = mergeLayers(layersOf(f, own.value, ctx.did), ctx.did);
  return { value: own.value, cid: own.cid, shared: { canvas, state: f } };
}

/**
 * Whose layers to read. listWriters only lists repos the owner's PDS has heard
 * from, and members on other PDSes may never show up there, so the owner (who
 * alone can list members) adds every member too.
 */
async function writersOf(ctx: Ctx, f: Following): Promise<Writer[]> {
  const writers = await listWriters(ctx, f.authority, f.rkey);
  const listed = new Set(writers.map((w) => w.did));
  if (ctx.did !== f.authority) {
    // Only the owner can list members; they publish the list in their layer (publishMembers), so members
    // find each other even when listWriters hasn't heard of someone.
    // On opening, the owner's layer hasn't been read yet: read it first for its list (kept, so it isn't read twice).
    let ownerLayer = f.others.get(f.authority);
    if (!f.others.has(f.authority)) {
      ownerLayer = await readLayerOf(ctx, f.authority, f.rkey, f.authority).catch(() => null);
      const rev = writers.find((w) => w.did === f.authority)?.rev;
      if (ownerLayer && rev) {
        f.others.set(f.authority, ownerLayer);
        f.revs.set(f.authority, rev);
      }
    }
    // Added to, not filtered by: the list only changes when the owner's app next polls.
    const published = membersIn(ownerLayer) ?? [];
    return [...writers, ...published.filter((d) => !listed.has(d) && d !== ctx.did && d !== f.authority).map((did) => ({ did, rev: '' }))];
  }
  // A failure here fails the poll, keeping the layers already read.
  const members = new Set((await listMembers(ctx, f.rkey)).map((m) => m.did));
  publishMembers(f, [...members].filter((d) => d !== ctx.did).sort());
  return [
    // Someone removed whose repo listWriters still lists isn't read.
    ...writers.filter((w) => w.did === ctx.did || members.has(w.did)),
    ...[...members].filter((d) => !listed.has(d) && d !== ctx.did).map((did) => ({ did, rev: '' })),
  ];
}

/** As the owner: keep the member list in your layer up to date, saving if it changed. */
function publishMembers(f: Following, members: string[]) {
  if (follow !== f || JSON.stringify(f.members) === JSON.stringify(members)) return;
  f.members = members;
  if (board.status === 'conflict') return;
  board.status = 'dirty';
  clearTimeout(timer);
  timer = setTimeout(() => void save(), 800);
}

/** Your layer as it goes out: on a shared canvas you own, with the member list for the others. */
function withMemberList<T extends object>(record: T, visibility: Visibility): T {
  const f = follow;
  if (visibility !== 'shared' || !f?.members || f.rkey !== board.rkey || f.authority !== requireSession().did) return record;
  return { ...record, members: f.members };
}

/**
 * Read the layers of members whose revision moved, and forget members who are
 * gone. One member's PDS being down doesn't hold up the rest: their old layer
 * is kept and read again on the next poll.
 */
async function readOthers(f: Following, writers: { did: string; rev: string }[]): Promise<{ changed: boolean; failed: number }> {
  const ctx = requireSession();
  // listWriters's revisions come from the owner's PDS hearing about members' writes, which can lag
  // (or not come) for members on other PDSes. So small groups read everyone each time, and larger
  // ones go by revision with a full sweep every few polls; unchanged layers are ignored below.
  f.polls = (f.polls ?? 0) + 1;
  const sweep = writers.length <= SWEEP_ALL || f.polls % SWEEP_EVERY === 0;
  const changed = writers.filter((w) => w.did !== ctx.did && (sweep || f.revs.get(w.did) !== w.rev));
  const gone = [...f.others.keys()].filter((d) => !writers.some((w) => w.did === d));
  const results = await Promise.allSettled(changed.map((w) => readLayerOf(ctx, f.authority, f.rkey, w.did)));
  let read = 0;
  let failed = 0;
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.warn('could not read a member’s layer', changed[i].did, r.reason);
      failed++;
      return;
    }
    const [w, value] = [changed[i], r.value];
    f.revs.set(w.did, w.rev);
    if (JSON.stringify(value ?? null) === JSON.stringify(f.others.get(w.did) ?? null)) return;
    read++;
    if (value) f.others.set(w.did, value);
    else f.others.delete(w.did);
  });
  for (const d of gone) {
    f.others.delete(d);
    f.revs.delete(d);
  }
  return { changed: read > 0 || gone.length > 0, failed };
}

let polling = false;
let remoteWaiting = false;

/** Look for other members' changes to the open shared canvas, and merge them in. */
let polled: Promise<void> = Promise.resolve();
/** Resolves once any poll under way has finished (for tests). */
export const pollSettled = () => polled;

export function pollShared(): Promise<void> {
  if (polling) return polled;
  polled = pollOnce();
  return polled;
}

async function pollOnce() {
  const f = follow;
  if (!f || polling || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
  polling = true;
  try {
    const writers = await writersOf(requireSession(), f);
    notePeople(f, writers);
    const { changed, failed } = await readOthers(f, writers);
    if (follow !== f) return;
    board.syncWarning = failed ? someUnreadable(failed) : null;
    if (changed) {
      sharedHooks.layers(f.authority, f.rkey, f.others, failed > 0);
      f.lastChange = Date.now();
      remoteWaiting = true;
      applyRemote();
    }
  } catch (err) {
    if (follow === f) board.syncWarning = unreadable(err);
  } finally {
    polling = false;
  }
}

let pointerHeld = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (pointerHeld = true), true);
  for (const t of ['pointerup', 'pointercancel'] as const) window.addEventListener(t, () => (pointerHeld = false), true);
}

/** In the middle of something a swap of the canvas would trip up: a drag, typing, a save. */
function busy() {
  const el = typeof document !== 'undefined' ? document.activeElement : null;
  const typing = !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable);
  return pointerHeld || typing || !!inflight;
}

/**
 * Merge what other members changed into the open canvas, with your own edits
 * (saved or not) as your layer. Undo starts afresh: undoing past someone
 * else's change would write it back as yours.
 */
function applyRemote() {
  if (!remoteWaiting) return;
  if (busy()) {
    setTimeout(applyRemote, 1000);
    return;
  }
  remoteWaiting = false;
  const f = follow;
  if (!f || !board.canvas || board.rkey !== f.rkey || !written) return;
  const self = requireSession().did;
  const snapshot = $state.snapshot(board.canvas) as CanvasRecord;
  const own = toRecord(snapshot, new Date(), written.value, written.canvas, { texts: true });
  const merged = mergeLayers(layersOf(f, own, self), self);
  const same = (c: CanvasRecord) => JSON.stringify([c.name, c.nodes, c.edges]);
  if (same(merged) === same(snapshot)) return;
  board.canvas = merged;
  // Your layer as it stands now, so the next save stamps only what you change after this.
  wrote(own, $state.snapshot(board.canvas) as CanvasRecord);
  const ids = new Set([...merged.nodes.map((n) => n.id), ...merged.edges.map((e) => e.id)]);
  board.selected = board.selected.filter((id) => ids.has(id));
  historyHooks.opened();
}

/** Open a shared canvas from its link: `authority`'s space for the canvas `rkey`. */
export async function openShared(authority: string, rkey: string) {
  // Spaces are named by owner and rkey, and anyone can pick an rkey: a second
  // space with one you already know would get your edits meant for the first.
  const known = sharedAuthority.get(rkey);
  if (known && known !== authority) throw new Error('You’re already in another shared canvas with the same id, so this link can’t be opened.');
  sharedAuthority.set(rkey, authority);
  try {
    await openCanvas(rkey, 'shared');
  } catch (err) {
    if (!known && board.rkey !== rkey) sharedAuthority.delete(rkey);
    throw err;
  }
  if (!board.list.some((c) => c.rkey === rkey && c.visibility === 'shared') && board.canvas && board.rkey === rkey) {
    board.list = [
      { rkey, visibility: 'shared', name: board.canvas.name, nodeCount: board.canvas.nodes.length, authority, updatedAt: new Date().toISOString() },
      ...board.list,
    ];
  }
}

// --- saving -----------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<void> | null = null;

/** Told when a canvas opens and after every edit, for undo (history.svelte.ts). */
export const historyHooks: { opened: () => void; touched: () => void } = { opened: () => {}, touched: () => {} };

function touch() {
  historyHooks.touched();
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
  const snapshot = $state.snapshot(board.canvas) as CanvasRecord;
  const record = withMemberList(outgoing(snapshot), visibility);
  board.status = 'saving';
  inflight = (async () => {
    try {
      const cid = await storage[visibility].put(requireSession(), rkey, record, board.cid ?? undefined);
      if (board.rkey !== rkey) return;
      wrote(record, snapshot);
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
    await openCanvas(board.rkey, board.visibility, $state.snapshot(board.trail) as Crumb[]);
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

/** Set many nodes' geometry at once (a tidy-up, or a size preset). */
export function applyLayout(plan: Map<string, Partial<Pick<CanvasNode, 'x' | 'y' | 'w' | 'h' | 'preset'>>>) {
  if (!plan.size) return;
  for (const [id, patch] of plan) {
    const n = findNode(id);
    if (n) Object.assign(n, patch);
  }
  touch();
}

/** These nodes and everything that belongs to them, for dragging together. */
export function dragGroup(ids: string[]): string[] {
  return [...withMembers(ids, canvas().nodes)];
}

/**
 * Where each node leading a drag would land: the frame under the pointer when
 * a node was dragged by hand, or, for a drag of the selection box, the frame
 * under each node's own centre. Nodes carried by a moving group aren't listed.
 */
export function dropTargets(ids: string[], at: { x: number; y: number } | null): Map<CanvasNode, CanvasNode | undefined> {
  const c = canvas();
  const moving = withMembers(ids, c.nodes);
  const under = at ? frameAt(at, c.nodes, moving) : undefined;
  const out = new Map<CanvasNode, CanvasNode | undefined>();
  for (const id of moving) {
    const n = findNode(id);
    if (!n || (n.parent && moving.has(n.parent))) continue;
    out.set(n, at ? under : frameAt({ x: n.x + n.w / 2, y: n.y + n.h / 2 }, c.nodes, moving));
  }
  return out;
}

/**
 * After a drag: the leading nodes join the frame they landed in (see
 * dropTargets), or leave their group when they landed outside one. A frame
 * dropped into one drawn in front of it moves in front, so it stays visible.
 */
export function dropInto(ids: string[], at: { x: number; y: number } | null) {
  const c = canvas();
  const moving = withMembers(ids, c.nodes);
  let changed = false;
  const targets = new Set<CanvasNode>();
  for (const [n, target] of dropTargets(ids, at)) {
    if (target) targets.add(target);
    if (n.parent !== target?.id) {
      if (target) n.parent = target.id;
      else delete n.parent;
      changed = true;
    }
  }
  for (const target of targets) {
    const ti = c.nodes.indexOf(target);
    const behind = c.nodes.filter((n, i) => i < ti && moving.has(n.id) && isFrame(n));
    if (behind.length) {
      const set = new Set(behind);
      const rest = c.nodes.filter((n) => !set.has(n));
      rest.splice(rest.indexOf(target) + 1, 0, ...behind);
      c.nodes = rest;
      changed = true;
    }
  }
  if (changed) touch();
}

/** The frame a new node made at `at` belongs to, if any. */
export function frameAtPoint(at: { x: number; y: number }, exclude?: Set<string>): CanvasNode | undefined {
  return board.canvas ? frameAt(at, board.canvas.nodes, exclude) : undefined;
}

/**
 * Draw a new group around some nodes (or an empty one at `at`). Frames draw in
 * the order they're stored, so it goes just behind the first frame it holds,
 * and so in front of any larger frame it sits inside.
 */
export function groupNodes(ids: string[], at?: { x: number; y: number }): CanvasNode | null {
  const c = canvas();
  const inside = ids.map(findNode).filter((n): n is CanvasNode => !!n);
  const rect = inside.length ? groupBounds(inside) : at ? { x: at.x, y: at.y, w: 480, h: 320 } : null;
  if (!rect) return null;
  const node: CanvasNode = { id: newId(), ...rect, content: group() };
  // The selection's top-level nodes join the new group; the group takes their place in a shared parent.
  // A node is carried by its group when any group above it is also chosen.
  const carried = (n: CanvasNode) => {
    const seen = new Set<string>();
    for (let p = n.parent; p && !seen.has(p); p = findNode(p)?.parent) {
      if (inside.some((x) => x.id === p)) return true;
      seen.add(p);
    }
    return false;
  };
  const roots = inside.filter((n) => !carried(n));
  const parents = new Set(roots.map((n) => n.parent));
  const shared = parents.size === 1 ? [...parents][0] : undefined;
  if (shared) node.parent = shared;
  else if (!inside.length) {
    const host = frameAt({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }, c.nodes);
    if (host) node.parent = host.id;
  }
  for (const n of roots) n.parent = node.id;
  const held = new Set(inside.filter(isFrame).map((n) => n.id));
  const first = c.nodes.findIndex((n) => held.has(n.id));
  if (first >= 0) c.nodes.splice(first, 0, node);
  else c.nodes.push(node);
  touch();
  return node;
}

/** Swap in a canvas's nodes and connections wholesale, as after lifting some out into another canvas. */
export function replaceContents(nodes: CanvasNode[], edges: CanvasEdge[]) {
  const c = canvas();
  c.nodes = nodes;
  c.edges = edges;
  const ids = new Set(nodes.map((n) => n.id));
  board.selected = board.selected.filter((id) => ids.has(id));
  touch();
  // What left now lives in another canvas: undoing past this would copy it back here.
  historyHooks.opened();
}

export function removeNodes(ids: string[]) {
  const gone = new Set(ids);
  const c = canvas();
  const before = cardTargets(c.nodes);
  // Members of a removed group stay, and belong to whatever held the group.
  const parentOf = new Map(c.nodes.map((n) => [n.id, n.parent]));
  for (const n of c.nodes) {
    let p = n.parent;
    const seen = new Set<string>();
    while (p && gone.has(p) && !seen.has(p)) {
      seen.add(p);
      p = parentOf.get(p);
    }
    if (p && gone.has(p)) p = undefined;
    if (p !== n.parent) {
      if (p) n.parent = p;
      else delete n.parent;
    }
  }
  c.nodes = c.nodes.filter((n) => !gone.has(n.id));
  edgeHooks.removed(c.edges.filter((e) => gone.has(e.from) || gone.has(e.to)));
  c.edges = c.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
  board.selected = board.selected.filter((id) => !gone.has(id));
  touch();
  reportCards(before, cardTargets(c.nodes));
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
  for (const k of ['label', 'connectionType', 'note', 'semble', 'sembleBy', 'shape', 'bend', 'bendAlong'] as const) if (k in patch && !patch[k]) delete e[k];
  touch();
}

/**
 * Told when edges leave the canvas, so a shared one can leave Semble too, and
 * when undo changes a shared one's type or note, so Semble follows (share.svelte.ts).
 */
export const edgeHooks: {
  removed: (edges: CanvasEdge[]) => void;
  changed: (id: string, what: 'type' | 'note') => void;
} = { removed: () => {}, changed: () => {} };

/** Semble records replaced (by the new one's address) or deleted (null) this session, so undo doesn't bring back an address that's gone. */
export const movedRecords = new Map<string, string | null>();

/** Where a Semble record is now, or null when it was deleted from here. */
export function currentRecord(uri: string): string | null {
  let at: string | null = uri;
  while (at !== null && movedRecords.has(at)) at = movedRecords.get(at)!;
  return at;
}

/** Put back an earlier state of the open canvas (undo and redo). */
export function restoreCanvas(snap: { name: string; nodes: CanvasNode[]; edges: CanvasEdge[] }) {
  const c = canvas();
  const before = cardTargets(c.nodes);
  c.name = snap.name;
  c.nodes = snap.nodes;
  c.edges = snap.edges;
  const ids = new Set(snap.nodes.map((n) => n.id));
  board.selected = board.selected.filter((id) => ids.has(id));
  touch();
  reportCards(before, cardTargets(c.nodes));
}

export function removeEdge(id: string) {
  const c = canvas();
  edgeHooks.removed(c.edges.filter((e) => e.id === id));
  c.edges = c.edges.filter((e) => e.id !== id);
  touch();
}

/** Write any pending edits, and fail if they can't be written (a conflict, or a save that keeps failing). */
export async function ensureSaved() {
  await flushSave();
  if (board.status === 'conflict' || board.status === 'error') throw new Error(board.error ?? 'This canvas has changes that aren’t saved yet.');
}

// --- attached notes -----------------------------------------------------------

/** Clip a new, empty note to a card (at the end, or at `index`) and show its notes. Returns the note's id. */
export function attachNote(hostId: string, index?: number): string | null {
  const n = findNode(hostId);
  if (!n || (n.notes?.length ?? 0) >= ATTACHED_MAX) return null;
  const note: AttachedNote = { id: newId(), text: '' };
  const notes = [...(n.notes ?? [])];
  const at = Math.max(0, Math.min(index ?? notes.length, notes.length));
  notes.splice(at, 0, note);
  rankAt(notes, at);
  n.notes = notes;
  n.notesOpen = true;
  touch();
  return note.id;
}

export function updateAttachedNote(hostId: string, noteId: string, text: string) {
  const a = findNode(hostId)?.notes?.find((x) => x.id === noteId);
  if (!a || a.text === text) return;
  a.text = text;
  touch();
}

export function removeAttachedNote(hostId: string, noteId: string) {
  const n = findNode(hostId);
  if (!n?.notes?.some((x) => x.id === noteId)) return;
  n.notes = n.notes.filter((x) => x.id !== noteId);
  if (!n.notes.length) {
    delete n.notes;
    delete n.notesOpen;
  }
  touch();
}

/** Mark one of a card's notes resolved (kept, but out of sight unless asked for), or open again. */
export function setNoteResolved(hostId: string, noteId: string, resolved: boolean) {
  const a = findNode(hostId)?.notes?.find((x) => x.id === noteId);
  if (!a || !!a.resolved === resolved) return;
  if (resolved) a.resolved = true;
  else delete a.resolved;
  touch();
}

/**
 * Move one of a card's notes to just before `before`, or just after `after`
 * (the notes on either side of where it was put down, which may skip over
 * resolved notes that aren't shown).
 */
export function placeAttachedNote(hostId: string, noteId: string, at: { before?: string; after?: string }) {
  const n = findNode(hostId);
  const notes = n?.notes;
  if (!n || !notes) return;
  // Anyone's, not only your own: where notes sit is shared, like where cards sit.
  const moving = notes.find((x) => x.id === noteId);
  if (!moving) return;
  const rest = notes.filter((x) => x.id !== noteId);
  let i = at.before ? rest.findIndex((x) => x.id === at.before) : -1;
  if (i < 0 && at.after) {
    const j = rest.findIndex((x) => x.id === at.after);
    if (j >= 0) i = j + 1;
  }
  if (i < 0) return;
  rest.splice(i, 0, moving);
  const ranked = rankAt(rest, i);
  if (!ranked && rest.every((x, k) => x === notes[k])) return;
  n.notes = rest;
  touch();
}

/** Show or fold away the attached notes of these cards (those that have any). */
export function setNotesOpen(ids: Iterable<string>, open: boolean) {
  let changed = false;
  for (const id of ids) {
    const n = findNode(id);
    if (!n?.notes?.length || !!n.notesOpen === open) continue;
    if (open) n.notesOpen = true;
    else delete n.notesOpen;
    changed = true;
  }
  if (changed) touch();
}
