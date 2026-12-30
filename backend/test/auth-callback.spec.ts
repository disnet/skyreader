import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../src/index';
import { storeOAuthState } from '../src/services/oauth';
import { buildRequestedScopes, SAVED_SPACE_SCOPE, SPACE_SCOPES } from '../src/config/scopes';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Mock auth server metadata response
const MOCK_AUTH_META = {
  issuer: 'https://bsky.social',
  authorization_endpoint: 'https://bsky.social/oauth/authorize',
  token_endpoint: 'https://bsky.social/oauth/token',
  pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
  revocation_endpoint: 'https://bsky.social/oauth/revoke',
};

// Mock successful token response
function mockTokenResponse(did: string) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      access_token: 'test-access-token',
      refresh_token: 'test-refresh-token',
      expires_in: 3600,
      sub: did,
      scope: 'atproto',
    }),
    text: async () => '',
  };
}

// Mock invalid_client_metadata error response
function mockClientMetadataError() {
  return {
    ok: false,
    status: 400,
    headers: new Headers(),
    json: async () => ({ error: 'invalid_client_metadata' }),
    text: async () =>
      JSON.stringify({
        error: 'invalid_client_metadata',
        error_description: 'Unable to obtain client metadata',
      }),
  };
}

// Mock profile response
function mockProfileResponse(did: string, handle: string) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      did,
      handle,
      displayName: 'Test User',
    }),
    text: async () => '',
  };
}

// Mock resource server metadata
function mockResourceMeta() {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      authorization_servers: ['https://bsky.social'],
    }),
    text: async () => '',
  };
}

// Mock auth server metadata
function mockAuthServerMeta() {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => MOCK_AUTH_META,
    text: async () => '',
  };
}

const TEST_DID = 'did:plc:testuser123';
const TEST_HANDLE = 'test.bsky.social';
const TEST_STATE = 'test-state-token-12345678';

describe('auth callback token exchange', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    // Clean up tables
    await env.DB.prepare('DELETE FROM oauth_state').run();
    await env.DB.prepare('DELETE FROM users').run();
    await env.DB.prepare('DELETE FROM sessions').run();

    // Store OAuth state for callback
    await storeOAuthState(env, TEST_STATE, {
      codeVerifier: 'test-code-verifier-value',
      did: TEST_DID,
      handle: TEST_HANDLE,
      pdsUrl: 'https://pds.example.com',
      authServer: 'https://bsky.social',
      returnUrl: '/',
      frontendUrl: env.FRONTEND_URL,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('retries token exchange on invalid_client_metadata error', async () => {
    let tokenCallCount = 0;

    globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
      const urlStr = url.toString();

      // Auth server metadata discovery (2 calls: resource + auth server)
      if (urlStr.includes('.well-known/oauth-protected-resource')) {
        return mockResourceMeta();
      }
      if (urlStr.includes('.well-known/oauth-authorization-server')) {
        return mockAuthServerMeta();
      }

      // Token endpoint - fail first, succeed on retry
      if (urlStr.includes('/oauth/token')) {
        tokenCallCount++;
        if (tokenCallCount === 1) {
          return mockClientMetadataError();
        }
        return mockTokenResponse(TEST_DID);
      }

      // Profile fetch
      if (urlStr.includes('app.bsky.actor.getProfile')) {
        return mockProfileResponse(TEST_DID, TEST_HANDLE);
      }

      throw new Error(`Unexpected fetch: ${urlStr}`);
    });

    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?code=test-auth-code&state=${TEST_STATE}&iss=https%3A%2F%2Fbsky.social`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    // Should redirect to success (callback page), not error
    expect(response.status).toBe(302);
    const location = response.headers.get('Location') || '';
    expect(location).toContain('/auth/callback');
    expect(location).not.toContain('error');

    // Token endpoint should have been called twice (initial + retry)
    expect(tokenCallCount).toBe(2);
  });

  it('fails after retry if token exchange still returns invalid_client_metadata', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
      const urlStr = url.toString();

      if (urlStr.includes('.well-known/oauth-protected-resource')) {
        return mockResourceMeta();
      }
      if (urlStr.includes('.well-known/oauth-authorization-server')) {
        return mockAuthServerMeta();
      }

      // Token endpoint - always fail
      if (urlStr.includes('/oauth/token')) {
        return mockClientMetadataError();
      }

      throw new Error(`Unexpected fetch: ${urlStr}`);
    });

    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?code=test-auth-code&state=${TEST_STATE}&iss=https%3A%2F%2Fbsky.social`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    // Should redirect to error page
    expect(response.status).toBe(302);
    const location = response.headers.get('Location') || '';
    expect(location).toContain('error');
  });

  it('does not retry on non-client-metadata errors', async () => {
    let tokenCallCount = 0;

    globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
      const urlStr = url.toString();

      if (urlStr.includes('.well-known/oauth-protected-resource')) {
        return mockResourceMeta();
      }
      if (urlStr.includes('.well-known/oauth-authorization-server')) {
        return mockAuthServerMeta();
      }

      // Token endpoint - fail with a different error
      if (urlStr.includes('/oauth/token')) {
        tokenCallCount++;
        return {
          ok: false,
          status: 400,
          headers: new Headers(),
          json: async () => ({ error: 'invalid_grant' }),
          text: async () => JSON.stringify({ error: 'invalid_grant' }),
        };
      }

      throw new Error(`Unexpected fetch: ${urlStr}`);
    });

    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?code=test-auth-code&state=${TEST_STATE}&iss=https%3A%2F%2Fbsky.social`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    // Should redirect to error
    expect(response.status).toBe(302);
    const location = response.headers.get('Location') || '';
    expect(location).toContain('error');

    // Token endpoint should only be called once (no retry for non-metadata errors)
    expect(tokenCallCount).toBe(1);
  });
});

describe('auth callback after a permission upgrade', () => {
  const originalFetch = globalThis.fetch;
  const OLD_SESSION = 'session-before-upgrade';
  const UPGRADE_STATE = 'upgrade-state-token-1234567';
  const GRANTED =
    'atproto repo?collection=app.skyreader.feed.subscription&collection=app.skyreader.social.follow&collection=app.skyreader.reading.readAlong repo:network.cosmik.card repo:network.cosmik.collection repo:network.cosmik.collectionLink repo:network.cosmik.connection';

  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM oauth_state').run();
    await env.DB.prepare('DELETE FROM sessions').run();
    await env.DB.prepare('DELETE FROM users').run();
    await env.DB.prepare(
      `INSERT INTO users (did, handle, pds_url, created_at, registered_at) VALUES (?, ?, 'https://pds.example.com', unixepoch(), unixepoch())`
    )
      .bind(TEST_DID, TEST_HANDLE)
      .run();
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
       VALUES (?, ?, ?, 'https://pds.example.com', 'tok', 'rtok', ?, ?, 'atproto')`
    )
      .bind(
        OLD_SESSION,
        TEST_DID,
        TEST_HANDLE,
        JSON.stringify({ kty: 'EC' }),
        Date.now() + 3_600_000
      )
      .run();
    await storeOAuthState(env, UPGRADE_STATE, {
      codeVerifier: 'test-code-verifier-value',
      did: TEST_DID,
      handle: TEST_HANDLE,
      pdsUrl: 'https://pds.example.com',
      authServer: 'https://bsky.social',
      returnUrl: '/settings',
      frontendUrl: env.FRONTEND_URL,
      replaceSessionId: OLD_SESSION,
    });

    globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL) => {
      const urlStr = url.toString();
      if (urlStr.includes('.well-known/oauth-protected-resource')) return mockResourceMeta();
      if (urlStr.includes('.well-known/oauth-authorization-server')) return mockAuthServerMeta();
      if (urlStr.includes('/oauth/token')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
            sub: TEST_DID,
            scope: GRANTED,
          }),
          text: async () => '',
        };
      }
      if (urlStr.includes('app.bsky.actor.getProfile')) {
        return mockProfileResponse(TEST_DID, TEST_HANDLE);
      }
      if (urlStr.includes('com.atproto.identity.resolveHandle')) {
        const handle = new URL(urlStr).searchParams.get('handle');
        const did = handle === TEST_HANDLE ? TEST_DID : 'did:plc:someoneelse';
        return { ok: true, status: 200, json: async () => ({ did }) };
      }
      throw new Error(`Unexpected fetch: ${urlStr}`);
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function callbackWith(allowlist: string) {
    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?code=test-auth-code&state=${UPGRADE_STATE}&iss=https%3A%2F%2Fbsky.social`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      request,
      {
        ...env,
        SENTRY_ENVIRONMENT: 'staging',
        SIGNIN_ALLOWLIST: allowlist,
      } as typeof env,
      ctx
    );
    await waitOnExecutionContext(ctx);
    return response;
  }

  it('turns away an account that is not on the sign-in allowlist', async () => {
    const response = await callbackWith('other.bsky.social, did:plc:notthisone');

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      `${env.FRONTEND_URL}/auth/error?error=signin_restricted`
    );
    const sessions = await env.DB.prepare('SELECT session_id FROM sessions WHERE did = ?')
      .bind(TEST_DID)
      .all<{ session_id: string }>();
    expect(sessions.results.map((r) => r.session_id)).toEqual([OLD_SESSION]);
  });

  it('lets in an account listed by handle', async () => {
    const response = await callbackWith(`@${TEST_HANDLE.toUpperCase()}`);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toContain('/auth/callback');
  });

  it('lets in an account listed by DID', async () => {
    const response = await callbackWith(`other.bsky.social ${TEST_DID}`);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toContain('/auth/callback');
  });

  it('retires the old session and remembers the granted features', async () => {
    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?code=test-auth-code&state=${UPGRADE_STATE}&iss=https%3A%2F%2Fbsky.social`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toContain('/auth/callback');

    const sessions = await env.DB.prepare(
      'SELECT session_id, granted_scopes, client_id FROM sessions WHERE did = ?'
    )
      .bind(TEST_DID)
      .all<{ session_id: string; granted_scopes: string; client_id: string | null }>();
    expect(sessions.results).toHaveLength(1);
    expect(sessions.results[0].session_id).not.toBe(OLD_SESSION);
    expect(sessions.results[0].granted_scopes).toBe(GRANTED);
    expect(sessions.results[0].client_id).toBe('http://127.0.0.1/.well-known/client-metadata');

    const user = await env.DB.prepare('SELECT oauth_features FROM users WHERE did = ?')
      .bind(TEST_DID)
      .first<{ oauth_features: string }>();
    expect(user?.oauth_features).toBe('semble');
  });

  describe('without a handle', () => {
    const STATE = 'no-handle-state-token-123';
    let pars: URLSearchParams[] = [];
    let currentAuth = 'https://bsky.social';
    let lookupsFail = false;

    beforeEach(async () => {
      pars = [];
      currentAuth = 'https://bsky.social';
      lookupsFail = false;
      // An address from before the account moved, which must not be believed.
      await env.DB.prepare(
        'INSERT OR REPLACE INTO did_pds_cache (did, pds_url, updated_at) VALUES (?, ?, ?)'
      )
        .bind(TEST_DID, 'https://old.example', Date.now())
        .run();
      await env.DB.prepare('DELETE FROM sessions').run();
      await storeOAuthState(env, STATE, {
        codeVerifier: 'test-code-verifier-value',
        did: '',
        handle: '',
        pdsUrl: 'https://bsky.social',
        authServer: 'https://bsky.social',
        returnUrl: '/shelf',
        frontendUrl: env.FRONTEND_URL,
        scope: buildRequestedScopes(env, []),
      });
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
      const mocked = globalThis.fetch;
      globalThis.fetch = vi
        .fn()
        .mockImplementation(async (url: string | URL, init?: RequestInit) => {
          const urlStr = url.toString();
          if (urlStr.includes('plc.directory')) {
            const service = [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: 'https://pds.example.com',
              },
            ];
            return json({ id: TEST_DID, service });
          }
          if (urlStr === 'https://pds.example.com/.well-known/oauth-protected-resource') {
            return json({ authorization_servers: [currentAuth] });
          }
          if (urlStr === 'https://eurosky.social/.well-known/oauth-authorization-server') {
            return json({
              issuer: 'https://eurosky.social',
              authorization_endpoint: 'https://eurosky.social/oauth/authorize',
              token_endpoint: 'https://eurosky.social/oauth/token',
              pushed_authorization_request_endpoint: 'https://eurosky.social/oauth/par',
            });
          }
          if (urlStr.includes('/oauth/par')) {
            pars.push(new URLSearchParams(String(init?.body)));
            return json({ request_uri: 'urn:test' });
          }
          if (urlStr.includes('describeRepo') || urlStr.includes('getProfile')) {
            return lookupsFail
              ? new Response('', { status: 503 })
              : json({ handle: 'new.example' });
          }
          return mocked(url, init);
        });
    });

    async function finish() {
      const ctx = createExecutionContext();
      const response = await worker.fetch(
        new IncomingRequest(
          `http://localhost/api/auth/callback?code=test-auth-code&state=${STATE}&iss=https%3A%2F%2Fbsky.social`
        ),
        env,
        ctx
      );
      await waitOnExecutionContext(ctx);
      return response;
    }
    const sessions = async () =>
      (
        await env.DB.prepare('SELECT handle, pds_url FROM sessions').all<{
          handle: string;
          pds_url: string;
        }>()
      ).results;

    it('signs in to the account the provider names, where it lives now', async () => {
      const response = await finish();
      expect(response.headers.get('Location')).toContain('/auth/callback?returnUrl=%2Fshelf');
      expect(pars).toHaveLength(0);
      expect(await sessions()).toEqual([
        { handle: 'new.example', pds_url: 'https://pds.example.com' },
      ]);
    });

    it('asks once more for features the account granted before', async () => {
      await env.DB.prepare("UPDATE users SET oauth_features = 'semble' WHERE did = ?")
        .bind(TEST_DID)
        .run();
      const response = await finish();
      expect(response.headers.get('Location')).toContain('https://bsky.social/oauth/authorize');
      expect(response.headers.has('Set-Cookie')).toBe(false);
      expect(pars).toHaveLength(1);
      expect(pars[0].get('login_hint')).toBe(TEST_DID);
      expect(pars[0].get('scope')?.split(' ')).toContain('repo:network.cosmik.card');
      expect(await sessions()).toEqual([]);
      // Known this time, so it can't go round again.
      const state = await env.DB.prepare('SELECT did, return_url FROM oauth_state WHERE state = ?')
        .bind(pars[0].get('state'))
        .first();
      expect(state).toEqual({ did: TEST_DID, return_url: '/shelf' });
    });

    it('sends an account that has moved to the provider it lives with now', async () => {
      currentAuth = 'https://eurosky.social';
      const response = await finish();
      expect(response.headers.get('Location')).toContain('https://eurosky.social/oauth/authorize');
      expect(pars[0].get('login_hint')).toBe(TEST_DID);
      expect(await sessions()).toEqual([]);
    });

    it('keeps the handle it knew when nothing answers with one', async () => {
      lookupsFail = true;
      await finish();
      expect((await sessions())[0].handle).toBe(TEST_HANDLE);
    });
  });

  it('counts a sign-in without a space, or a new account, as the private-backups dialog answered', async () => {
    const answered = async (
      scope: string,
      { newAccount = false, granted }: { newAccount?: boolean; granted?: string } = {}
    ) => {
      const mocked = globalThis.fetch;
      if (granted !== undefined) {
        // The token response carries what consent actually granted.
        globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
          const res = await (mocked as typeof fetch)(url, init);
          if (!url.toString().includes('/oauth/token')) return res;
          const body = await res.json();
          return { ...res, json: async () => ({ ...body, scope: granted }) } as Response;
        }) as typeof fetch;
      }
      await env.DB.prepare(
        `UPDATE users SET spaces_intro_dismissed = NULL,
           registered_at = CASE WHEN ? THEN NULL ELSE unixepoch() END WHERE did = ?`
      )
        .bind(newAccount ? 1 : 0, TEST_DID)
        .run();
      const state = `intro-state-${scope.length}-${newAccount}-${granted?.length ?? 0}`;
      await storeOAuthState(env, state, {
        codeVerifier: 'test-code-verifier-value',
        did: TEST_DID,
        handle: TEST_HANDLE,
        pdsUrl: 'https://pds.example.com',
        authServer: 'https://bsky.social',
        returnUrl: '/',
        frontendUrl: env.FRONTEND_URL,
        scope,
      });
      const ctx = createExecutionContext();
      await worker.fetch(
        new IncomingRequest(
          `http://localhost/api/auth/callback?code=test-auth-code&state=${state}&iss=https%3A%2F%2Fbsky.social`
        ),
        env,
        ctx
      );
      await waitOnExecutionContext(ctx);
      globalThis.fetch = mocked;
      const row = await env.DB.prepare('SELECT spaces_intro_dismissed FROM users WHERE did = ?')
        .bind(TEST_DID)
        .first<{ spaces_intro_dismissed: number | null }>();
      return row?.spaces_intro_dismissed;
    };
    expect(await answered(['atproto', ...SPACE_SCOPES].join(' '))).toBeNull();
    expect(await answered(['atproto', ...SPACE_SCOPES.slice(1)].join(' '))).toBe(1);
    // A brand-new account that granted the spaces isn't asked either; one that
    // unticked them at consent still is.
    const all = ['atproto', ...SPACE_SCOPES].join(' ');
    expect(await answered(all, { newAccount: true, granted: all })).toBe(1);
    expect(await answered(all, { newAccount: true, granted: 'atproto' })).toBeNull();
  });

  it('starts the upgrade again without the saved-space when consent refuses it', async () => {
    const SPACE_STATE = 'space-upgrade-state-12345678';
    await storeOAuthState(env, SPACE_STATE, {
      codeVerifier: 'test-code-verifier-value',
      did: TEST_DID,
      handle: TEST_HANDLE,
      pdsUrl: 'https://pds.example.com',
      authServer: 'https://bsky.social',
      returnUrl: '/settings',
      frontendUrl: env.FRONTEND_URL,
      replaceSessionId: OLD_SESSION,
      scope: `atproto repo:app.skyreader.feed.subscription ${SAVED_SPACE_SCOPE}`,
    });
    const parScopes: string[] = [];
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async (url: string | URL, init?: RequestInit) => {
      if (url.toString().includes('/oauth/par')) {
        parScopes.push(new URLSearchParams(init?.body as string).get('scope') ?? '');
        return {
          ok: true,
          status: 201,
          headers: new Headers(),
          json: async () => ({ request_uri: 'urn:ietf:params:oauth:request_uri:retry' }),
          text: async () => '',
        };
      }
      return (fetchBefore as typeof fetch)(url, init);
    });

    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?error=invalid_scope&state=${SPACE_STATE}`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toContain('request_uri=');
    expect(parScopes).toHaveLength(1);
    expect(parScopes[0].split(' ')).not.toContain(SAVED_SPACE_SCOPE);
    expect(parScopes[0].split(' ')).toContain('atproto');

    const states = await env.DB.prepare(
      'SELECT state, return_url, replace_session_id FROM oauth_state'
    ).all<{ state: string; return_url: string; replace_session_id: string }>();
    expect(states.results.map((r) => r.state)).not.toContain(SPACE_STATE);
    const retry = states.results.find((r) => r.state !== UPGRADE_STATE);
    expect(retry?.return_url).toBe('/settings?spaces=unavailable');
    expect(retry?.replace_session_id).toBe(OLD_SESSION);
  });

  it('sends a reader who declines back to where they asked from, still signed in', async () => {
    const request = new IncomingRequest(
      `http://localhost/api/auth/callback?error=access_denied&state=${UPGRADE_STATE}`
    );
    const ctx = createExecutionContext();
    const response = await worker.fetch(request, env, ctx);
    await waitOnExecutionContext(ctx);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`${env.FRONTEND_URL}/settings`);

    const session = await env.DB.prepare('SELECT session_id FROM sessions WHERE session_id = ?')
      .bind(OLD_SESSION)
      .first();
    expect(session).not.toBeNull();
  });
});
