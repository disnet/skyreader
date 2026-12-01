// Named `.component.test.ts` so it runs in the project that compiles runes.
//
// Signed out, draining the queue replays every entry against a session-gated
// API, each replay 401s, and a 401 is non-retryable: the entry is marked
// permanently failed and the write it carried is lost. triggerSync holds the
// queue until a user is signed in.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const processQueue = vi.fn(async () => ({ processed: 0, failed: 0 }));
vi.mock('$lib/services/sync-queue', () => ({
  syncQueue: {
    processQueue,
    getPendingCount: async () => 0,
    nextRetryAt: async () => null,
    setOnPendingCountChange: () => {},
    registerBackgroundSync: () => {},
  },
}));

const authState = { isAuthenticated: false };
vi.mock('./auth.svelte', () => ({
  auth: {
    get isAuthenticated() {
      return authState.isAuthenticated;
    },
  },
}));

const { syncStore } = await import('./sync.svelte');

describe('syncStore.triggerSync', () => {
  beforeEach(() => {
    processQueue.mockClear();
  });

  it('holds the queue while signed out', async () => {
    authState.isAuthenticated = false;
    await syncStore.triggerSync();
    expect(processQueue).not.toHaveBeenCalled();
  });

  it('drains it once a user is signed in', async () => {
    authState.isAuthenticated = true;
    await syncStore.triggerSync();
    expect(processQueue).toHaveBeenCalledTimes(1);
  });
});
