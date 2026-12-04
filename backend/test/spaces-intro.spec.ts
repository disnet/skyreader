import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  handleSpacesIntro,
  handleSpacesStart,
  missingSpaces,
  markSpacesIntroAnswered,
  offerableSpaces,
} from '../src/routes/spaces-intro';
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
      lacking: ['saves', 'subscriptions', 'highlights'],
      dismissed: false,
      atmosphericSync: false,
      backingProvider: 'skyreader',
    });
  });

  it('reports the public choices the dialog offers to switch', async () => {
    await env.DB.prepare(
      "INSERT INTO user_settings (user_did, pds_sync_enabled, backing) VALUES (?, 1, 'margin:at://did:plc:x/at.margin.collection/1')"
    )
      .bind(DID)
      .run();
    const res = await handleSpacesIntro(req('GET', '/api/spaces/intro'), env, sessionWith(ALL));
    expect(await res.json()).toMatchObject({
      missing: [],
      lacking: [],
      atmosphericSync: true,
      backingProvider: 'margin',
    });
  });

  it('offers only what a grant would move', () => {
    const session = sessionWith(GRANULAR_SCOPES);
    const native = { provider: 'skyreader' };
    expect(offerableSpaces(session, { pdsSyncEnabled: true, backing: native })).toEqual([
      'saves',
      'highlights',
    ]);
    expect(
      offerableSpaces(session, { pdsSyncEnabled: false, backing: { provider: 'semble' } })
    ).toEqual(['subscriptions', 'highlights']);
    // Sync on, the saved and highlights spaces granted: nothing left to ask for.
    expect(
      offerableSpaces(
        sessionWith(`${GRANULAR_SCOPES} ${SAVED_SPACE_SCOPE} ${HIGHLIGHTS_SPACE_SCOPE}`),
        { pdsSyncEnabled: true, backing: native }
      )
    ).toEqual([]);
  });

  it('counts a sign-in that had to leave the spaces out as answered, once', async () => {
    await markSpacesIntroAnswered(env, DID);
    const session = sessionWith(GRANULAR_SCOPES);
    let res = await handleSpacesIntro(req('GET', '/api/spaces/intro'), env, session);
    expect(((await res.json()) as { dismissed: boolean }).dismissed).toBe(true);
    // A reader's own answer isn't overwritten by a later refusal.
    await handleSpacesIntro(req('POST', '/api/spaces/intro', { dismissed: false }), env, session);
    await markSpacesIntroAnswered(env, DID);
    res = await handleSpacesIntro(req('GET', '/api/spaces/intro'), env, session);
    expect(((await res.json()) as { dismissed: boolean }).dismissed).toBe(false);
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
    const res = await handleSpacesStart(req('POST', '/api/spaces/start'), env, session, ctx);
    expect(sent).toEqual([]);
    // Still under way, so still reported.
    const body = (await res.json()) as { started: Record<string, boolean> };
    expect(body.started.saves).toBe(true);
    expect(body.started.highlights).toBe(true);
  });

  it('starts a stalled pass over, and reports a finished one as not moving', async () => {
    await env.DB.prepare(
      `INSERT INTO spaces_backfill_runs (user_did, token, next_run_at, started_at, stalled)
       VALUES (?, 'old', 0, 0, 1)`
    )
      .bind(DID)
      .run();
    await env.DB.prepare(
      `INSERT INTO spaces_highlight_runs (user_did, token, next_run_at, started_at, finished_at)
       VALUES (?, 'old', 0, 0, 1)`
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
    expect(body.started.saves).toBe(true);
    expect(body.started.highlights).toBe(false);
    expect(sent.map((m) => m.type)).toEqual(['spaces.backfill']);
  });

  it('runs a finished pass again when it left saves out', async () => {
    await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ?').bind(DID).run();
    await env.DB.prepare(
      `INSERT INTO spaces_backfill_runs (user_did, token, next_run_at, started_at, finished_at)
       VALUES (?, 'old', 0, 0, 1)`
    )
      .bind(DID)
      .run();
    // A save that was in a Semble collection when the pass ran, native since.
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at, record_uri)
       VALUES (?, 'rkshort', 'https://a.test/short', 'url', 1, 1, ?)`
    )
      .bind(DID, `at://${DID}/app.skyreader.feed.saved/rkshort`)
      .run();
    const res = await handleSpacesStart(
      req('POST', '/api/spaces/start'),
      env,
      sessionWith(ALL),
      ctx
    );
    await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ?').bind(DID).run();
    const body = (await res.json()) as { started: Record<string, boolean> };
    expect(body.started.saves).toBe(true);
    expect(sent.map((m) => m.type)).toContain('spaces.backfill');
  });

  it('makes a feed list that never went through due now, and only that', async () => {
    await env.DB.prepare(
      `INSERT INTO spaces_subscription_runs (user_did, last_run_at, status) VALUES (?, ?, 'failed')`
    )
      .bind(DID, Date.now())
      .run();
    await handleSpacesStart(req('POST', '/api/spaces/start'), env, sessionWith(ALL), ctx);
    const lastRun = async () =>
      (
        await env.DB.prepare('SELECT last_run_at FROM spaces_subscription_runs WHERE user_did = ?')
          .bind(DID)
          .first<{ last_run_at: number }>()
      )?.last_run_at;
    expect(await lastRun()).toBe(0);

    // Once it has gone through, a repeated call keeps the five-minute pacing.
    const at = Date.now();
    await env.DB.prepare(
      'UPDATE spaces_subscription_runs SET last_run_at = ?, last_success_at = ? WHERE user_did = ?'
    )
      .bind(at, at, DID)
      .run();
    const res = await handleSpacesStart(
      req('POST', '/api/spaces/start'),
      env,
      sessionWith(ALL),
      ctx
    );
    expect(await lastRun()).toBe(at);
    expect(((await res.json()) as { started: Record<string, boolean> }).started.subscriptions).toBe(
      false
    );
  });

  it('moves no saves kept in Semble or Margin', async () => {
    await env.DB.prepare(
      "INSERT INTO user_settings (user_did, backing) VALUES (?, 'semble:at://did:plc:x/network.cosmik.collection/1')"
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
    expect(body.started.saves).toBe(false);
    expect(sent.map((m) => m.type)).toEqual(['spaces.highlights']);
  });

  it('leaves the feed list in the public repo while Atmospheric sync is on', async () => {
    await env.DB.prepare('INSERT INTO user_settings (user_did, pds_sync_enabled) VALUES (?, 1)')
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
