import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../src/index';
import { GRANULAR_SCOPES } from '../src/config/scopes';

// How a device learns a save was deleted elsewhere: the list's `rkeysDigest`
// stops matching what it holds, and GET /api/saved/rkeys says which are left.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const DID = 'did:plc:savedrkeys';
const OTHER = 'did:plc:savedrkeysother';
const SESSION = 'sess-saved-rkeys';

const digest = (...rkeys: string[]) => createHash('sha256').update(rkeys.join(',')).digest('hex');

async function call(method: string, path: string, cookie = `session_id=${SESSION}`) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new IncomingRequest(`http://localhost${path}`, {
      method,
      headers: { Cookie: cookie, Origin: env.FRONTEND_URL },
    }),
    env,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return { status: res.status, body: (await res.json()) as any };
}

function addSave(did: string, rkey: string, savedAt: number) {
  return env.DB.prepare(
    `INSERT INTO saved_articles (user_did, rkey, record_uri, url, title, saved_at, created_at)
     VALUES (?, ?, ?, ?, 'T', ?, ?)`
  )
    .bind(did, rkey, `at://${did}/x/${rkey}`, `https://example.com/${rkey}`, savedAt, savedAt)
    .run();
}

describe('finding saves deleted elsewhere', () => {
  beforeEach(async () => {
    for (const did of [DID, OTHER]) {
      await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ?').bind(did).run();
      await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(did).run();
      await env.DB.prepare('DELETE FROM user_settings WHERE user_did = ?').bind(did).run();
      await env.DB.prepare('DELETE FROM users WHERE did = ?').bind(did).run();
      await env.DB.prepare(
        `INSERT INTO users (did, handle, pds_url, tier, created_at)
         VALUES (?, ?, 'https://pds.test', 'free', unixepoch())`
      )
        .bind(did, `${did.slice(8)}.test`)
        .run();
    }
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
       VALUES (?, ?, 'sr.test', 'https://pds.test', 'tok', 'rtok', ?, ?, ?)`
    )
      .bind(SESSION, DID, JSON.stringify({ kty: 'EC' }), Date.now() + 3_600_000, GRANULAR_SCOPES)
      .run();
    await addSave(DID, 'aaaaaaaaaaaaa', 1000);
    await addSave(DID, 'bbbbbbbbbbbbb', 2000);
    await addSave(OTHER, 'ccccccccccccc', 3000);
  });

  it('covers only the reader’s own saves, and follows a delete', async () => {
    expect((await call('GET', '/api/saved')).body.rkeysDigest).toBe(
      digest('aaaaaaaaaaaaa', 'bbbbbbbbbbbbb')
    );
    expect((await call('DELETE', '/api/saved/aaaaaaaaaaaaa')).status).toBe(200);
    expect((await call('GET', '/api/saved')).body.rkeysDigest).toBe(digest('bbbbbbbbbbbbb'));
    expect((await call('GET', '/api/saved/rkeys')).body).toEqual({ rkeys: ['bbbbbbbbbbbbb'] });
  });

  it('covers the whole list on the first page, and not on later ones', async () => {
    const first = (await call('GET', '/api/saved?limit=1')).body;
    expect(first.rkeysDigest).toBe(digest('aaaaaaaaaaaaa', 'bbbbbbbbbbbbb'));
    const next = (await call('GET', `/api/saved?limit=1&cursor=${first.cursor}`)).body;
    expect(next.articles).toHaveLength(1);
    expect(next.rkeysDigest).toBeUndefined();
  });

  it('sends no digest for a backed list', async () => {
    await env.DB.prepare(`INSERT INTO user_settings (user_did, backing) VALUES (?, ?)`)
      .bind(DID, 'semble:at://did:plc:savedrkeys/network.cosmik.collection/abc')
      .run();
    expect((await call('GET', '/api/saved')).body.rkeysDigest).toBeUndefined();
  });

  it('needs a session', async () => {
    expect((await call('GET', '/api/saved/rkeys', '')).status).toBe(401);
  });
});
