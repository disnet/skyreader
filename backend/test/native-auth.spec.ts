import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../src/index';
import { cleanupNativeSignIns } from '../src/routes/native-auth';
import { storeOAuthState } from '../src/services/oauth';
import { SAVED_SPACE_REQUEST_SCOPE } from '../src/config/scopes';

// Sign-in for the phone apps (routes/native-auth.ts).

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const TEST_DID = 'did:plc:nativereader';
const TEST_HANDLE = 'native.bsky.social';
const STATE = 'native-state-token-12345678';
const VERIFIER = 'a-secret-that-never-leaves-the-phone';
// base64url(SHA-256(VERIFIER)), written out so a change to either side's encoding shows.
const CHALLENGE = 'KBLrMXjtgEQMxGBl5iPQEIei1X-RjkecLmrQbrtSM94';

const ok = (body: unknown) => ({
  ok: true,
  status: 200,
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
});

async function call(url: string, init?: RequestInit, e: Env = env) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new IncomingRequest(`https://api-staging.skyreader.app${url}`, init),
    e,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return response;
}

const exchange = (body: unknown) =>
  call('/api/auth/native/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

const callback = (query = 'code=c&iss=https%3A%2F%2Fbsky.social', e?: Env) =>
  call(`/api/auth/callback?state=${STATE}&${query}`, undefined, e);

const appUrl = (response: Response) => new URL(response.headers.get('Location') ?? '');

async function sessionId(): Promise<string | undefined> {
  const row = await env.DB.prepare('SELECT session_id FROM sessions WHERE did = ?')
    .bind(TEST_DID)
    .first<{ session_id: string }>();
  return row?.session_id;
}

const originalFetch = globalThis.fetch;
let tokenAnswer: () => unknown;

beforeEach(async () => {
  for (const table of ['native_sign_in', 'oauth_state', 'sessions', 'users']) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  tokenAnswer = () =>
    ok({
      access_token: 'a',
      refresh_token: 'r',
      expires_in: 3600,
      sub: TEST_DID,
      scope: 'atproto',
    });
  globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
    const u = url.toString();
    if (u.includes('com.atproto.identity.resolveHandle')) return ok({ did: TEST_DID });
    if (u.includes('.well-known/oauth-protected-resource')) {
      return ok({ authorization_servers: ['https://bsky.social'] });
    }
    if (u.includes('.well-known/oauth-authorization-server')) {
      return ok({
        issuer: 'https://bsky.social',
        authorization_endpoint: 'https://bsky.social/oauth/authorize',
        token_endpoint: 'https://bsky.social/oauth/token',
        pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
      });
    }
    if (u.includes('/oauth/par')) return ok({ request_uri: 'urn:test' });
    if (u.includes('/oauth/token')) return tokenAnswer();
    if (u.includes('app.bsky.actor.getProfile')) return ok({ handle: TEST_HANDLE });
    if (u.includes('listRecords') || u.includes('putRecord') || u.includes('createRecord')) {
      return ok({ records: [] });
    }
    if (u.includes('did:plc:')) {
      return ok({
        id: TEST_DID,
        service: [
          {
            id: '#atproto_pds',
            type: 'AtprotoPersonalDataServer',
            serviceEndpoint: 'https://pds.example.com',
          },
        ],
      });
    }
    throw new Error(`Unexpected fetch: ${u}`);
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('starting a sign-in from an app', () => {
  const login = (challenge: string) =>
    call(`/api/auth/login?handle=${TEST_HANDLE}&native_challenge=${challenge}`);

  it('remembers the challenge with the OAuth state', async () => {
    const response = await login(CHALLENGE);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { authUrl: string }).authUrl).toContain('bsky.social');
    const row = await env.DB.prepare('SELECT native_challenge FROM oauth_state').first();
    expect(row).toEqual({ native_challenge: CHALLENGE });
  });

  it('refuses one that is no SHA-256', async () => {
    for (const challenge of ['', 'not-a-digest', `${CHALLENGE}=`]) {
      expect((await login(challenge)).status).toBe(400);
    }
  });
});

describe('the callback of a sign-in from an app', () => {
  const start = (scope?: string) =>
    storeOAuthState(env, STATE, {
      codeVerifier: 'test-code-verifier-value',
      did: TEST_DID,
      handle: TEST_HANDLE,
      pdsUrl: 'https://pds.example.com',
      authServer: 'https://bsky.social',
      returnUrl: '/',
      frontendUrl: env.FRONTEND_URL,
      nativeChallenge: CHALLENGE,
      scope,
    });
  beforeEach(() => start());

  it('returns to the app with a code that is traded once for the session', async () => {
    const response = await callback();
    expect(response.status).toBe(302);
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(response.headers.get('Location')).toMatch(/^skyreader:\/\/auth\/callback\?code=/);
    const session = await sessionId();
    expect(session).toBeTruthy();
    expect(response.headers.get('Location')).not.toContain(session);

    const code = appUrl(response).searchParams.get('code');
    const traded = await exchange({ code, verifier: VERIFIER });
    expect(traded.status).toBe(200);
    expect(await traded.json()).toEqual({ sessionId: session });
    expect((await exchange({ code, verifier: VERIFIER })).status).toBe(400);

    const me = await call('/api/auth/me', { headers: { Authorization: `Bearer ${session}` } });
    expect(me.status).toBe(200);
  });

  it('gives an app that only saw the code nothing, and leaves it to the one that asked', async () => {
    const code = appUrl(await callback()).searchParams.get('code');
    const thief = await exchange({ code, verifier: 'a-guess' });
    expect(thief.status).toBe(400);
    expect(await thief.json()).toEqual({ error: 'invalid_grant' });
    expect((await exchange({ code, verifier: VERIFIER })).status).toBe(200);
  });

  it('refuses a code after its two minutes, and clears it and its session away', async () => {
    const code = appUrl(await callback()).searchParams.get('code');
    await env.DB.prepare('UPDATE native_sign_in SET expires_at = ?')
      .bind(Date.now() - 1)
      .run();
    expect((await exchange({ code, verifier: VERIFIER })).status).toBe(400);

    await cleanupNativeSignIns(env, Date.now());
    expect(await sessionId()).toBeUndefined();
    expect(await env.DB.prepare('SELECT 1 FROM native_sign_in').first()).toBeNull();
  });

  it('keeps the session of a code that was traded', async () => {
    const code = appUrl(await callback()).searchParams.get('code');
    await exchange({ code, verifier: VERIFIER });
    await cleanupNativeSignIns(env, Date.now() + 60 * 60 * 1000);
    expect(await sessionId()).toBeTruthy();
  });

  it.each([
    ['error=access_denied&error_description=User+declined', 'access_denied'],
    ['error=server_error&error_description=Try+later', 'Try later'],
  ])('tells the app when the auth server says no (%s)', async (query, reason) => {
    const response = await callback(query);
    expect(response.headers.get('Location')).toMatch(/^skyreader:\/\/auth\/callback\?error=/);
    expect(appUrl(response).searchParams.get('error')).toBe(reason);
  });

  it('tells the app when a later step fails', async () => {
    tokenAnswer = () => ({ ...ok({}), ok: false, status: 400 });
    expect((await callback()).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=Token%20exchange%20failed'
    );

    await start();
    tokenAnswer = () => {
      throw new Error('Network lost');
    };
    expect((await callback()).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=callback_failed'
    );
    expect(await sessionId()).toBeUndefined();
  });

  it('returns to the app when starting again fails', async () => {
    await env.DB.prepare('DELETE FROM oauth_state').run();
    await start(`atproto ${SAVED_SPACE_REQUEST_SCOPE}`);
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('Network lost'));
    expect((await callback('error=invalid_scope')).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=invalid_scope'
    );
  });

  it('returns to the app when it took too long, or came back without a code', async () => {
    expect((await callback('')).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=callback_failed'
    );
    await env.DB.prepare('UPDATE oauth_state SET expires_at = ?')
      .bind(Date.now() - 1)
      .run();
    expect((await callback()).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=expired'
    );
    expect((await callback('error=access_denied')).headers.get('Location')).toBe(
      'skyreader://auth/callback?error=access_denied'
    );
  });

  it('is still the app’s when it starts again without the private space', async () => {
    await env.DB.prepare('DELETE FROM oauth_state').run();
    await start(`atproto ${SAVED_SPACE_REQUEST_SCOPE}`);
    const response = await callback('error=invalid_scope');
    expect(response.headers.get('Location')).toContain('https://bsky.social/oauth/authorize');
    const row = await env.DB.prepare('SELECT native_challenge FROM oauth_state').first();
    expect(row).toEqual({ native_challenge: CHALLENGE });
  });
});

describe('POST /api/auth/native/exchange', () => {
  it('refuses anything but a code and a verifier', async () => {
    for (const body of [null, {}, { code: 'x' }, { code: 1, verifier: VERIFIER }]) {
      expect((await exchange(body)).status).toBe(400);
    }
    expect((await call('/api/auth/native/exchange')).status).toBe(405);
  });
});
