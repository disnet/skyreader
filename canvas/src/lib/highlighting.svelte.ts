/**
 * Making a highlight, or a highlight with a note, from text selected in a
 * Skyreader save or a standard.site article (on its card, in the Read view or
 * in a PDF's reader), changing the note on one you have, and making one public
 * or private again. The first write of each kind asks your PDS for permission,
 * which leaves the page: the change waits in this tab's storage and is made
 * when you come back.
 */

import { auth, connectHighlights, connectMargin } from './atproto/auth.svelte';
import { atUri, parseAtUri, parseSpaceRecordUri, type SpaceRecordUri } from './atproto/uri';
import { XrpcError, xrpcGet, xrpcPost, type FetchSession } from './atproto/xrpc';
import { seed } from './canvas/resolve.svelte';
import { library } from './library.svelte';
import { MARGIN_NOTE, SKYREADER_HIGHLIGHT_META, SKYREADER_HIGHLIGHTS_SPACE } from './nsid';
import {
  CANVAS_GENERATOR,
  highlightNoteRecord,
  publishHighlight,
  unpublishHighlight,
  withMarginLink,
  withNote,
  writeHighlight,
  type NewHighlight,
} from './sources/highlightWrite';
import { highlightComment, type HighlightMetaValue, type MarginNoteValue } from './sources/skyreader';

const PENDING_KEY = 'canvas:pendingHighlight';

export const highlighting = $state<{
  busy: boolean;
  /** What went wrong with the highlight being made, shown where it was asked for. */
  error: string | null;
  /** What became of a change that waited through the permission request, shown app-wide. */
  notice: string | null;
}>({ busy: false, error: null, notice: null });

type Change =
  | { kind: 'create'; h: NewHighlight }
  | { kind: 'note'; uri: string; note: string }
  | { kind: 'public'; uri: string; on: boolean };
type Stored = { did: string } & (
  | { kind: 'create'; h: Omit<NewHighlight, 'createdAt'> & { createdAt: string } }
  | { kind: 'note'; uri: string; note: string }
  | { kind: 'public'; uri: string; on: boolean }
);

/** The grant a change needs: public copies go in your repo, everything else in the highlights space. */
const needs = (c: { kind: Change['kind'] }) => (c.kind === 'public' ? 'margin' : 'highlights');

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Draw a written note at once: the library is what save cards and the readers mark their text from. */
function remember(uri: string, rkey: string, value: (typeof library.highlights)[number]['value']) {
  seed(uri, { type: 'highlight', note: value });
  const i = library.highlights.findIndex((x) => x.uri === uri);
  library.highlights = i < 0 ? [{ uri, rkey, value }, ...library.highlights] : library.highlights.with(i, { uri, rkey, value });
}

const isCanvasCopy = (note: unknown) =>
  (note as { generator?: { name?: unknown } } | undefined)?.generator?.name === CANVAS_GENERATOR.name;

/**
 * Where one of your Skyreader highlights stands with Margin, from what's
 * loaded: `margin` when it came from Margin (it's your Margin note, so it's
 * public already and only Margin changes that), `public` when it was published
 * (by Skyreader, as its sidecar says, or by Canvas, as a copy under its key),
 * `private`, or `unknown` until your Margin notes and Skyreader's sidecars are in.
 */
export function publicState(uri: string): 'margin' | 'public' | 'private' | 'unknown' {
  const state = auth.current;
  const p = parseSpaceRecordUri(uri);
  if (state.status !== 'signedIn' || !p || !library.marginReady || library.skyLoading) return 'unknown';
  const meta = library.highlightMeta[p.rkey];
  if (meta?.highlightId?.startsWith('margin:')) return 'margin';
  if (meta?.marginRkey) return 'public';
  const atKey = library.margin.find((m) => {
    const a = parseAtUri(m.uri);
    return a?.repo === state.did && a.collection === MARGIN_NOTE && a.rkey === p.rkey;
  });
  if (atKey) return isCanvasCopy(atKey.note) ? 'public' : 'margin';
  return 'private';
}

/** A record in your highlights space as it is now, not as it was when Canvas loaded. */
async function current(session: FetchSession, p: SpaceRecordUri, collection = p.collection) {
  const { value } = await xrpcGet<{ value: MarginNoteValue & Record<string, unknown> }>(session, 'com.atproto.space.getRecord', {
    space: p.space,
    repo: p.repo,
    collection,
    rkey: p.rkey,
  });
  return value;
}

/** The highlight's note now; gone from the library (and an error) if Skyreader deleted it. */
async function currentNote(session: FetchSession, uri: string, p: SpaceRecordUri) {
  try {
    return await current(session, p);
  } catch (err) {
    if (err instanceof XrpcError && err.error === 'RecordNotFound') {
      library.highlights = library.highlights.filter((x) => x.uri !== uri);
      throw new Error('that highlight was deleted in Skyreader.');
    }
    throw err;
  }
}

/** A record in your public repo, or null when there's none at that key. */
async function publicRecord(session: FetchSession, did: string, rkey: string) {
  try {
    const { value } = await xrpcGet<{ value: MarginNoteValue }>(session, 'com.atproto.repo.getRecord', {
      repo: did,
      collection: MARGIN_NOTE,
      rkey,
    });
    return value;
  } catch (err) {
    if (err instanceof XrpcError && (err.error === 'RecordNotFound' || err.status === 404)) return null;
    throw err;
  }
}

/** Skyreader's sidecar for the highlight, or null when Skyreader hasn't taken it in yet. */
async function sidecar(session: FetchSession, p: SpaceRecordUri) {
  try {
    return (await current(session, p, SKYREADER_HIGHLIGHT_META)) as HighlightMetaValue;
  } catch (err) {
    if (err instanceof XrpcError && err.error === 'RecordNotFound') return null;
    throw err;
  }
}

/**
 * Where the highlight stands with Margin, read fresh: its sidecar first (a
 * highlight from Margin, or one Skyreader published), then your repo at its
 * key (a copy Canvas made, or a Margin note it was imported from).
 */
async function publicCopy(session: FetchSession, did: string, p: SpaceRecordUri) {
  const meta = await sidecar(session, p);
  if (meta?.highlightId?.startsWith('margin:')) return { kind: 'margin' as const, meta };
  if (meta?.marginRkey) {
    return { kind: 'public' as const, meta, rkey: meta.marginRkey, record: await publicRecord(session, did, meta.marginRkey) };
  }
  const record = await publicRecord(session, did, p.rkey);
  if (!record) return { kind: 'private' as const, meta };
  return isCanvasCopy(record) ? { kind: 'public' as const, meta, rkey: p.rkey, record } : { kind: 'margin' as const, meta };
}

/**
 * Tell Skyreader's sidecar which public note the highlight now has, or that it
 * has none, the way Skyreader records one it publishes. Only when Skyreader has
 * taken the highlight in (a sidecar exists); Skyreader links a copy Canvas made
 * itself too, when it next reads your Margin notes.
 */
async function linkSidecar(session: FetchSession, p: SpaceRecordUri, meta: HighlightMetaValue | null, link: Parameters<typeof withMarginLink>[1]) {
  if (!meta) return;
  const record = withMarginLink(meta, link);
  await xrpcPost(session, 'com.atproto.space.putRecord', {
    space: p.space,
    repo: p.repo,
    collection: SKYREADER_HIGHLIGHT_META,
    rkey: p.rkey,
    record,
  });
  library.highlightMeta = { ...library.highlightMeta, [p.rkey]: record };
}

async function apply(did: string, change: Change) {
  const state = auth.current;
  if (state.status !== 'signedIn' || state.did !== did) return;
  if (change.kind === 'create') {
    const record = highlightNoteRecord(change.h);
    const { uri, rkey } = await writeHighlight(state.session, did, record);
    remember(uri, rkey, record);
    return;
  }
  const p = parseSpaceRecordUri(change.uri);
  if (!p) throw new Error('that isn’t one of your Skyreader highlights.');
  if (change.kind === 'note') {
    const record = withNote(await currentNote(state.session, change.uri, p), change.note);
    await writeHighlight(state.session, did, record, p.rkey);
    remember(change.uri, p.rkey, record);
    // A public highlight's copy says the same, when Canvas may write it. Margin's own note is Margin's.
    if (state.margin) {
      const copy = await publicCopy(state.session, did, p);
      if (copy.kind === 'public' && copy.record) {
        const next = withNote(copy.record, change.note);
        await xrpcPost(state.session, 'com.atproto.repo.putRecord', { repo: did, collection: MARGIN_NOTE, rkey: copy.rkey, record: next });
        const uri = atUri(did, MARGIN_NOTE, copy.rkey);
        library.margin = library.margin.map((m) => (m.uri === uri ? { uri, note: next } : m));
      }
    }
    return;
  }
  const record = await currentNote(state.session, change.uri, p);
  const copy = await publicCopy(state.session, did, p);
  if (copy.kind === 'margin') {
    throw new Error('it came from Margin, so it’s public there already, and only Margin can change that.');
  }
  if (change.on) {
    if (copy.kind === 'public') return;
    const { uri, record: published } = await publishHighlight(state.session, did, record, p.rkey);
    library.margin = [{ uri, note: published }, ...library.margin.filter((m) => m.uri !== uri)];
    await linkSidecar(state.session, p, copy.meta, { uri, rkey: p.rkey, note: highlightComment(record) });
    return;
  }
  if (copy.kind !== 'public') throw new Error('it isn’t public.');
  if (copy.record) await unpublishHighlight(state.session, did, copy.rkey);
  const uri = atUri(did, MARGIN_NOTE, copy.rkey);
  library.margin = library.margin.filter((m) => m.uri !== uri);
  await linkSidecar(state.session, p, copy.meta, null);
}

function stash(did: string, change: Change) {
  const stored: Stored =
    change.kind === 'create'
      ? { did, kind: 'create', h: { ...change.h, createdAt: change.h.createdAt.toISOString() } }
      : { did, ...change };
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(stored));
}

const failed = (c: { kind: Change['kind']; on?: boolean }) =>
  c.kind === 'create' ? 'the highlight' : c.kind === 'note' ? 'the note' : c.on ? 'it public' : 'it private';
const done = (c: { kind: Change['kind']; on?: boolean }) =>
  c.kind === 'create' ? 'Highlight saved.' : c.kind === 'note' ? 'Note saved.' : c.on ? 'Highlight made public.' : 'Highlight made private.';

/** Make the change, or ask for permission first. True once it's written. */
async function change(c: Change): Promise<boolean> {
  const state = auth.current;
  if (state.status !== 'signedIn' || highlighting.busy) return false;
  highlighting.error = null;
  const need = needs(c);
  if (!state[need]) {
    stash(state.did, c);
    try {
      await (need === 'margin' ? connectMargin() : connectHighlights());
    } catch (err) {
      sessionStorage.removeItem(PENDING_KEY);
      highlighting.error = message(err);
    }
    return false;
  }
  highlighting.busy = true;
  try {
    await apply(state.did, c);
    return true;
  } catch (err) {
    highlighting.error = `Couldn’t ${c.kind === 'public' ? 'make' : 'save'} ${failed(c)}: ${message(err)}`;
    return false;
  } finally {
    highlighting.busy = false;
  }
}

/** Highlight a passage of a save, with a note if there is one. False if it had to leave to ask permission. */
export const makeHighlight = (h: NewHighlight) => change({ kind: 'create', h });

/** Set the note on one of your Skyreader highlights; an empty note takes it off. */
export const setHighlightNote = (uri: string, note: string) => change({ kind: 'note', uri, note });

/** Make one of your Skyreader highlights public on Margin, or private again. */
export const setHighlightPublic = (uri: string, on: boolean) => change({ kind: 'public', uri, on });

/** Whether a highlight's note can be changed here: one of yours, in your Skyreader highlights space. */
export function canEditNote(uri: string): boolean {
  const state = auth.current;
  const p = parseSpaceRecordUri(uri);
  return state.status === 'signedIn' && !!p && p.repo === state.did && p.spaceType === SKYREADER_HIGHLIGHTS_SPACE;
}

export const hasPendingHighlight = () => sessionStorage.getItem(PENDING_KEY) !== null;

/**
 * Back from asking for permission: make the change that was waiting, if the
 * permission was given. Call once signed in, after Skyreader's library and
 * your Margin notes have loaded, so a new highlight isn't drawn twice and an
 * edited one is there.
 */
export async function finishPendingHighlight() {
  const raw = sessionStorage.getItem(PENDING_KEY);
  const state = auth.current;
  if (!raw || state.status !== 'signedIn') return;
  sessionStorage.removeItem(PENDING_KEY);
  let stored: Stored;
  try {
    stored = JSON.parse(raw) as Stored;
  } catch {
    return;
  }
  // Stored before notes could be changed: a new highlight, with no kind.
  if (!('kind' in stored)) {
    const { did, ...h } = stored as { did: string } & Omit<NewHighlight, 'createdAt'> & { createdAt: string };
    stored = { did, kind: 'create', h };
  }
  if (stored.did !== state.did) return;
  if (!state[needs(stored)]) {
    highlighting.notice =
      stored.kind === 'public'
        ? 'Your highlight wasn’t made public: Canvas wasn’t given permission to publish highlights.'
        : `Your ${stored.kind === 'note' ? 'note' : 'highlight'} wasn’t saved: Canvas wasn’t given permission to make highlights.`;
    return;
  }
  try {
    await apply(
      state.did,
      stored.kind === 'create' ? { kind: 'create', h: { ...stored.h, createdAt: new Date(stored.h.createdAt) } } : stored,
    );
    highlighting.notice = done(stored);
  } catch (err) {
    highlighting.notice = `Couldn’t ${stored.kind === 'public' ? 'make' : 'save'} ${failed(stored)}: ${message(err)}`;
  }
}
