/**
 * Sharing a connection to Semble: a network.cosmik.connection record in your
 * repo, so it shows up there too. The canvas keeps the connection either way
 * and remembers the record's address on the edge (`semble`).
 *
 * Semble only takes ends it can resolve: a web link, or the at:// address of
 * a Semble card. Notes and highlights can't be shared.
 *
 * Semble's indexer applies note changes to a shared connection but not type
 * changes, so a new type replaces the record rather than editing it.
 *
 * A connection added from Semble (`sembleBy` on the edge) is somebody's record
 * already. Only its author can change its type or note, which rewrites that
 * record and keeps the rest of it; taking it off the canvas leaves it on Semble.
 *
 * Writes for one connection run one at a time, and each reads the connection
 * as it is when its turn comes, so quick edits can't race each other into
 * duplicate or stale records.
 */

import { SvelteMap } from 'svelte/reactivity';
import { auth, connectSemble, requireSession } from '../atproto/auth.svelte';
import { parseAtUri } from '../atproto/uri';
import { getPublicRecord } from '../atproto/identity';
import { xrpcGet, xrpcPost } from '../atproto/xrpc';
import { BSKY_POST, SEMBLE_CARD, SEMBLE_CONNECTION } from '../nsid';
import { LINK, RECORD_REF, SPACE_RECORD_REF, type CanvasEdge, type CanvasNode, type CanvasRecord } from './model';
import { resolved } from './resolve.svelte';
import { urlKey } from '../sources/sembleConnections';
import { nodeUrl, refetchConnections } from './sembleLinks.svelte';
import { board, edgeHooks, flushSave, madePrivate, updateEdge } from './store.svelte';

/** What Semble would call this card: a URL or a Semble card's at:// address. Null when it can't be shared (or hasn't loaded yet). */
export function sembleEnd(n: CanvasNode | undefined): string | null {
  if (!n) return null;
  const c = n.content;
  if (c.$type === RECORD_REF) {
    const at = parseAtUri(c.uri);
    if (at?.collection === SEMBLE_CARD) return c.uri;
    if (at?.collection === BSKY_POST) return `https://bsky.app/profile/${at.repo}/post/${at.rkey}`;
    // A card shared as another kind may be shown as the article now (cardKinds.svelte.ts): it's still that page.
    const r = resolved(c.uri);
    if (r.state === 'ok' && r.view.type === 'article' && r.view.article.url && /^https?:\/\//.test(r.view.article.url)) return r.view.article.url;
    if (r.state === 'ok' && r.view.type === 'bookmark') return r.view.bookmark.url ?? null;
    return null;
  }
  if (c.$type === LINK) return /^https?:\/\//i.test(c.url) ? c.url : null;
  if (c.$type === SPACE_RECORD_REF) {
    const r = resolved(c.uri);
    if (r.state === 'ok' && r.view.type === 'save' && r.view.save.url && /^https?:\/\//.test(r.view.save.url)) return r.view.save.url;
  }
  return null;
}

export type ShareState = { state: 'busy' } | { state: 'error'; message: string };
/** Per edge, while a write is under way or after one failed. */
export const shareState = new SvelteMap<string, ShareState>();

const PENDING_KEY = 'canvas:pendingShare';
/** A share waiting on permission is dropped if you don't come back within this long. */
const PENDING_TTL = 10 * 60 * 1000;
/** Semble's note limit is 1000 UTF-8 bytes. */
const SEMBLE_NOTE_BYTES = 1000;

function rkeyOf(uri: string) {
  const at = parseAtUri(uri);
  if (!at || at.collection !== SEMBLE_CONNECTION) throw new Error('Not a Semble connection');
  return at.rkey;
}

/** Cut to at most `max` UTF-8 bytes without splitting a character. */
export function clipBytes(text: string, max: number): string {
  const enc = new TextEncoder();
  if (enc.encode(text).length <= max) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = enc.encode(ch).length;
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

/**
 * A note's Markdown as Semble shows it: plain text. Mentions of cards and
 * records become their names (their addresses mean nothing outside the canvas),
 * web links keep their address, and the editor's escapes are dropped.
 */
export function semblePlain(md: string): string {
  return md
    .replace(/(?<!\\)\[([^\]]*)\]\((#card-[^)\s]*|at:[^)\s]*)\)/g, '$1')
    .replace(/(?<!\\)\[([^\]]*)\]\((https?:[^)\s]*)\)/gi, (_, label: string, url: string) => (label && label !== url ? `${label} (${url})` : url))
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

function record(edge: CanvasEdge, ends: { source: string; target: string }, createdAt?: string) {
  const now = new Date().toISOString();
  const note = edge.note ? semblePlain(edge.note).trim() : '';
  return {
    $type: SEMBLE_CONNECTION,
    source: ends.source,
    target: ends.target,
    ...(edge.connectionType ? { connectionType: edge.connectionType } : {}),
    ...(note ? { note: clipBytes(note, SEMBLE_NOTE_BYTES) } : {}),
    createdAt: createdAt ?? now,
    updatedAt: now,
  };
}

const queues = new Map<string, Promise<void>>();

/** Run `work` after every earlier write for this edge, showing busy and errors on it. */
function enqueue(edgeId: string, work: () => Promise<void>): Promise<void> {
  const prev = queues.get(edgeId) ?? Promise.resolve();
  const next = prev.then(async () => {
    shareState.set(edgeId, { state: 'busy' });
    try {
      await work();
      shareState.delete(edgeId);
    } catch (err) {
      shareState.set(edgeId, { state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  });
  queues.set(edgeId, next);
  void next.then(() => {
    if (queues.get(edgeId) === next) queues.delete(edgeId);
  });
  return next;
}

const findNode = (c: CanvasRecord, id: string) => c.nodes.find((n) => n.id === id);
/** The edge, only while the canvas it was on is still the open one. */
const liveEdge = (c: CanvasRecord, id: string) => (board.canvas === c ? c.edges.find((e) => e.id === id) : undefined);

/** The two ends, or null when either can't go to Semble. */
export function sembleEnds(edge: CanvasEdge, c: CanvasRecord | null = board.canvas): { source: string; target: string } | null {
  if (!c) return null;
  const source = sembleEnd(findNode(c, edge.from));
  const target = sembleEnd(findNode(c, edge.to));
  return source && target ? { source, target } : null;
}

async function create(edge: CanvasEdge, c: CanvasRecord): Promise<string> {
  const ends = sembleEnds(edge, c);
  if (!ends) throw new Error("Semble can't link these cards");
  const { session, did } = requireSession();
  const res = await xrpcPost<{ uri: string }>(session, 'com.atproto.repo.createRecord', {
    repo: did,
    collection: SEMBLE_CONNECTION,
    record: record(edge, ends),
  });
  return res.uri;
}

async function remove(uri: string) {
  const { session, did } = requireSession();
  await xrpcPost(session, 'com.atproto.repo.deleteRecord', { repo: did, collection: SEMBLE_CONNECTION, rkey: rkeyOf(uri) });
}

const needsGrant = () => auth.current.status === 'signedIn' && !auth.current.semble;
const NO_GRANT = 'Epsilon needs permission to write to Semble again. Use Share to Semble on any connection to give it.';

/**
 * Share a connection. The first time, this saves the canvas, goes off to your
 * PDS to ask for permission and comes back to finish.
 */
export async function shareEdge(edgeId: string) {
  const c = board.canvas;
  const edge = c?.edges.find((e) => e.id === edgeId);
  if (!c || !edge || edge.semble || edge.sembleBy || auth.current.status !== 'signedIn') return;
  if (needsGrant()) {
    try {
      await flushSave();
      if (board.status === 'error' || board.status === 'conflict' || !board.rkey) throw new Error('Save the canvas first');
      localStorage.setItem(PENDING_KEY, JSON.stringify({ rkey: board.rkey, edgeId, at: Date.now() }));
      await connectSemble();
    } catch (err) {
      localStorage.removeItem(PENDING_KEY);
      shareState.set(edgeId, { state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  await enqueue(edgeId, async () => {
    const e = liveEdge(c, edgeId);
    if (!e || e.semble || e.sembleBy) return;
    const sent = { connectionType: e.connectionType, note: e.note };
    const uri = await create(e, c);
    const now = liveEdge(c, edgeId);
    if (!now) return remove(uri);
    updateEdge(edgeId, { semble: uri });
    // Saved at once: a record the canvas forgets can't be unshared.
    await flushSave();
    // Changed while it was being sent: catch up.
    if (now.connectionType !== sent.connectionType) syncEdge(edgeId, 'type');
    else if ((now.note ?? '') !== (sent.note ?? '')) syncEdge(edgeId, 'note');
  });
}

/** Finish a share that was waiting on permission, once back on the same canvas and its ends have loaded. */
export function resumePendingShare() {
  const raw = localStorage.getItem(PENDING_KEY);
  const me = auth.current;
  if (!raw || me.status !== 'signedIn' || !me.semble || !board.canvas || !board.rkey) return;
  let pending: { rkey?: string; edgeId?: string; at?: number };
  try {
    pending = JSON.parse(raw);
  } catch {
    pending = {};
  }
  if (!pending.edgeId || !pending.at || Date.now() - pending.at > PENDING_TTL) {
    localStorage.removeItem(PENDING_KEY);
    return;
  }
  if (pending.rkey !== board.rkey) return;
  const edge = board.canvas.edges.find((e) => e.id === pending.edgeId);
  if (!edge) {
    localStorage.removeItem(PENDING_KEY);
    return;
  }
  // A Skyreader card's address arrives when it loads; this runs again then.
  if (!sembleEnds(edge)) return;
  localStorage.removeItem(PENDING_KEY);
  void shareEdge(edge.id);
}

/** Take a connection off Semble. It stays on the canvas. */
export async function unshareEdge(edgeId: string) {
  const c = board.canvas;
  if (!c) return;
  clearTimeout(noteTimers.get(edgeId));
  await enqueue(edgeId, async () => {
    const e = liveEdge(c, edgeId);
    if (!e?.semble && !e?.sembleBy) return;
    if (needsGrant()) throw new Error(NO_GRANT);
    if (e.sembleBy) {
      await remove((await findOwn(ownEdit(e, c))).uri);
      ownEdits.delete(edgeId);
      madePrivate.add(edgeId);
    } else await remove(e.semble!);
    if (board.canvas?.edges.some((x) => x.id === edgeId)) updateEdge(edgeId, { semble: undefined, sembleBy: undefined, sembleAt: undefined });
  });
}

const noteTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Keep a shared connection's Semble record in step after its type or note changed. */
export function syncEdge(edgeId: string, what: 'type' | 'note') {
  const c = board.canvas;
  const edge = c?.edges.find((e) => e.id === edgeId);
  if (c && edge?.sembleBy) {
    if (!isYours(edge)) return;
    ownEdits.set(edgeId, { ...ownEdits.get(edgeId), ...ownEdit(edge, c), [what]: true });
    clearTimeout(noteTimers.get(edgeId));
    if (what === 'note') noteTimers.set(edgeId, setTimeout(() => sendOwnEdit(edgeId), 1500));
    else sendOwnEdit(edgeId);
    return;
  }
  if (!c || !edge?.semble || edge.by) return;
  clearTimeout(noteTimers.get(edgeId));
  if (what === 'note') {
    // Typing: write once it settles.
    noteTimers.set(
      edgeId,
      setTimeout(() => {
        noteTimers.delete(edgeId);
        void enqueue(edgeId, () => putNote(c, edgeId));
      }, 1500),
    );
    return;
  }
  void enqueue(edgeId, async () => {
    const e = liveEdge(c, edgeId);
    if (!e?.semble) return;
    if (needsGrant()) throw new Error(NO_GRANT);
    const old = e.semble;
    const uri = await create(e, c);
    if (!liveEdge(c, edgeId)) {
      // Gone meanwhile (its old record went with it) or another canvas opened: keep things as they were.
      await remove(uri);
      return;
    }
    updateEdge(edgeId, { semble: uri });
    await flushSave();
    await remove(old);
  });
}

/** Write the current note onto the existing record, keeping its createdAt. A record that's gone stays gone. */
async function putNote(c: CanvasRecord, edgeId: string) {
  const e = liveEdge(c, edgeId);
  if (!e?.semble) return;
  if (needsGrant()) throw new Error(NO_GRANT);
  const ends = sembleEnds(e, c);
  if (!ends) throw new Error("Semble can't link these cards");
  const { session, did } = requireSession();
  const rkey = rkeyOf(e.semble);
  const cur = await xrpcGet<{ cid: string; value: { createdAt?: string } }>(session, 'com.atproto.repo.getRecord', {
    repo: did,
    collection: SEMBLE_CONNECTION,
    rkey,
  });
  await xrpcPost(session, 'com.atproto.repo.putRecord', {
    repo: did,
    collection: SEMBLE_CONNECTION,
    rkey,
    record: record(e, ends, cur.value.createdAt),
    swapRecord: cur.cid,
  });
}

// --- connections added from Semble ----------------------------------------------

const isYours = (e: CanvasEdge) => auth.current.status === 'signedIn' && e.sembleBy === auth.current.did;

/**
 * Why a connection's type, label and note can't be changed here, if they
 * can't: it's someone else's on Semble, or yours and Canvas may not write to
 * Semble yet.
 */
export function wordsLocked(e: CanvasEdge): 'theirs' | 'grant' | null {
  if (!e.sembleBy) return null;
  if (!isYours(e)) return 'theirs';
  return needsGrant() ? 'grant' : null;
}

/** Ask for permission to write Semble connections, coming back to this canvas. */
export async function askToEdit(edgeId: string) {
  try {
    // A share that was turned down earlier mustn't go through on this permission.
    localStorage.removeItem(PENDING_KEY);
    await flushSave();
    if (board.status === 'error' || board.status === 'conflict') throw new Error('Save the canvas first');
    await connectSemble();
  } catch (err) {
    shareState.set(edgeId, { state: 'error', message: err instanceof Error ? err.message : String(err) });
  }
}

interface ConnectionValue {
  source?: string;
  target?: string;
  connectionType?: string;
  note?: string;
  createdAt?: string;
}

/** What changed on your own connection and isn't on Semble yet: all a write needs, wherever the canvas has got to by then. */
interface OwnEdit {
  type?: boolean;
  note?: boolean;
  edge: CanvasEdge;
  /** The pages its two cards show, as far as they're known. */
  pages: (string | undefined)[];
  shared: boolean;
}
const ownEdits = new Map<string, OwnEdit>();

function ownEdit(edge: CanvasEdge, c: CanvasRecord): OwnEdit {
  const page = (id: string) => {
    const n = findNode(c, id);
    return n && nodeUrl(n);
  };
  return { edge: $state.snapshot(edge) as CanvasEdge, pages: [page(edge.from), page(edge.to)], shared: board.visibility === 'shared' };
}

/** How many of your connections to look through for one, newest first. */
const FIND_PAGES = 50;
type OwnRecord = { uri: string; cid: string; value: ConnectionValue };

/**
 * Your own connection's record: the one made when it says, between the pages
 * its cards show. Semble's index gives no address, and a new type changes it,
 * so it's looked for each time. On a shared canvas other members can write
 * what the edge says, so there the pages must match: nobody can point your
 * edit at another record of yours.
 */
async function findOwn({ edge, pages, shared }: OwnEdit): Promise<OwnRecord> {
  const { session, did } = requireSession();
  if (edge.sembleBy !== did) throw new Error('This connection is someone else’s');
  const made = Date.parse(edge.sembleAt ?? '');
  const hits: OwnRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < FIND_PAGES; page++) {
    const res = await xrpcGet<{ records: OwnRecord[]; cursor?: string }>(session, 'com.atproto.repo.listRecords', {
      repo: did,
      collection: SEMBLE_CONNECTION,
      limit: 100,
      cursor,
    });
    const here = res.records.filter((r) => Date.parse(r.value.createdAt ?? '') === made);
    hits.push(...here);
    cursor = res.records.length ? res.cursor : undefined;
    // Records made together sit together, so a page without another means that's all of them.
    if (!cursor || (hits.length && !here.length)) break;
  }
  if (hits.length === 1 && !shared) return hits[0];
  const fits = await Promise.all(
    hits.map(async ({ value }) => {
      const ends = await Promise.all([value.source, value.target].map(endPage));
      return ends.every((u, i) => !!u && !!pages[i] && urlKey(u) === urlKey(pages[i]!));
    }),
  );
  const matching = hits.filter((_, i) => fits[i]);
  if (matching.length !== 1) throw new Error('Couldn’t find this connection on Semble');
  return matching[0];
}

/** The page an end of a connection is: its address, or that of the Semble card it names. */
async function endPage(end: string | undefined): Promise<string | undefined> {
  if (!end || parseAtUri(end)?.collection !== SEMBLE_CARD) return end;
  const card = await getPublicRecord<{ url?: string; content?: { url?: string } }>(end).catch(() => null);
  return card?.value.content?.url ?? card?.value.url;
}

/** Send what's waiting for one of your own connections. It keeps waiting if that fails, and goes with the next change. */
function sendOwnEdit(edgeId: string) {
  clearTimeout(noteTimers.get(edgeId));
  noteTimers.delete(edgeId);
  if (!ownEdits.has(edgeId)) return;
  void enqueue(edgeId, async () => {
    const edit = ownEdits.get(edgeId);
    if (!edit) return;
    if (needsGrant()) throw new Error(NO_GRANT);
    await rewriteOwn(edit);
    if (ownEdits.get(edgeId) === edit) ownEdits.delete(edgeId);
    // What was read from Semble before says the old words.
    for (const u of edit.pages) if (u) refetchConnections(u);
  });
}

/** Write what changed on your own connection onto its record, leaving the rest (its ends above all) as it was. */
async function rewriteOwn(edit: OwnEdit) {
  const old = await findOwn(edit);
  const { session, did } = requireSession();
  const at = { repo: did, collection: SEMBLE_CONNECTION };
  const value: ConnectionValue & { updatedAt?: string } = { ...old.value, updatedAt: new Date().toISOString() };
  if (edit.note) {
    value.note = clipBytes(semblePlain(edit.edge.note ?? '').trim(), SEMBLE_NOTE_BYTES);
    if (!value.note) delete value.note;
  }
  if (edit.type) {
    if (edit.edge.connectionType) value.connectionType = edit.edge.connectionType;
    else delete value.connectionType;
  }
  if (value.connectionType === old.value.connectionType) {
    await xrpcPost(session, 'com.atproto.repo.putRecord', { ...at, rkey: rkeyOf(old.uri), record: value, swapRecord: old.cid });
    return;
  }
  // Both or neither, so it's never on Semble twice.
  await xrpcPost(session, 'com.atproto.repo.applyWrites', {
    repo: did,
    writes: [
      { $type: 'com.atproto.repo.applyWrites#delete', collection: SEMBLE_CONNECTION, rkey: rkeyOf(old.uri) },
      { $type: 'com.atproto.repo.applyWrites#create', collection: SEMBLE_CONNECTION, value },
    ],
  });
}

// A connection removed from the canvas goes from Semble too, after any write still under way for it.
edgeHooks.removed = (edges) => {
  for (const e of edges) {
    if (e.sembleBy) {
      // It was on Semble before the canvas, and stays, with whatever you'd just changed.
      sendOwnEdit(e.id);
      continue;
    }
    clearTimeout(noteTimers.get(e.id));
    noteTimers.delete(e.id);
    const uri = e.semble;
    // Another member's connection is theirs to take off Semble.
    if (!uri || e.by) continue;
    const prev = queues.get(e.id) ?? Promise.resolve();
    void prev
      .then(() => remove(uri))
      .catch((err) => console.warn('could not remove Semble connection', uri, err))
      .finally(() => shareState.delete(e.id));
  }
};

// Undo changed a shared connection's type or note: Semble follows.
edgeHooks.changed = syncEdge;
