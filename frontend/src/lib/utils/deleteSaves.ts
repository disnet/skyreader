// Deleting saves on the reader's word, with a way back: the toast's Undo now, and
// Settings → Saved articles for 30 days (library/SavedTrash). On the server a
// deleted save goes to the trash whole, so Undo puts it back as it was, with its
// text, files and collections. Saves kept in Semble or Margin leave that
// collection when they're deleted, and there is no Undo for that.
import { api } from '$lib/services/api';
import { syncQueue } from '$lib/services/sync-queue';
import { deskStore } from '$lib/stores/desk.svelte';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { shelfStore } from '$lib/stores/shelf.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import type { SavedItem } from '$lib/types';

/** Saves the server puts back in one request. */
export const RESTORE_BATCH = 50;
/** Long enough to see that it was the wrong one. */
const UNDO_MS = 10_000;

/** Deleted from the Shelf, it says so there; from anywhere else, at the Queue. */
const here = () => (location.pathname === '/shelf' ? 'shelf' : 'queue');

const count = (n: number) => (n === 1 ? '1 item' : `${n.toLocaleString()} items`);

/** Whether a deleted save waits in the trash. False until the backing is known. */
export async function deletesCanBeUndone(): Promise<boolean> {
  if (!saveBackingStore.loaded || !saveBackingStore.backing) await saveBackingStore.load();
  return saveBackingStore.backing?.provider === 'skyreader';
}

export async function deleteSavesWithUndo(rkeys: string[]): Promise<void> {
  if (rkeys.length === 0) return;
  const n = rkeys.length;
  const toast = toastStore.add(n === 1 ? 'Deleting…' : `Deleting ${count(n)}…`, here());
  const rows = await savesStore.rowsFor(rkeys);
  const putBackOnDesk = deskStore.rememberSaves(rows);
  const undoable = deletesCanBeUndone();
  const sent = savesStore.removeMany(rkeys, (done) => {
    if (n > 1) {
      toastStore.update(toast, 'pending', `Deleting ${count(n)}… ${done.toLocaleString()} done`);
    }
  });
  const putBackInCollections = shelfStore.forgetSaves(rkeys);
  await sent;
  // One the server never heard of (made offline, still queued) is only gone.
  const kept = rows.filter((r) => r.uri !== '');
  toastStore.update(
    toast,
    'success',
    n === 1 ? 'Deleted' : `Deleted ${count(n)}`,
    kept.length > 0 && (await undoable)
      ? {
          label: 'Undo',
          run: () =>
            void undoDelete(kept, (back) => {
              putBackInCollections(back);
              putBackOnDesk(back);
            }),
        }
      : undefined,
    kept.length > 0 ? UNDO_MS : undefined
  );
}

async function undoDelete(rows: SavedItem[], placeBack: (rkeys: Set<string>) => void) {
  const toast = toastStore.add(
    rows.length === 1 ? 'Putting it back…' : 'Putting them back…',
    here()
  );
  const rkeys = rows.map((r) => r.rkey);
  const back = new Set<string>();
  // Not in the trash, nor saved again: nowhere to be found.
  let lost = 0;
  try {
    // A delete still queued is dropped. The server may have taken it all the same
    // (its answer lost on the way), so it's asked about those too.
    const waiting = await syncQueue.pendingSavedRkeys('delete');
    const queued = new Set(rkeys.filter((r) => waiting.has(r)));
    if (queued.size > 0) await syncQueue.clearSavedDeletes([...queued]);
    const ask = syncStore.isOnline ? rkeys : rkeys.filter((r) => !queued.has(r));
    for (const rkey of rkeys) if (!ask.includes(rkey)) back.add(rkey);
    for (let i = 0; i < ask.length; i += RESTORE_BATCH) {
      const result = await api.restoreSavedTrash(ask.slice(i, i + RESTORE_BATCH));
      for (const rkey of result.restored) back.add(rkey);
      for (const rkey of result.missing) {
        if (queued.has(rkey)) back.add(rkey);
        else lost++;
      }
    }
  } catch (err) {
    console.error('Failed to put deleted saves back:', err);
    lost++;
  }
  if (back.size > 0) {
    await savesStore.putBack(rows.filter((r) => back.has(r.rkey)));
    placeBack(back);
  }
  if (lost > 0) {
    toastStore.update(
      toast,
      'error',
      rows.length === 1 ? "Couldn't put it back" : "Couldn't put them all back",
      { label: 'Recently deleted', href: '/settings/library#saved' }
    );
  } else if (back.size === 0) {
    toastStore.update(toast, 'success', 'Already in your saves');
  } else {
    toastStore.update(
      toast,
      'success',
      back.size === 1 ? 'Put back' : `Put back ${count(back.size)}`
    );
  }
}
