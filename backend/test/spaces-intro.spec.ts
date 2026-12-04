import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleSpacesIntro, handleSpacesStart, missingSpaces } from '../src/routes/spaces-intro';
import * as subscriptionSpaceSync from '../src/services/spaces/subscription-space-sync';
import {
  GRANULAR_SCOPES,
  HIGHLIGHTS_SPACE_SCOPE,
  SAVED_SPACE_SCOPE,
  SUBSCRIPTIONS_SPACE_SCOPE,
} from '../src/config/scopes';
import type { Session } from '../src/types';

// The one-time "private backups" dialog: which spaces a session lacks, the
// cross-device answer, and the start-everything call it makes after a grant.

const DID = 'did:plc:spacesintro';
const ALL = `${GRANULAR_SCOPES} ${SAVED_SPACE_SCOPE} ${SUBSCRIPTIONS_SPACE_SCOPE} ${HIGHLIGHTS_SPACE_SCOPE}`;

function sessionWith(grantedScopes: string): Session {
  return {
    did: DID,
    handle: 'intro.bsky.social',
    pdsUrl: 'https://pds.test',
    accessToken: 'tok',
    refreshToken: 'rtok',
    dpopPrivateKey: '{}',
    expiresAt: Date.now() + 3_600_000,
    grantedScopes,
  };
}

function req(method: 'GET' | 'POST', path: string, body?: unknown): Request {
  return new Request(`https://api.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const waited: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => void waited.push(p),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

let sent: Array<{ type: string }>;
let backgroundSync: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  for (const table of [
    'spaces_backfill_runs',
    'spaces_highlight_runs',
    'spaces_subscription_runs',
    'user_settings',
  ]) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  await env.DB.prepare('DELETE FROM users WHERE did = ?').bind(DID).run();
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'intro.bsky.social', 'https://pds.test', 'free', unixepoch())`
  )
    .bind(DID)
    .run();
  sent = [];
  vi.spyOn(env.JOBS, 'sendBatch').mockImplementation(async (messages) => {
    for (const m of messages) sent.push(m.body as { type: string });
  });
  backgroundSync = vi
    .spyOn(subscriptionSpaceSync, 'maybeSyncSubscriptionsSpace')
    .mockResolvedValue();
  waited.length = 0;
});

afterEach(() => vi.restoreAllMocks());

describe('missingSpaces', () => {
  it('names each space the session was not granted', () => {
    expect(missingSpaces(sessionWith(GRANULAR_SCOPES))).toEqual([
      'saves',
      'subscriptions',
      'highlights',
    ]);
    expect(missingSpaces(sessionWith(`${GRANULAR_SCOPES} ${SAVED_SPACE_SCOPE}`))).toEqual([
      'subscriptions',
      'highlights',
    ]);
    expect(missingSpaces(sessionWith(ALL))).toEqual([]);
  });
});

describe('GET/POST /api/spaces/intro', () => {
  it('reports what is missing and an unanswered dialog', async () => {
    const res = await handleSpacesIntro(
      req('GET', '/api/spaces/intro'),
      env,
      sessionWith(GRANULAR_SCOPES)
    );
    expect(await res.json()).toEqual({
      missing: ['saves', 'subscriptions', 'highlights'],
      dismissed: false,
      atmosphericSync: false,
    });
  });

  it('keeps the answer for the account, so every device sees it', async () => {
    const session = sessionWith(GRANULAR_SCOPES);
    await handleSpacesIntro(req('POST', '/api/spaces/intro', { dismissed: true }), env, session);
    const res = await handleSpacesIntro(req('GET', '/api/spaces/intro'), env, session);
    expect(((await res.json()) as { dismissed: boolean }).dismissed).toBe(true);
  });

  it('refuses an answer that is not a boolean', async () => {
    const res = await handleSpacesIntro(
      req('POST', '/api/spaces/intro', { dismissed: 'yes' }),
      env,
      sessionWith(GRANULAR_SCOPES)
    );
    expect(res.status).toBe(400);
  });
});

describe('POST /api/spaces/start', () => {
  it('starts all three moves once every space is granted', async () => {
    const res = await handleSpacesStart(
      req('POST', '/api/spaces/start'),
      env,
      sessionWith(ALL),
      ctx
    );
    const body = (await res.json()) as { started: Record<string, boolean>; missing: string[] };
    expect(body).toEqual({
      started: { saves: true, subscriptions: true, highlights: true },
      missing: [],
    });
    expect(sent.map((m) => m.type).sort()).toEqual(['spaces.backfill', 'spaces.highlights']);
    expect(backgroundSync).toHaveBeenCalledTimes(1);
    expect(waited).toHaveLength(1);
  });

  it('starts nothing twice: a second call leaves the running passes alone', async () => {
    const session = sessionWith(ALL);
    await handleSpacesStart(req('POST', '/api/spaces/start'), env, session, ctx);
    sent = [];
    await handleSpacesStart(req('POST', '/api/spaces/start'), env, session, ctx);
    expect(sent).toEqual([]);
  });

  it('makes the feed list due now rather than at the next turn', async () => {
    await env.DB.prepare(
      `INSERT INTO spaces_subscription_runs (user_did, last_run_at, status) VALUES (?, ?, 'ok')`
    )
      .bind(DID, Date.now())
      .run();
    await handleSpacesStart(req('POST', '/api/spaces/start'), env, sessionWith(ALL), ctx);
    const row = await env.DB.prepare(
      'SELECT last_run_at FROM spaces_subscription_runs WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ last_run_at: number }>();
    expect(row?.last_run_at).toBe(0);
  });

  it('leaves the feed list in the public repo while Atmospheric sync is on', async () => {
    await env.DB.prepare(
      'INSERT INTO user_settings (user_did, pds_sync_enabled) VALUES (?, 1)'
    )
      .bind(DID)
      .run();
    const res = await handleSpacesStart(
      req('POST', '/api/spaces/start'),
      env,
      sessionWith(ALL),
      ctx
    );
    const body = (await res.json()) as { started: Record<string, boolean> };
    expect(body.started.subscriptions).toBe(false);
    expect(backgroundSync).not.toHaveBeenCalled();
  });

  it('starts nothing the session was not granted', async () => {
    const res = await handleSpacesStart(
      req('POST', '/api/spaces/start'),
      env,
      sessionWith(GRANULAR_SCOPES),
      ctx
    );
    const body = (await res.json()) as { started: Record<string, boolean>; missing: string[] };
    expect(body.started).toEqual({ saves: false, subscriptions: false, highlights: false });
    expect(body.missing).toHaveLength(3);
    expect(sent).toEqual([]);
  });
});
