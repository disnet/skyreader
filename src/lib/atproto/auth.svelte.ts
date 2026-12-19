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
  grantsPrivateCanvases,
  grantsSemble,
  grantsSkyreader,
  REPO_SCOPES,
  scopeString,
  SEMBLE_SCOPES,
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
      /** False when the PDS refused the private-canvas space scope: canvases are public only. */
      privateCanvases: boolean;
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

async function adopt(session: OAuthSession) {
  let handle: string = session.did;
  let avatar: string | undefined;
  try {
    const res = await fetch(
      `${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(session.did)}`,
    );
    if (res.ok) {
      const p = (await res.json()) as { handle: string; avatar?: string };
      handle = p.handle;
      avatar = p.avatar || undefined;
    }
  } catch {
    // The handle and avatar are cosmetic; the DID is enough to work with.
  }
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
  };
}

/**
 * Set once an auth server has refused the space scope (a PDS without Spaces,
 * or one that can't resolve epsilon's space declaration). Sign-in then asks for
 * the repo scopes only, and every canvas is public.
 */
const NO_SPACES_KEY = 'epsilon:noSpaces';
const spacesRefused = () => localStorage.getItem(NO_SPACES_KEY) === '1';
const isScopeRefusal = (err: unknown) => /invalid_scope|space declaration/i.test(String((err as Error)?.message ?? err));

/** The scopes to ask for: private canvases unless they were refused before. */
function baseScopes(): string[] {
  return spacesRefused() ? REPO_SCOPES : BASE_SCOPES;
}

export async function initAuth() {
  try {
    client = makeClient();
    const result = await client.init();
    if (result?.session) await adopt(result.session);
    else auth.current = { status: 'signedOut' };
  } catch (err) {
    console.error(err);
    if (isScopeRefusal(err) && !spacesRefused()) {
      localStorage.setItem(NO_SPACES_KEY, '1');
      auth.current = {
        status: 'signedOut',
        error: 'Your PDS could not grant access to private canvases. Sign in again to use public canvases only.',
      };
      return;
    }
    auth.current = { status: 'signedOut', error: err instanceof Error ? err.message : String(err) };
  }
}

export async function signIn(handle: string) {
  if (!client) throw new Error('Auth is not ready yet');
  const id = handle.trim().replace(/^@/, '');
  try {
    await client.signIn(id, { scope: scopeString(baseScopes()) });
  } catch (err) {
    // Refused before the redirect (at the pushed authorization request): retry without spaces.
    if (!isScopeRefusal(err) || spacesRefused()) throw err;
    localStorage.setItem(NO_SPACES_KEY, '1');
    await client.signIn(id, { scope: scopeString(REPO_SCOPES) });
  }
}

/** Ask again, adding Skyreader's Spaces to what this session already holds. */
export async function connectSkyreader() {
  const state = auth.current;
  if (!client || state.status !== 'signedIn') return;
  await client.signIn(state.did, {
    scope: scopeString([...baseScopes(), ...SKYREADER_SCOPES, ...(state.semble ? SEMBLE_SCOPES : [])]),
    state: 'skyreader',
  });
}

/** Ask again, adding writing Semble connections to what this session already holds. */
export async function connectSemble() {
  const state = auth.current;
  if (!client || state.status !== 'signedIn') return;
  await client.signIn(state.did, {
    scope: scopeString([...baseScopes(), ...(state.skyreader ? SKYREADER_SCOPES : []), ...SEMBLE_SCOPES]),
    state: 'semble',
  });
}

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
