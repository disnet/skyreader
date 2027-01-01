import { browser } from '$app/environment';
import { api, OfflineError, SessionExpiredError, SessionRefreshError } from '$lib/services/api';
import { toastStore } from '$lib/stores/toast.svelte';
import type { ScopeFeature, User } from '$lib/types';

interface AuthState {
  user: User | null;
  isLoading: boolean;
  error: string | null;
  scopeUpgradeRequired: boolean;
  // The optional feature a 403 asked permission for. Null alongside
  // scopeUpgradeRequired means the session's core permissions are outdated.
  scopeUpgradeFeature: ScopeFeature | null;
  grantingPermissions: boolean;
}

// A trimmed profile for the login screen's "continue as" affordance. Persisted
// separately from 'skyreader-auth' so it SURVIVES logout — that's the whole
// point: a returning reader clicks their face instead of retyping a handle.
export interface LastUser {
  handle: string;
  displayName?: string;
  avatarUrl?: string;
}

// We keep a most-recent-first list of the accounts that have signed in on this
// device so the login screen can offer any of them, not just the latest.
const RECENT_USERS_KEY = 'skyreader-recent-users';
const MAX_RECENT_USERS = 5;
// Left behind by the retired guest reading mode, which kept a library in this
// browser with no account. Nobody can start one any more, but a browser that
// was in it still holds that library, and it is carried into the account on
// the first sign-in (appManager.migrateGuestSubscriptions, plus the sync queue
// for saves, reads and highlights). The marker says there is something to
// carry; the starter key lists the curated sample feeds it was seeded with, so
// they stay behind when the account already has a library.
const GUEST_KEY = 'skyreader-guest';
const GUEST_STARTER_KEY = 'skyreader-guest-starter';

function parseRecentUsers(raw: string | null): LastUser[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((u) => u && typeof u.handle === 'string' && u.handle)
      .map((u) => ({
        handle: u.handle as string,
        displayName: typeof u.displayName === 'string' ? u.displayName : undefined,
        avatarUrl: typeof u.avatarUrl === 'string' ? u.avatarUrl : undefined,
      }));
  } catch {
    return [];
  }
}

function rememberLastUser(user: User) {
  if (!browser) return;
  const entry: LastUser = {
    handle: user.handle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  };
  const existing = parseRecentUsers(localStorage.getItem(RECENT_USERS_KEY));
  // Move this account to the front, drop any prior entry for the same handle,
  // and cap the list. Dedup by handle so a re-login just refreshes the profile.
  const next = [entry, ...existing.filter((u) => u.handle !== entry.handle)].slice(
    0,
    MAX_RECENT_USERS
  );
  localStorage.setItem(RECENT_USERS_KEY, JSON.stringify(next));
}

export function getRecentUsers(): LastUser[] {
  if (!browser) return [];
  return parseRecentUsers(localStorage.getItem(RECENT_USERS_KEY));
}

// Drop a single account from the remembered list (the login screen's "remove"
// affordance). Returns the remaining list for convenience.
export function forgetRecentUser(handle: string): LastUser[] {
  if (!browser) return [];
  const next = parseRecentUsers(localStorage.getItem(RECENT_USERS_KEY)).filter(
    (u) => u.handle !== handle
  );
  localStorage.setItem(RECENT_USERS_KEY, JSON.stringify(next));
  return next;
}

function createAuthStore() {
  let state = $state<AuthState>({
    user: null,
    isLoading: true,
    error: null,
    scopeUpgradeRequired: false,
    scopeUpgradeFeature: null,
    grantingPermissions: false,
  });

  let hasGuestLibrary = browser && localStorage.getItem(GUEST_KEY) === '1';
  // Set by an explicit logout, so the route guard sends the reader home rather
  // than straight back to the sign-in screen they just left.
  let loggedOut = false;
  let deleting = false;

  // Handle 401 - session expired/invalid on the backend
  function handleUnauthorized() {
    // A leftover guest library with no account behind it is not a session to
    // tear down: clearing it here would throw away what the next sign-in is
    // about to carry over.
    if (hasGuestLibrary && !state.user) return;
    // The account is being deleted, which ends its sessions before it answers.
    if (deleting) return;
    console.log('Handling unauthorized - clearing session');
    // Do not leave the previous account's IndexedDB rows behind for whoever
    // uses this browser next.
    void clearLocalSession({ hold: true }).finally(() => {
      if (browser) window.location.href = '/auth/login';
    });
  }

  // Restore session from localStorage on init
  // User data is cached for display, but session is verified via cookie
  if (browser) {
    const stored = localStorage.getItem('skyreader-auth');
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        // Support both old format { user, sessionId } and new format { user }
        state.user = parsed.user;
      } catch {
        localStorage.removeItem('skyreader-auth');
      }
    }
    state.isLoading = false;

    // Set up 401 handler
    api.setOnUnauthorized(handleUnauthorized);

    // Set up scope upgrade handler
    api.setOnScopeUpgradeRequired((feature) => {
      state.scopeUpgradeRequired = true;
      state.scopeUpgradeFeature = feature ?? null;
    });
  }

  // Set user after successful authentication
  // Session is managed via HTTP-only cookies
  function setUser(user: User) {
    const previousDid = state.user?.did;
    state.user = user;
    loggedOut = false;
    state.error = null;

    if (browser) {
      // Store only user info for display caching (session is in HTTP-only cookie)
      localStorage.setItem('skyreader-auth', JSON.stringify({ user }));
      rememberLastUser(user);
      // Hand back the writes an expired session parked (see clearLocalSession),
      // but only to the account that made them; anything held for a different
      // DID is dropped here rather than lingering. Skipped on the no-op
      // re-confirmation of an already-live session so a normal focus check
      // doesn't re-queue anything.
      if (previousDid !== user.did) {
        void import('$lib/services/db').then(({ releaseHeldSyncQueue }) =>
          releaseHeldSyncQueue(user.did)
        );
      }
    }
  }

  // The leftover guest library has been carried into the account.
  function finishGuestMigration() {
    if (!browser) return;
    localStorage.removeItem(GUEST_KEY);
    localStorage.removeItem(GUEST_STARTER_KEY);
    hasGuestLibrary = false;
  }

  // The reader at the sign-in page says the leftover guest library isn't theirs
  // (a shared or borrowed browser): erase it rather than carry it into their
  // account. Its queued writes go too, so nothing of it reaches the backend.
  async function discardGuestLibrary() {
    if (!browser || !hasGuestLibrary || state.user) return;
    // Read storage again, not this tab's copy: someone may have signed in from
    // another tab since this page loaded, and the database is theirs now.
    if (localStorage.getItem(GUEST_KEY) !== '1' || localStorage.getItem('skyreader-auth')) {
      hasGuestLibrary = localStorage.getItem(GUEST_KEY) === '1';
      return;
    }
    await clearLocalData();
    finishGuestMigration();
  }

  // Which local subscriptions came from the curated starter channels rather
  // than from the reader's own choices.
  function starterRkeys(): string[] {
    if (!browser) return [];
    try {
      const parsed = JSON.parse(localStorage.getItem(GUEST_STARTER_KEY) || '[]');
      return Array.isArray(parsed) ? parsed.filter((r): r is string => typeof r === 'string') : [];
    } catch {
      return [];
    }
  }

  // Prime the display cache WITHOUT flipping auth state. Used by the OAuth
  // callback when bouncing straight back to a public page (e.g. a linkblog):
  // keeping the 'skyreader-auth' marker lets a later app visit restore the
  // session, but we must NOT set state.user here — that would mount the
  // authenticated app chrome (the shell + appManager.initialize) for a frame
  // before the redirect, flashing the full app on the way out.
  function cacheUser(user: User) {
    if (browser) {
      localStorage.setItem('skyreader-auth', JSON.stringify({ user }));
      rememberLastUser(user);
    }
  }

  async function clearLocalData(options?: { holdSyncQueueFor?: string }) {
    if (!browser) return;
    // Dynamically imported so the IndexedDB layer (Dexie) and background-sync
    // service stay out of the always-loaded auth chunk.
    const [{ clearAllData }, { unregisterPeriodicSync }] = await Promise.all([
      import('$lib/services/db'),
      import('$lib/services/backgroundRefresh'),
    ]);
    await clearAllData(options);
    await unregisterPeriodicSync();
  }

  // `hold`: an INVOLUNTARY teardown (the session expired under us). The reader
  // never asked to log out, so their unsynced writes — an offline highlight, a
  // save, a read position — must not be collateral. Held entries are parked
  // against the departing DID: inert for everyone (guests included) until that
  // same account signs back in. An explicit logout does NOT hold, because there
  // the reader IS asking for their data to be off this browser.
  async function clearLocalSession(options?: { hold?: boolean }) {
    const owner = options?.hold ? state.user?.did : undefined;
    state.user = null;
    if (browser) {
      localStorage.removeItem('skyreader-auth');
      await clearLocalData(owner ? { holdSyncQueueFor: owner } : undefined);
    }
  }

  async function logout() {
    loggedOut = true;
    try {
      await api.logout();
    } catch {
      // Ignore logout errors
    }

    await clearLocalSession();
  }

  // Delete the account, then clear this browser: what a logout clears, and the rest that
  // a logout leaves for the reader's return. Throws, with nothing cleared, if the server
  // refused.
  async function deleteAccount() {
    const handle = state.user?.handle;
    deleting = true;
    try {
      await api.deleteAccount();
      loggedOut = true;
      if (handle) forgetRecentUser(handle);
      // The account is gone whatever becomes of this, so it can't report a failure.
      await clearLocalSession().catch((error) => console.error('Clearing data failed', error));
      await forgetDevice().catch((error) => console.error('Clearing storage failed', error));
    } finally {
      deleting = false;
    }
  }

  // Recent reads, last visits, dismissals, settings: everything kept here but the other
  // accounts that have signed in on this browser. And the API answers the service worker keeps.
  async function forgetDevice() {
    if (!browser) return;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key !== RECENT_USERS_KEY) localStorage.removeItem(key);
    }
    if (typeof caches !== 'undefined') await caches.delete('skyreader-api');
  }

  // Verify session is still valid by calling the backend
  async function verifySession(): Promise<boolean> {
    try {
      const user = await api.getMe();
      setUser(user);
      return true;
    } catch (error) {
      // Only a CONFIRMED 401 (the backend agreed the session is gone) may tear
      // down local state. Everything else — offline, a mid-refresh 503, an
      // unconfirmed 401, a raw `TypeError: Failed to fetch` from a backend blip
      // or captive portal, a 500 — is transient. verifySession runs on every
      // window focus and polls during supporter checkout, so treating those as
      // a logout would wipe a reader's whole cached library over a few seconds
      // of bad network.
      if (!(error instanceof SessionExpiredError)) {
        return !!state.user;
      }

      // A leftover guest library is waiting for the next sign-in; keep it.
      if (hasGuestLibrary && !state.user) return false;
      if (deleting) return false;
      await clearLocalSession({ hold: true });
      return false;
    }
  }

  // The backend refuses any returnUrl containing `//`, so a share link that
  // arrived with an unencoded URL in its query (`/save?url=https://…`, as some
  // Shortcuts send it) would come back to `/` and drop the save. Re-serializing
  // the query percent-encodes every value.
  function normalizeReturnUrl(target: string): string {
    const [path, query] = target.split(/\?(.*)/s, 2);
    return query ? `${path}?${new URLSearchParams(query).toString()}` : path;
  }

  // Progressive scopes: ask the provider for the permissions `features` need and
  // come back to `returnUrl` (default: this page) still signed in. Navigates
  // away on success; the backend's callback swaps in the upgraded session.
  // `features` empty re-grants the core permissions of an outdated session.
  async function grantPermissions(features: ScopeFeature[] = [], returnUrl?: string) {
    if (!browser || state.grantingPermissions) return;
    const target = normalizeReturnUrl(
      returnUrl ?? window.location.pathname + window.location.search
    );
    state.grantingPermissions = true;
    try {
      const authUrl = await api.requestPermissions(features, target);
      window.location.href = authUrl;
      // Stay "granting" while the browser leaves, so the button can't double-fire.
    } catch (error) {
      state.grantingPermissions = false;
      if (error instanceof OfflineError || !navigator.onLine) {
        toastStore.update(toastStore.add(''), 'error', 'You’re offline. Connect to allow access.');
        return;
      }
      if (error instanceof SessionExpiredError) return; // the 401 handler redirects
      // Anything else (an older backend without the upgrade route, a provider
      // error): fall back to a full sign-in. That restores everything the account
      // granted before, though not a feature it's asking for the first time.
      console.error('Permission request failed, falling back to sign-in:', error);
      window.location.href = `/auth/login?returnUrl=${encodeURIComponent(target)}`;
    }
  }

  function setError(error: string) {
    state.error = error;
  }

  function clearError() {
    state.error = null;
  }

  return {
    get user() {
      return state.user;
    },
    get isLoading() {
      return state.isLoading;
    },
    get isAuthenticated() {
      return !!state.user;
    },
    get loggedOut() {
      return loggedOut;
    },
    // A library from the retired guest mode is waiting to be carried into the
    // account on sign-in.
    get hasGuestData() {
      return hasGuestLibrary;
    },
    get error() {
      return state.error;
    },
    get scopeUpgradeRequired() {
      return state.scopeUpgradeRequired;
    },
    get scopeUpgradeFeature() {
      return state.scopeUpgradeFeature;
    },
    get grantingPermissions() {
      return state.grantingPermissions;
    },
    dismissScopeUpgrade() {
      state.scopeUpgradeRequired = false;
      state.scopeUpgradeFeature = null;
    },
    grantPermissions,
    setUser,
    cacheUser,
    finishGuestMigration,
    discardGuestLibrary,
    starterRkeys,
    verifySession,
    logout,
    deleteAccount,
    setError,
    clearError,
  };
}

export const auth = createAuthStore();
