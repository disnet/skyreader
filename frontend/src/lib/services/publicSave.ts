import { goto } from '$app/navigation';
import { saveBackingStore } from '$lib/stores/saveBacking.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import { toastStore, type ToastAction } from '$lib/stores/toast.svelte';
import { collectionPath } from '$lib/utils/viewNav';

/**
 * Whether a save just made is public, as each is while Everything is. Saving is one
 * press, and most of them say nothing, so this is where a reader hears it.
 */
export async function isPublicSave(url: string | undefined): Promise<boolean> {
  // With no web address it stays with them.
  if (!url || !syncStore.isOnline) return false;
  if (!saveBackingStore.backing) await saveBackingStore.load();
  const { backing } = saveBackingStore;
  return Boolean(backing && backing.provider !== 'skyreader');
}

const show: ToastAction = {
  label: 'Show',
  run: () => void goto(collectionPath('everything')),
};

/** Finish a save's message: `done`, that it's public if it is, and one thing to do. */
export async function saidSaved(
  toast: number,
  url: string | undefined,
  done: string,
  action?: ToastAction
): Promise<void> {
  if (await isPublicSave(url))
    toastStore.update(
      toast,
      'success',
      `${done.replace(/\.$/, '')}. Public in Everything`,
      action ?? show
    );
  else toastStore.update(toast, 'success', done, action);
}

/** For a save that otherwise says nothing. */
export async function tellIfPublic(url: string | undefined): Promise<void> {
  if (!(await isPublicSave(url))) return;
  toastStore.update(toastStore.add(''), 'success', 'Saved. Public in Everything', show);
}
