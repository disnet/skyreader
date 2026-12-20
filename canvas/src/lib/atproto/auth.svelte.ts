/**
 * The signed-in session. Browser-only OAuth (no backend): the session lives in
 * IndexedDB and every request to your PDS is DPoP-signed by the client library.
 */

import {
  BrowserOAuthClient,
  buildAtprotoLoopbackClientMetadata,
  type OAuthSession,
} from '@atproto/oauth-client-browser';
import { clientMetadata } from './client-metadata';
import {
  ALL_SCOPES,
  BASE_SCOPES,
  PRIVATE_CANVAS_SCOPE,
  grantsPrivateCanvases,
  grantsSemble,
  grantsSharing,
  grantsSkyreader,
  scopeString,
  SIGN_IN_SCOPES,
  SEMBLE_SCOPES,
  SHARED_SCOPES,
  SKYREADER_SCOPES,
} from './scopes';
import { PUBLIC_APPVIEW } from './identity';

type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut'; error?: string }
  | {
      status: 'signedIn';
      did: string;
      handle: string;
      /** Profile picture URL from the Bluesky appview, when there is one. */
      avatar?: string;
      session: OAuthSession;
      skyreader: boolean;
      /** Whether connections can be shared to Semble (asked for on first share). */
      semble: boolean;
      /** False when the PDS refused the canvas space scope: you can sign in and look around, but no canvas can be kept. */
      privateCanvases: boolean;
      /** Whether canvases can be shared and shared ones opened (asked for on first use). */
      sharing: boolean;
    };

export const auth = $state<{ current: AuthState }>({ current: { status: 'loading' } });

let client: BrowserOAuthClient | null = null;

function isLoopback(hostname: string) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function makeClient(): BrowserOAuthClient {
  const { hostname } = window.location;
  const handleResolver = PUBLIC_APPVIEW;
  if (isLoopback(hostname)) {
    // Development: the loopback client, whose metadata the auth server derives
    // from the client_id itself, so the scope ceiling must ride in it.
    const { port } = window.location;
    const clientMetadata = buildAtprotoLoopbackClientMetadata({
      scope: scopeString(ALL_SCOPES),
      redirect_uris: [`http://127.0.0.1${port ? `:${port}` : ''}/`],
    });
    return new BrowserOAuthClient({ handleResolver, clientMetadata });
  }
  // Deployed: /client-metadata.json is served for this same origin (functions/).
  return new BrowserOAuthClient({ handleResolver, clientMetadata: clientMetadata(window.location.origin) });
}

/** An account that has signed in on this browser, offered on the sign-in screen to continue as. */
export interface RecentAccount {
  did: string;
  handle: string;
  name?: string;
  avatar?: string;
}

const RECENT_KEY = 'canvas:recentAccounts';
const RECENT_MAX = 5;

export function recentAccounts(): RecentAccount[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((a) => a && typeof a.did === 'string' && typeof a.handle === 'string') : [];
  } catch {
    return [];
  }
}

function rememberAccount(account: RecentAccount) {
  const rest = recentAccounts().filter((a) => a.did !== account.did);
  localStorage.setItem(RECENT_KEY, JSON.stringify([account, ...rest].slice(0, RECENT_MAX)));
}

export function forgetAccount(did: string): RecentAccount[] {
  const rest = recentAccounts().filter((a) => a.did !== did);
  localStorage.setItem(RECENT_KEY, JSON.stringify(rest));
  return rest;
}

async function adopt(session: OAuthSession) {
  let handle: string = session.did;
  let name: string | undefined;
  let avatar: string | undefined;
  try {
    const res = await fetch(
      `${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(session.did)}`,
    );
    if (res.ok) {
      const p = (await res.json()) as { handle: string; displayName?: string; avatar?: string };
      handle = p.handle;
      name = p.displayName?.trim() || undefined;
      avatar = p.avatar || undefined;
    }
  } catch {
    // The handle and avatar are cosmetic; the DID is enough to work with.
  }
  if (handle !== session.did) rememberAccount({ did: session.did, handle, ...(name ? { name } : {}), ...(avatar ? { avatar } : {}) });
  const info = await session.getTokenInfo(false).catch(() => null);
  auth.current = {
    status: 'signedIn',
    did: session.did,
    handle,
    avatar,
    session,
    skyreader: grantsSkyreader(info?.scope),
    semble: grantsSemble(info?.scope),
    privateCanvases: grantsPrivateCanvases(info?.scope),
    sharing: grantsSharing(info?.scope),
  };
}

/**
 * Set once an auth server has refused the space scope (a PDS without Spaces,
 * or one that can't resolve the canvas space declaration). Sign-in then asks
 * for no more than signing in: no canvas can be made or opened. Kept for this
 * tab only (it has to outlast the OAuth redirect), so a PDS that gains Spaces,
 * or a declaration published since, is tried again next time.
 */
const NO_SPACES_KEY = 'canvas:noSpaces';
const spacesRefused = () => sessionStorage.getItem(NO_SPACES_KEY) === '1';
/** Set once an auth server has refused Skyreader's spaces at sign-in: sign-in then asks for canvases alone. */
const NO_SKYREADER_KEY = 'canvas:noSkyreader';
const skyreaderRefused = () => sessionStorage.getItem(NO_SKYREADER_KEY) === '1';
const isScopeRefusal = (err: unknown) => /invalid_scope|space declaration/i.test(String((err as Error)?.message ?? err));

/** Your canvases, unless they were refused before. */
function canvasScopes(): string[] {
  return spacesRefused() ? SIGN_IN_SCOPES : [...SIGN_IN_SCOPES, PRIVATE_CANVAS_SCOPE];
}

/** What sign-in asks for: canvases and Skyreader, dropping whichever was refused before. */
function baseScopes(): string[] {
  return spacesRefused() || skyreaderRefused() ? canvasScopes() : BASE_SCOPES;
}

/** Set while asking for an extra grant, so a refusal of it isn't taken for a refusal of private canvases. */
const ASKING_KEY = 'canvas:askingFor';
const EXTRA_NAMES: Record<Extra, string> = { skyreader: 'Skyreader', semble: 'Semble connections', sharing: 'shared canvases' };

export async function initAuth() {
  const asking = sessionStorage.getItem(ASKING_KEY) as Extra | null;
  sessionStorage.removeItem(ASKING_KEY);
  try {
    client = makeClient();
    const result = await client.init();
    if (result?.session) await adopt(result.session);
    else auth.current = { status: 'signedOut' };
  } catch (err) {
    console.error(err);
    if (isScopeRefusal(err) && asking && asking in EXTRA_NAMES) {
      auth.current = { status: 'signedOut', error: `Your PDS could not grant access to ${EXTRA_NAMES[asking]}. Sign in again to carry on without it.` };
      return;
    }
    // Refused at sign-in: Skyreader goes first, so canvases alone are tried before giving up on spaces.
    if (isScopeRefusal(err) && !skyreaderRefused() && !spacesRefused()) {
      sessionStorage.setItem(NO_SKYREADER_KEY, '1');
      auth.current = { status: 'signedOut', error: 'Your PDS could not grant access to your Skyreader saves and highlights. Sign in again to carry on without them.' };
      return;
    }
    if (isScopeRefusal(err) && !spacesRefused()) {
      sessionStorage.setItem(NO_SPACES_KEY, '1');
      auth.current = {
        status: 'signedOut',
        error: 'Your PDS could not grant access to your canvas space, so it can’t keep canvases. Canvases need a PDS with Spaces.',
      };
      return;
    }
    auth.current = { status: 'signedOut', error: err instanceof Error ? err.message : String(err) };
  }
}

export async function signIn(handle: string) {
  if (!client) throw new Error('Auth is not ready yet');
  const id = handle.trim().replace(/^@/, '');
  // Refused before the redirect (at the pushed authorization request): retry without Skyreader, then without spaces.
  for (;;) {
    try {
      return await client.signIn(id, { scope: scopeString(baseScopes()) });
    } catch (err) {
      if (!isScopeRefusal(err) || spacesRefused()) throw err;
      sessionStorage.setItem(skyreaderRefused() ? NO_SPACES_KEY : NO_SKYREADER_KEY, '1');
    }
  }
}

/**
 * Make an account with a provider: OAuth against its PDS or entryway, with no
 * account yet. The provider offers to create one, then sends you back signed in.
 */
export const signUp = (provider: string) => signIn(provider);

type Extra = 'skyreader' | 'semble' | 'sharing';

/** Ask again, adding `extra` to the grants this session already holds. */
async function connect(extra: Extra) {
  const state = auth.current;
  if (!client || state.status !== 'signedIn') return;
  const want = (k: Extra) => k === extra || state[k];
  sessionStorage.setItem(ASKING_KEY, extra);
  await client.signIn(state.did, {
    // Only what this session holds and what it's asking for: an older session without Skyreader isn't asked for it here.
    scope: scopeString([
      ...canvasScopes(),
      ...(want('skyreader') ? SKYREADER_SCOPES : []),
      ...(want('semble') ? SEMBLE_SCOPES : []),
      ...(want('sharing') ? SHARED_SCOPES : []),
    ]),
    state: extra,
  });
}

/** Ask again, adding Skyreader's Spaces to what this session already holds. */
export const connectSkyreader = () => connect('skyreader');

/** Ask again, adding writing Semble connections to what this session already holds. */
export const connectSemble = () => connect('semble');

/** Ask again, adding shared canvases to what this session already holds. */
export const connectSharing = () => connect('sharing');

export async function signOut() {
  const state = auth.current;
  if (state.status === 'signedIn') {
    await state.session.signOut().catch((err) => console.warn('sign-out failed', err));
  }
  auth.current = { status: 'signedOut' };
}

export function requireSession() {
  const state = auth.current;
  if (state.status !== 'signedIn') throw new Error('Not signed in');
  return state;
}
