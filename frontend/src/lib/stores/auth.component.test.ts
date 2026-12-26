// Account caches share one unscoped Dexie database. These tests pin the
// ownership boundary: losing a verified session must erase account-owned rows
// before anyone else uses the browser, and a library left over from the retired
// guest mode must survive until the sign-in that carries it over.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = {
  logout: vi.fn(async () => {}),
  deleteAccount: vi.fn(async () => {}),
  getMe: vi.fn(),
  setOnUnauthorized: vi.fn(),
  setOnScopeUpgradeRequired: vi.fn(),
};

class SessionExpiredError extends Error {}
vi.mock('$lib/services/api', () => ({
  api,
  OfflineError: class OfflineError extends Error {},
  SessionExpiredError,
  SessionRefreshError: class SessionRefreshError extends Error {},
}));

const clearAllData = vi.fn(async (_options?: { holdSyncQueueFor?: string }) => {});
const releaseHeldSyncQueue = vi.fn(async () => 0);
const unregisterPeriodicSync = vi.fn(async () => {});
vi.mock('$lib/services/db', () => ({ clearAllData, releaseHeldSyncQueue }));
vi.mock('$lib/services/backgroundRefresh', () => ({ unregisterPeriodicSync }));

const { auth, getRecentUsers } = await import('./auth.svelte');

const user = {
  did: 'did:plc:account',
  handle: 'reader.example',
  displayName: 'Reader',
  tier: 'free',
  limits: { maxSubscriptions: 100 },
};

describe('auth local-data ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.finishGuestMigration();
    auth.setUser(user as Parameters<typeof auth.setUser>[0]);
  });

  it('clears account data when session verification fails definitively', async () => {
    api.getMe.mockRejectedValueOnce(new SessionExpiredError('expired'));

    await expect(auth.verifySession()).resolves.toBe(false);

    expect(auth.user).toBeNull();
    expect(clearAllData).toHaveBeenCalledOnce();
    expect(unregisterPeriodicSync).toHaveBeenCalledOnce();
    expect(localStorage.getItem('skyreader-auth')).toBeNull();
  });

  // verifySession runs on every window focus and polls during checkout, so a
  // backend blip must not be mistaken for a logout: that would wipe the whole
  // cached library over a few seconds of bad network.
  it.each([
    ['a network failure', new TypeError('Failed to fetch')],
    ['a server error', new Error('HTTP 500')],
  ])('keeps the session and the local library through %s', async (_label, error) => {
    api.getMe.mockRejectedValueOnce(error);

    await expect(auth.verifySession()).resolves.toBe(true);

    expect(auth.user).not.toBeNull();
    expect(clearAllData).not.toHaveBeenCalled();
    expect(localStorage.getItem('skyreader-auth')).not.toBeNull();
  });

  // An expiry the reader did not ask for must not take their unsynced writes
  // with it; the queue is parked against the departing DID and handed back when
  // that same account signs in again.
  it('holds the sync queue for the departing account on an involuntary expiry', async () => {
    api.getMe.mockRejectedValueOnce(new SessionExpiredError('expired'));

    await auth.verifySession();

    expect(clearAllData).toHaveBeenCalledWith({ holdSyncQueueFor: user.did });
  });

  it('does not hold the sync queue on an explicit logout', async () => {
    await auth.logout();

    expect(clearAllData).toHaveBeenCalledWith(undefined);
  });

  // The route guard sends a reader who logged out on purpose home, not back to
  // the sign-in screen; an expiry still goes through sign-in.
  it('remembers an explicit logout until the next sign-in', async () => {
    await auth.logout();
    expect(auth.loggedOut).toBe(true);

    auth.setUser(user as Parameters<typeof auth.setUser>[0]);
    expect(auth.loggedOut).toBe(false);
  });

  it('clears this browser once the account is deleted, and forgets its face', async () => {
    expect(getRecentUsers()).toHaveLength(1);
    await auth.deleteAccount();
    expect(auth.user).toBeNull();
    expect(auth.loggedOut).toBe(true);
    expect(clearAllData).toHaveBeenCalledWith(undefined);
    expect(getRecentUsers()).toEqual([]);
  });

  it('leaves nothing of a deleted account in this browser, whatever fails locally', async () => {
    localStorage.setItem(
      'skyreader-recent-users',
      JSON.stringify([{ handle: user.handle }, { handle: 'b.example' }])
    );
    localStorage.setItem('skyreader-recent-reads:did:plc:account', '[]');
    const deleteCache = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: deleteCache });
    clearAllData.mockRejectedValueOnce(new Error('blocked'));
    await auth.deleteAccount();
    expect(localStorage.getItem('skyreader-recent-reads:did:plc:account')).toBeNull();
    expect(getRecentUsers().map((u) => u.handle)).toEqual(['b.example']);
    expect(deleteCache).toHaveBeenCalledWith('skyreader-api');
    vi.unstubAllGlobals();
  });

  it("doesn't take the 401s of a deletion under way for an expired session", async () => {
    api.deleteAccount.mockImplementationOnce(async () => {
      api.getMe.mockRejectedValueOnce(new SessionExpiredError('expired'));
      await auth.verifySession();
      expect(clearAllData).not.toHaveBeenCalled();
    });
    await auth.deleteAccount();
    expect(clearAllData).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('keeps everything when the server refuses to delete the account', async () => {
    api.deleteAccount.mockRejectedValueOnce(new Error('billing_failed'));
    await expect(auth.deleteAccount()).rejects.toThrow();
    expect(auth.user).not.toBeNull();
    expect(clearAllData).not.toHaveBeenCalled();
  });

  it('releases held writes when the same account signs back in', async () => {
    api.getMe.mockRejectedValueOnce(new SessionExpiredError('expired'));
    await auth.verifySession();
    vi.clearAllMocks();

    auth.setUser(user as Parameters<typeof auth.setUser>[0]);
    await vi.waitFor(() => expect(releaseHeldSyncQueue).toHaveBeenCalledWith(user.did));
  });

  it('forgets a carried-over guest library once it has migrated', () => {
    localStorage.setItem('skyreader-guest-starter', JSON.stringify(['abcdefghijklm']));

    auth.finishGuestMigration();

    expect(auth.hasGuestData).toBe(false);
    expect(auth.starterRkeys()).toEqual([]);
    expect(localStorage.getItem('skyreader-guest')).toBeNull();
  });
});

// The store reads the leftover-guest marker once, when it is created, so these
// run against a fresh module with the marker already set.
describe('a library left over from guest mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    localStorage.clear();
    localStorage.setItem('skyreader-guest', '1');
  });

  it('is reported for the next sign-in to carry over', async () => {
    const { auth: fresh } = await import('./auth.svelte');
    expect(fresh.hasGuestData).toBe(true);
  });

  // A shared browser: whoever signs in next must be able to refuse it.
  it('can be discarded before sign-in, queued writes and all', async () => {
    const { auth: fresh } = await import('./auth.svelte');

    await fresh.discardGuestLibrary();

    expect(clearAllData).toHaveBeenCalledWith(undefined);
    expect(fresh.hasGuestData).toBe(false);
    expect(localStorage.getItem('skyreader-guest')).toBeNull();
  });

  it('is not discarded from under a signed-in account', async () => {
    const { auth: fresh } = await import('./auth.svelte');
    fresh.setUser(user as Parameters<typeof fresh.setUser>[0]);
    vi.clearAllMocks();

    await fresh.discardGuestLibrary();

    expect(clearAllData).not.toHaveBeenCalled();
    expect(fresh.hasGuestData).toBe(true);
  });

  // Another tab signed in (and carried the library over) after this page
  // loaded: the database belongs to that account now.
  it('is not discarded once another tab has signed in', async () => {
    const { auth: fresh } = await import('./auth.svelte');
    localStorage.removeItem('skyreader-guest');
    localStorage.setItem('skyreader-auth', JSON.stringify({ user }));

    await fresh.discardGuestLibrary();

    expect(clearAllData).not.toHaveBeenCalled();
    expect(fresh.hasGuestData).toBe(false);
  });

  it('survives a stray session check while signed out', async () => {
    const { auth: fresh } = await import('./auth.svelte');
    api.getMe.mockRejectedValueOnce(new SessionExpiredError('no session'));

    await expect(fresh.verifySession()).resolves.toBe(false);

    expect(clearAllData).not.toHaveBeenCalled();
    expect(fresh.hasGuestData).toBe(true);
  });
});
