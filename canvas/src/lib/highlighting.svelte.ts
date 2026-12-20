/**
 * Making a highlight, or a highlight with a note, from text selected in a
 * Skyreader save (on its card or in the Read view). The first one asks your
 * PDS for permission to write highlights, which leaves the page: the highlight
 * waits in this tab's storage and is written when you come back.
 */

import { auth, connectHighlights } from './atproto/auth.svelte';
import { seed } from './canvas/resolve.svelte';
import { library } from './library.svelte';
import { highlightNoteRecord, writeHighlight, type NewHighlight } from './sources/highlightWrite';

const PENDING_KEY = 'canvas:pendingHighlight';

export const highlighting = $state<{
  busy: boolean;
  /** What went wrong with the highlight being made, shown on its selection bar. */
  error: string | null;
  /** What became of a highlight that waited through the permission request, shown app-wide. */
  notice: string | null;
}>({ busy: false, error: null, notice: null });

type Stored = Omit<NewHighlight, 'createdAt'> & { createdAt: string; did: string };

async function write(did: string, h: NewHighlight) {
  const state = auth.current;
  if (state.status !== 'signedIn' || state.did !== did) return;
  const record = highlightNoteRecord(h);
  const { uri, rkey } = await writeHighlight(state.session, did, record);
  // Drawn at once: the library is what save cards and the Read view mark their text from.
  seed(uri, { type: 'highlight', note: record });
  library.highlights = [{ uri, rkey, value: record }, ...library.highlights];
}

/** Highlight a passage of a save, with a note if there is one. False if it had to leave to ask permission. */
export async function makeHighlight(h: NewHighlight): Promise<boolean> {
  const state = auth.current;
  if (state.status !== 'signedIn' || highlighting.busy) return false;
  highlighting.error = null;
  if (!state.highlights) {
    const stored: Stored = { ...h, createdAt: h.createdAt.toISOString(), did: state.did };
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(stored));
    try {
      await connectHighlights();
    } catch (err) {
      sessionStorage.removeItem(PENDING_KEY);
      highlighting.error = err instanceof Error ? err.message : String(err);
    }
    return false;
  }
  highlighting.busy = true;
  try {
    await write(state.did, h);
    return true;
  } catch (err) {
    highlighting.error = `Couldn’t save the highlight: ${err instanceof Error ? err.message : String(err)}`;
    return false;
  } finally {
    highlighting.busy = false;
  }
}

/**
 * Back from asking for permission: write the highlight that was waiting, if
 * the permission was given. Call once signed in, after Skyreader's library
 * has loaded, so it isn't drawn twice.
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
  if (stored.did !== state.did) return;
  if (!state.highlights) {
    highlighting.notice = 'Your highlight wasn’t saved: Canvas wasn’t given permission to make highlights.';
    return;
  }
  try {
    await write(state.did, { ...stored, createdAt: new Date(stored.createdAt) });
    highlighting.notice = 'Highlight saved.';
  } catch (err) {
    highlighting.notice = `Couldn’t save your highlight: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export const hasPendingHighlight = () => sessionStorage.getItem(PENDING_KEY) !== null;
