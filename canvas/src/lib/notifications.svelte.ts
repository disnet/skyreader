/**
 * Notifications: where someone else @mentioned you.
 *
 * There's no server, so the app looks for itself. On shared canvases you're
 * in, it reads the other members' layers (the open one's as they're polled,
 * the rest every few minutes) for text that links your DID. Private canvases
 * are only their owner's, so nobody can be told about mentions there.
 *
 * What you've seen is kept in this browser, per account.
 */

import { auth, requireSession } from './atproto/auth.svelte';
import { board, openCanvas, sharedHooks, findNode } from './canvas/store.svelte';
import { readOtherLayers } from './canvas/shared';
import { sharedAuthority } from './canvas/storage';
import { focusOn } from './canvas/view.svelte';
import { MAX_SKEW } from './canvas/record';
import { layerTexts, mentionedIn, plainText } from './notes/people';
import { ui } from './ui.svelte';

export type MentionPlace = { kind: 'shared'; authority: string; rkey: string };

export interface Mention {
  /** Stable across looks: the canvas, who wrote it, and which of their items it's in. */
  id: string;
  from: string;
  place: MentionPlace;
  canvasName: string;
  /** The card to go to. */
  target?: string;
  snippet: string;
  /** When they last changed the text, or else when it was first noticed here. */
  at: number;
  read: boolean;
}

export const notifications = $state<{ items: Mention[]; checking: boolean; loaded: boolean }>({ items: [], checking: false, loaded: false });

export const unreadCount = () => notifications.items.filter((m) => !m.read).length;

/** How often to look again at shared canvases, reading every member's layer. */
const SHARED_EVERY_MS = 5 * 60_000;
/** Shown at most, newest first. */
const SHOW_MAX = 50;
/** Requests in flight at once. */
const PARALLEL = 4;
/** Remembered ids, so the record of what's been seen doesn't grow forever. */
const REMEMBER_MAX = 500;

const placeId = (p: MentionPlace) => `shared:${p.authority}/${p.rkey}`;

// --- what's been seen ---------------------------------------------------------

type Seen = Record<string, [firstSeen: number, read: 0 | 1]>;
let seenKey = '';
let seen: Seen = {};

function loadSeen(did: string) {
  seenKey = `canvas:notifications:${did}`;
  try {
    seen = JSON.parse(localStorage.getItem(seenKey) ?? '{}') as Seen;
  } catch {
    seen = {};
  }
}

function saveSeen() {
  const entries = Object.entries(seen);
  if (entries.length > REMEMBER_MAX) seen = Object.fromEntries(entries.sort((a, b) => b[1][0] - a[1][0]).slice(0, REMEMBER_MAX));
  try {
    localStorage.setItem(seenKey, JSON.stringify(seen));
  } catch {
    // Full or blocked: it's only what's been read.
  }
}

// --- finding mentions ------------------------------------------------------------

/** What each canvas holds for you, by place: replaced whole each time that canvas is read. */
const byPlace = new Map<string, Mention[]>();

/** The mentions of `me` in one member's layer. */
export function mentionsInLayer(layer: unknown, from: string, me: string, place: MentionPlace, canvasName: string, now = Date.now()): Mention[] {
  const out: Mention[] = [];
  for (const t of layerTexts(layer)) {
    if (!mentionedIn(t.text).includes(me)) continue;
    const id = `${placeId(place)}|${from}|${t.key}`;
    const known = seen[id];
    const snippet = plainText(t.text);
    out.push({
      id,
      from,
      place,
      canvasName,
      ...(t.target ? { target: t.target } : {}),
      snippet: snippet.length > 140 ? `${snippet.slice(0, 139).trimEnd()}…` : snippet,
      // Their own clock's word: only taken when it's a sane time, so a stamp far ahead can't sit on top for good.
      at: t.at !== undefined && Number.isFinite(t.at) && t.at > 0 && t.at <= now + MAX_SKEW ? t.at : (known?.[0] ?? now),
      read: known?.[1] === 1,
    });
  }
  return out;
}

const nameOf = (layer: unknown) => {
  const n = (layer as { name?: unknown } | null)?.name;
  return typeof n === 'string' && n.trim() ? n.trim() : 'Untitled canvas';
};

/** Bumped when the account watched changes, so a look still running for the last one lands nowhere. */
let gen = 0;

/**
 * Put one canvas's mentions in place of what it held, and note any new ones as
 * seen (unread). `read` names whose layers were read this time, when not
 * everyone's could be: the others' mentions are kept as last found.
 */
function setPlace(place: MentionPlace, found: Mention[], g: number, read?: Set<string>) {
  if (g !== gen) return;
  const now = Date.now();
  if (read) found = [...found, ...(byPlace.get(placeId(place)) ?? []).filter((m) => !read.has(m.from))];
  let changed = false;
  for (const m of found) {
    if (seen[m.id]) continue;
    seen[m.id] = [m.at ?? now, 0];
    changed = true;
  }
  if (changed) saveSeen();
  byPlace.set(placeId(place), found);
  publish();
}

function publish() {
  notifications.items = [...byPlace.values()]
    .flat()
    .sort((a, b) => b.at - a.at)
    .slice(0, SHOW_MAX);
}

function sharedName(authority: string, rkey: string, layers: Map<string, unknown>) {
  return board.list.find((c) => c.visibility === 'shared' && c.rkey === rkey)?.name ?? nameOf(layers.get(authority));
}

/**
 * Other members' layers of a shared canvas, as just read: what they say about
 * you. `partial`: some members' layers couldn't be read, so what they said
 * before is kept.
 */
function fromSharedLayers(authority: string, rkey: string, layers: Map<string, unknown>, partial = false, g = gen) {
  const me = auth.current.status === 'signedIn' ? auth.current.did : null;
  if (!me || g !== gen) return;
  const place: MentionPlace = { kind: 'shared', authority, rkey };
  lastHooked.set(placeId(place), Date.now());
  const name = sharedName(authority, rkey, layers);
  // Notes that already mention you in their author's layer: someone editing one hasn't mentioned you again.
  const already = new Set<string>();
  for (const layer of layers.values())
    for (const t of layerTexts(layer)) if (t.key.startsWith('node:') && t.target && mentionedIn(t.text).includes(me)) already.add(t.target);
  const found = [...layers]
    .filter(([did]) => did !== me)
    .flatMap(([did, layer]) => mentionsInLayer(layer, did, me, place, name))
    .filter((m) => !(m.id.endsWith(`|patch:node:${m.target}`) && already.has(m.target!)));
  setPlace(place, found, g, partial ? new Set(layers.keys()) : undefined);
}

/** When each shared canvas was last read through the open canvas's polling, which makes a separate read needless. */
const lastHooked = new Map<string, number>();

async function checkShared(g: number) {
  const ctx = requireSession();
  if (!ctx.sharing) return;
  const now = Date.now();
  const canvases = board.list.filter(
    (c) => c.visibility === 'shared' && c.authority && now - (lastHooked.get(placeId({ kind: 'shared', authority: c.authority, rkey: c.rkey })) ?? 0) > SHARED_EVERY_MS / 2,
  );
  // A few at a time: each reads every member's layer.
  for (let i = 0; i < canvases.length; i += PARALLEL) {
    await Promise.all(
      canvases.slice(i, i + PARALLEL).map(async (c) => {
        try {
          const { layers, partial } = await readOtherLayers(ctx, c.authority!, c.rkey);
          fromSharedLayers(c.authority!, c.rkey, layers, partial, g);
        } catch (err) {
          // Kept as last found; tried again next time.
          console.warn('could not look for mentions on a shared canvas', c.rkey, err);
        }
      }),
    );
  }
  if (g !== gen) return;
  // Canvases you've left: nothing from them any more.
  const listed = new Set(board.list.filter((c) => c.visibility === 'shared').map((c) => placeId({ kind: 'shared', authority: c.authority ?? '', rkey: c.rkey })));
  for (const key of [...byPlace.keys()]) if (key.startsWith('shared:') && !listed.has(key)) byPlace.delete(key);
  publish();
}

// --- looking, now and then ---------------------------------------------------------

let watching: string | null = null;
let sharedTimer: ReturnType<typeof setInterval> | undefined;
let lastShared = 0;
/** Looks under way, so a timer and coming back to the tab don't start the same one twice. */
const busy = { shared: false };

async function look() {
  const g = gen;
  if (!watching || busy.shared || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
  busy.shared = true;
  lastShared = Date.now();
  notifications.checking = true;
  try {
    await checkShared(g);
  } catch (err) {
    console.warn('mentions on shared canvases', err);
  } finally {
    if (g === gen) {
      busy.shared = false;
      notifications.checking = false;
      notifications.loaded = true;
    }
  }
}

function onVisible() {
  if (document.visibilityState !== 'visible' || !watching) return;
  const now = Date.now();
  if (now - lastShared > SHARED_EVERY_MS) void look();
}

/** Start looking for mentions of this account (once its canvases are listed); null stops. */
export function watchNotifications(did: string | null) {
  if (did === watching) return;
  watching = did;
  gen++;
  busy.shared = false;
  lastHooked.clear();
  clearInterval(sharedTimer);
  byPlace.clear();
  notifications.items = [];
  notifications.loaded = false;
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  sharedHooks.layers = () => {};
  if (!did) return;
  loadSeen(did);
  sharedHooks.layers = fromSharedLayers;
  sharedTimer = setInterval(() => void look(), SHARED_EVERY_MS);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  void look();
}

/** Look again now (opening the list, when it last looked a while ago). */
export function checkNow() {
  const now = Date.now();
  if (now - lastShared > 60_000) void look();
}

export function markRead(ids: string[]) {
  let changed = false;
  for (const id of ids) {
    const s = seen[id];
    if (s && s[1] !== 1) {
      s[1] = 1;
      changed = true;
    }
  }
  if (!changed) return;
  saveSeen();
  for (const list of byPlace.values()) for (const m of list) if (ids.includes(m.id)) m.read = true;
  publish();
}

export const markAllRead = () => markRead(notifications.items.filter((m) => !m.read).map((m) => m.id));

const frame = () => new Promise<void>((go) => requestAnimationFrame(() => go()));

/**
 * Go to a mention: open the shared canvas it's on and fly to the card.
 */
export async function openMentionPlace(m: Mention) {
  markRead([m.id]);
  const { authority, rkey } = m.place;
  const here = () => board.visibility === 'shared' && board.rkey === rkey;
  if (!here()) {
    if (!sharedAuthority.has(rkey)) sharedAuthority.set(rkey, authority);
    try {
      await openCanvas(rkey, 'shared');
    } catch (err) {
      ui.canvasError = `Couldn’t open “${m.canvasName}”: ${err instanceof Error ? err.message : err}`;
      return;
    }
    // Something else was opened meanwhile: leave it be.
    if (!here()) return;
    // Let the canvas fit itself first, then fly from there to the card.
    await frame();
    await frame();
    if (!here()) return;
  }
  const node = m.target ? findNode(m.target) : undefined;
  if (!node) return;
  board.selected = [node.id];
  focusOn(node);
}
