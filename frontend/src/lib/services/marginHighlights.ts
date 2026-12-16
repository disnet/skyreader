import { api, ApiError, ScopeUpgradeError } from '$lib/services/api';
import { permissionToast } from '$lib/services/permissions';
import { syncQueue, rateLimitRetryAt, type MarginNotePayload } from '$lib/services/sync-queue';
import { syncStore } from '$lib/stores/sync.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import { marginPublishQueue } from '$lib/stores/marginPublishQueue.svelte';
import { marginSyncStore } from '$lib/stores/marginSync.svelte';
import type { Highlight } from '$lib/types';

// Shared Margin (at.margin.note) sync for highlights. Used both by the in-reader
// highlight popover (useHighlights) and the standalone Highlights view, so the
// dedup-key format and note payload stay identical across the two write paths —
// otherwise an offline save queued from one and deleted from the other could
// orphan a note on the PDS.

export function marginDedupKey(itemKey: string, highlightId: string): string {
  return `margin-note:${itemKey}:${highlightId}`;
}

/**
 * A delete gets a key of its own, naming the record it removes. Sharing the
 * highlight's key would let a later publish of the same highlight (Undo, or
 * Make private then Publish, both offline) merge over the queued delete: the
 * old public record would never be deleted, and a second one would be made.
 */
function marginDeleteKey(itemKey: string, highlightId: string, rkey: string): string {
  return `${marginDedupKey(itemKey, highlightId)}:delete:${rkey}`;
}

/** Queue a Margin publish for later, and show it as published meanwhile. */
async function enqueueCreate(
  itemKey: string,
  highlight: Highlight,
  source: string,
  title: string | undefined,
  retryAt: number | null = null
): Promise<void> {
  await syncQueue.enqueue(
    'create',
    'integration',
    marginDedupKey(itemKey, highlight.id),
    notePayload(itemKey, highlight, source, title),
    retryAt
  );
  marginPublishQueue.add(highlight.id);
  if (retryAt !== null) armRetry();
}

/**
 * A write the reader's PDS just refused for its rate limit was queued to go
 * after the reset: have the queue run then, rather than at the next app open.
 */
function armRetry(): void {
  void syncStore.triggerSync();
}

function notePayload(
  itemKey: string,
  highlight: Highlight,
  source: string,
  title: string | undefined,
  rkey?: string
): MarginNotePayload {
  return {
    kind: 'note',
    itemKey,
    highlightId: highlight.id,
    source,
    title,
    exact: highlight.selector.exact,
    prefix: highlight.selector.prefix,
    suffix: highlight.selector.suffix,
    note: highlight.note,
    ...(rkey ? { rkey } : {}),
  };
}

/**
 * Push a single highlight to the user's Margin (at.margin.note) and record the
 * resulting uri/rkey locally. No-op if it's already saved. Surfaces progress via
 * toasts and falls back to the offline sync queue. Returns true once the highlight
 * is saved (or queued), false on a hard failure (e.g. missing source URL).
 * `quiet` keeps it to the toasts that need the reader (a failure, a permission
 * to grant), for a caller publishing several and reporting them as one.
 */
export async function saveHighlightToMargin(
  itemKey: string,
  highlight: Highlight,
  source: string | null | undefined,
  title?: string,
  { quiet = false }: { quiet?: boolean } = {}
): Promise<boolean> {
  if (highlight.marginUri) return true; // already saved
  if (marginPublishQueue.has(highlight.id)) return true; // already queued

  if (!source) {
    const id = toastStore.add('No article URL to save to Margin');
    toastStore.update(id, 'error');
    return false;
  }

  if (!syncStore.isOnline) {
    await enqueueCreate(itemKey, highlight, source, title);
    if (quiet) return true;
    const id = toastStore.add('Queued save to Margin');
    toastStore.update(id, 'success');
    return true;
  }

  const id = quiet ? null : toastStore.add('Saving to Margin...');
  try {
    const result = await api.createMarginNote({
      source,
      title,
      exact: highlight.selector.exact,
      prefix: highlight.selector.prefix,
      suffix: highlight.selector.suffix,
      note: highlight.note,
    });
    await itemLabelsStore.setHighlightMargin(
      itemKey,
      highlight.id,
      { uri: result.uri, rkey: result.rkey },
      highlight.note ?? ''
    );
    if (id !== null) toastStore.update(id, 'success', 'Saved to Margin');
    return true;
  } catch (err) {
    if (err instanceof ScopeUpgradeError) {
      const prompt = permissionToast(err, 'margin');
      toastStore.update(
        id ?? toastStore.add(prompt.message),
        'error',
        prompt.message,
        prompt.action
      );
      return false;
    }
    console.error('Failed to save highlight to Margin, queueing:', err);
    await enqueueCreate(itemKey, highlight, source, title, rateLimitRetryAt(err));
    if (id !== null) toastStore.update(id, 'success', 'Queued save to Margin');
    return true;
  }
}

/**
 * Deleting a highlight that's on Margin, or making it private, deletes the
 * Margin note, which needs the Margin grant. Without it, refuse before changing
 * anything here and ask for it: a delete held on this device alone would let
 * every other device's Margin sync bring the highlight straight back. True
 * when the change must not go ahead. Unknown (never listed yet) lets it try.
 */
export function marginRemovalBlocked(highlights: readonly Highlight[]): boolean {
  if (marginSyncStore.writable !== false) return false;
  if (!highlights.some((highlight) => !!highlight.marginRkey)) return false;
  const prompt = permissionToast({}, 'margin');
  const id = toastStore.add(prompt.message);
  toastStore.update(id, 'error', prompt.message, prompt.action);
  return true;
}

/** Public on Margin, or about to be (a publish queued offline counts). */
export function isHighlightOnMargin(highlight: Highlight): boolean {
  return !!highlight.marginUri || marginPublishQueue.has(highlight.id);
}

// Visibility runs go one at a time, and a newer one takes over the highlights it
// names from an older one, after the highlight that one is on: a second click,
// or "Make private" while "Make public" is still working through a list, must
// never publish twice or keep going. Highlights the newer run doesn't name are
// left to the older one, so flipping one row's switch doesn't drop another's.
let visibilityRun: Promise<unknown> = Promise.resolve();
let visibilityGeneration = 0;
const latestVisibilityRun = new Map<string, number>();

/**
 * Make several of one item's highlights public on Margin, or private again,
 * quietly and one at a time. Each highlight is read as it stands when its turn
 * comes, so one already where it's asked to be is skipped. Resolves with the
 * ids it changed; a permission still to grant stops the run (after its one
 * prompt) rather than asking once per highlight.
 */
export function setHighlightsMarginVisibility(
  itemKey: string,
  highlightIds: readonly string[],
  makePublic: boolean,
  source: string | null | undefined,
  title?: string
): Promise<string[]> {
  const generation = ++visibilityGeneration;
  for (const id of highlightIds) latestVisibilityRun.set(id, generation);
  const run = visibilityRun.then(async () => {
    const changed: string[] = [];
    try {
      for (const id of highlightIds) {
        if (latestVisibilityRun.get(id) !== generation) continue;
        const hl = itemLabelsStore.getHighlights(itemKey).find((h) => h.id === id);
        if (!hl || isHighlightOnMargin(hl) === makePublic) continue;
        if (makePublic) {
          if (!(await saveHighlightToMargin(itemKey, hl, source, title, { quiet: true }))) break;
        } else {
          if (marginRemovalBlocked([hl])) break;
          if (hl.marginUri) await itemLabelsStore.setHighlightMargin(itemKey, id, null);
          await removeHighlightFromMargin(itemKey, hl);
        }
        changed.push(id);
      }
    } finally {
      for (const id of highlightIds) {
        if (latestVisibilityRun.get(id) === generation) latestVisibilityRun.delete(id);
      }
    }
    return changed;
  });
  // A failed run doesn't hold up the next one.
  visibilityRun = run.catch(() => {});
  return run;
}

/**
 * Delete the Margin note backing a highlight (if any). Cancels any still-queued
 * save first so it can't create an orphan note. Does NOT remove the local
 * highlight — pair with {@link itemLabelsStore.removeHighlight} (see
 * {@link deleteHighlight}).
 */
export async function removeHighlightFromMargin(
  itemKey: string,
  highlight: Highlight
): Promise<void> {
  // Drop any still-queued (unsynced) save so it never creates an orphan note.
  await syncQueue.cancelPending('integration', marginDedupKey(itemKey, highlight.id));
  marginPublishQueue.delete(highlight.id);
  if (!highlight.marginRkey) return; // never synced — nothing on the PDS
  const deleteKey = marginDeleteKey(itemKey, highlight.id, highlight.marginRkey);

  if (!syncStore.isOnline) {
    await syncQueue.enqueue(
      'delete',
      'integration',
      deleteKey,
      notePayload(itemKey, highlight, highlight.marginUri ?? '', undefined, highlight.marginRkey)
    );
    return;
  }
  try {
    await api.deleteMarginNote(highlight.marginRkey);
  } catch (err) {
    // Without the Margin grant the api has already asked for it; the delete
    // waits in the queue until it's given.
    if (err instanceof ScopeUpgradeError) marginSyncStore.setWritable(false);
    else console.error('Failed to delete Margin note, queueing:', err);
    const retryAt = rateLimitRetryAt(err);
    await syncQueue.enqueue(
      'delete',
      'integration',
      deleteKey,
      notePayload(itemKey, highlight, highlight.marginUri ?? '', undefined, highlight.marginRkey),
      retryAt
    );
    if (retryAt !== null) armRetry();
  }
}

/**
 * Update the note body on an already-synced Margin note (same rkey). The passed
 * highlight must carry the new `note` value. No-op if the highlight was never
 * pushed to Margin. Falls back to the offline sync queue. Returns true once the
 * update is applied (or queued).
 */
export async function updateHighlightNoteOnMargin(
  itemKey: string,
  highlight: Highlight,
  source: string | null | undefined,
  title?: string
): Promise<boolean> {
  if (!highlight.marginRkey) return true; // not on the PDS — nothing to update
  // The surface may not know the article's URL any more (an aged-out feed item);
  // an imported highlight still carries its own. An edit that can't be sent
  // would otherwise be read back over by the next Margin sync.
  source ||= highlight.sourceUrl;
  if (!source) return false;

  if (!syncStore.isOnline) {
    await syncQueue.enqueue(
      'update',
      'integration',
      marginDedupKey(itemKey, highlight.id),
      notePayload(itemKey, highlight, source, title, highlight.marginRkey)
    );
    return true;
  }

  try {
    await api.updateMarginNote(highlight.marginRkey, {
      source,
      title,
      exact: highlight.selector.exact,
      prefix: highlight.selector.prefix,
      suffix: highlight.selector.suffix,
      note: highlight.note,
    });
    await itemLabelsStore.setHighlightsMarginSynced(itemKey, [
      {
        highlightId: highlight.id,
        rkey: highlight.marginRkey,
        note: highlight.note,
        applyNote: false,
      },
    ]);
    return true;
  } catch (err) {
    if (isMarginNoteGone(err)) {
      await unlinkDeletedMarginNote(itemKey, highlight.id, highlight.marginRkey);
      return true;
    }
    // As for a delete: asked for already, and held in the queue until granted.
    if (err instanceof ScopeUpgradeError) marginSyncStore.setWritable(false);
    else console.error('Failed to update Margin note, queueing:', err);
    const retryAt = rateLimitRetryAt(err);
    await syncQueue.enqueue(
      'update',
      'integration',
      marginDedupKey(itemKey, highlight.id),
      notePayload(itemKey, highlight, source, title, highlight.marginRkey),
      retryAt
    );
    if (retryAt !== null) armRetry();
    return true;
  }
}

/**
 * The update was refused because the note no longer exists: it was deleted on
 * Margin. The backend won't recreate it (that would undo the deletion, and the
 * next poll would import the revived note as a second highlight).
 */
export function isMarginNoteGone(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && err.code === 'note_gone';
}

/**
 * Deleted on Margin: the highlight stays here, private, with the reader's edit.
 * Only while it still links to that record: it may have been republished as a
 * new one while the refused write was out.
 */
export async function unlinkDeletedMarginNote(
  itemKey: string,
  highlightId: string,
  rkey: string
): Promise<void> {
  const current = itemLabelsStore.getHighlights(itemKey).find((h) => h.id === highlightId);
  if (current?.marginRkey !== rkey) return;
  await itemLabelsStore.setHighlightMargin(itemKey, highlightId, null);
}

/**
 * Remove a highlight entirely: delete its Margin note (if synced) and drop the
 * local record. False, with nothing changed, when that needs a Margin grant the
 * reader hasn't given.
 */
export async function deleteHighlight(itemKey: string, highlight: Highlight): Promise<boolean> {
  if (marginRemovalBlocked([highlight])) return false;
  await removeHighlightFromMargin(itemKey, highlight);
  await itemLabelsStore.removeHighlight(itemKey, highlight.id);
  return true;
}
