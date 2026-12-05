// A full sync with the reader's PDS, drained in batches, run right after the
// feed list is made public so an existing PDS library lands here at once.
//
// That library can be far bigger than the plan services. The backend says which
// feeds it parked or skipped, and dropping that on the floor is how a reader ends
// up with a short list and no idea why. The results go to syncNoticesStore, not
// to the caller, because a sync that pulls anything can unmount the screen that
// started it; the shell's banner renders them (see stores/syncNotices).
import { api, RateLimitError, type SyncLimitNotice } from '$lib/services/api';
import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
import { syncNoticesStore } from '$lib/stores/syncNotices.svelte';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runFullSync(): Promise<void> {
  let hasMore = true;
  let batches = 0;
  const allWarnings: string[] = [];
  const allNotices: SyncLimitNotice[] = [];
  syncNoticesStore.clear();
  while (hasMore && batches < 20) {
    batches++;
    try {
      const result = await api.triggerFullSync();
      allWarnings.push(
        ...(result.subscriptions?.warnings || []),
        ...(result.atmosphere?.warnings || [])
      );
      allNotices.push(
        ...(result.subscriptions?.limitNotices || []),
        ...(result.atmosphere?.limitNotices || [])
      );
      hasMore = result.hasMore || false;
    } catch (e) {
      if (e instanceof RateLimitError) {
        await sleep(Math.min(e.retryAfter, 60) * 1000);
        batches--;
        continue;
      }
      throw e;
    }
  }
  // Reported once the whole run is in: each batch counts only its own share,
  // so a per-batch report would quote a number that was never the total.
  syncNoticesStore.report(allNotices, allWarnings);
  await subscriptionsStore.load();
}
