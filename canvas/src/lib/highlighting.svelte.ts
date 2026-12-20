/**
 * Making a highlight, or a highlight with a note, from text selected in a
 * Skyreader save (on its card, in the Read view or in a PDF's reader), and
 * adding or changing the note on one you have. The first write asks your PDS
 * for permission to write highlights, which leaves the page: the change waits
 * in this tab's storage and is made when you come back.
 */

import { auth, connectHighlights } from './atproto/auth.svelte';
import { parseSpaceRecordUri } from './atproto/uri';
import { XrpcError, xrpcGet } from './atproto/xrpc';
import { seed } from './canvas/resolve.svelte';
import { library } from './library.svelte';
import { SKYREADER_HIGHLIGHTS_SPACE } from './nsid';
import { highlightNoteRecord, withNote, writeHighlight, type NewHighlight } from './sources/highlightWrite';
import type { MarginNoteValue } from './sources/skyreader';

const PENDING_KEY = 'canvas:pendingHighlight';

export const highlighting = $state<{
  busy: boolean;
  /** What went wrong with the highlight being made, shown where it was asked for. */
  error: string | null;
  /** What became of a change that waited through the permission request, shown app-wide. */
  notice: string | null;
}>({ busy: false, error: null, notice: null });

type Change = { kind: 'create'; h: NewHighlight } | { kind: 'note'; uri: string; note: string };
type Stored = { did: string } & (
  | { kind: 'create'; h: Omit<NewHighlight, 'createdAt'> & { createdAt: string } }
  | { kind: 'note'; uri: string; note: string }
);

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Draw a written note at once: the library is what save cards and the readers mark their text from. */
function remember(uri: string, rkey: string, value: (typeof library.highlights)[number]['value']) {
  seed(uri, { type: 'highlight', note: value });
  const i = library.highlights.findIndex((x) => x.uri === uri);
  library.highlights = i < 0 ? [{ uri, rkey, value }, ...library.highlights] : library.highlights.with(i, { uri, rkey, value });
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
  // As it is now, not as it was when Canvas loaded: Skyreader may have changed its tags or passage since.
  let current: MarginNoteValue;
  try {
    ({ value: current } = await xrpcGet<{ value: MarginNoteValue }>(state.session, 'com.atproto.space.getRecord', {
      space: p.space,
      repo: p.repo,
      collection: p.collection,
      rkey: p.rkey,
    }));
  } catch (err) {
    if (err instanceof XrpcError && err.error === 'RecordNotFound') {
      library.highlights = library.highlights.filter((x) => x.uri !== change.uri);
      throw new Error('that highlight was deleted in Skyreader.');
    }
    throw err;
  }
  const record = withNote(current, change.note);
  await writeHighlight(state.session, did, record, p.rkey);
  remember(change.uri, p.rkey, record);
}

function stash(did: string, change: Change) {
  const stored: Stored =
    change.kind === 'create'
      ? { did, kind: 'create', h: { ...change.h, createdAt: change.h.createdAt.toISOString() } }
      : { did, ...change };
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(stored));
}

/** Make the change, or ask for permission first. True once it's written. */
async function change(c: Change): Promise<boolean> {
  const state = auth.current;
  if (state.status !== 'signedIn' || highlighting.busy) return false;
  highlighting.error = null;
  if (!state.highlights) {
    stash(state.did, c);
    try {
      await connectHighlights();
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
    highlighting.error = `Couldn’t save ${c.kind === 'create' ? 'the highlight' : 'the note'}: ${message(err)}`;
    return false;
  } finally {
    highlighting.busy = false;
  }
}

/** Highlight a passage of a save, with a note if there is one. False if it had to leave to ask permission. */
export const makeHighlight = (h: NewHighlight) => change({ kind: 'create', h });

/** Set the note on one of your Skyreader highlights; an empty note takes it off. */
export const setHighlightNote = (uri: string, note: string) => change({ kind: 'note', uri, note });

/** Whether a highlight's note can be changed here: one of yours, in your Skyreader highlights space. */
export function canEditNote(uri: string): boolean {
  const state = auth.current;
  const p = parseSpaceRecordUri(uri);
  return state.status === 'signedIn' && !!p && p.repo === state.did && p.spaceType === SKYREADER_HIGHLIGHTS_SPACE;
}

export const hasPendingHighlight = () => sessionStorage.getItem(PENDING_KEY) !== null;

/**
 * Back from asking for permission: make the change that was waiting, if the
 * permission was given. Call once signed in, after Skyreader's library has
 * loaded, so a new highlight isn't drawn twice and an edited one is there.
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
  const what = stored.kind === 'note' ? 'note' : 'highlight';
  if (!state.highlights) {
    highlighting.notice = `Your ${what} wasn’t saved: Canvas wasn’t given permission to make highlights.`;
    return;
  }
  try {
    await apply(
      state.did,
      stored.kind === 'create' ? { kind: 'create', h: { ...stored.h, createdAt: new Date(stored.h.createdAt) } } : stored,
    );
    highlighting.notice = stored.kind === 'note' ? 'Note saved.' : 'Highlight saved.';
  } catch (err) {
    highlighting.notice = `Couldn’t save your ${what}: ${message(err)}`;
  }
}
