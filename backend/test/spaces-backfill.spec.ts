import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BACKFILL_POINTS_PER_HOUR,
  budgetPauseSeconds,
  restartStaleSpacesBackfills,
  runSpacesBackfill,
  spacesBackfillStatus,
  spacesBackupCounts,
  startSpacesBackfill,
  type BackfillDeps,
} from '../src/services/spaces/backfill';
import * as mirror from '../src/services/spaces/mirror';
import { SpacesClient, type XrpcCall } from '../src/services/spaces/client';
import { SpaceXrpcError } from '../src/services/spaces/transport';
import { savedRowToSpaceRecord } from '../src/services/spaces/record';
import { recordCid, type CborValue } from '../src/services/archive/dag-cbor';
import type { PdsRateLimit } from '../src/services/pds-client';
import { handleSpacesBackfill } from '../src/routes/dev-spaces';
import { SAVED_SPACE_SCOPE } from '../src/config/scopes';
import type { Session } from '../src/types';

// The saved-space backfill: a paced chain of jobs that brings a reader's whole
// Saved list into their space (scan, then write), spending at most half the
// space write budget and stopping when the PDS says the budget is low.

const DID = 'did:plc:spacesbackfill';
const ON = { ...env, SPACES_SAVES_ENABLED: 'true' } as typeof env;

type Sent = { body: { type: string; did: string; token: string; seq: number }; delay?: number };
let sent: Sent[];

/** An in-memory space: rkey → { cid, value }. */
function fakeSpace(
  opts: { refusePutsAfter?: number; failPuts?: boolean; invalid?: string[]; noCid?: boolean } = {}
) {
  const records = new Map<string, { cid: string; value: Record<string, unknown> }>();
  const calls = { put: 0, delete: 0, list: 0 };
  const call: XrpcCall = async <T>(method: 'GET' | 'POST', endpoint: string, body?: unknown) => {
    const params = new URL(`https://x/${endpoint}`).searchParams;
    if (endpoint.startsWith('com.atproto.space.getSpace')) return {} as T;
    if (endpoint.startsWith('com.atproto.space.listRecords')) {
      calls.list++;
      const keys = [...records.keys()].sort();
      const after = params.get('cursor');
      const page = keys.filter((k) => !after || k > after).slice(0, Number(params.get('limit')));
      const last = page.at(-1);
      return {
        records: page.map((rkey) => ({
          collection: 'app.skyreader.feed.saved',
          rkey,
          cid: records.get(rkey)!.cid,
        })),
        cursor: last && keys.at(-1) !== last ? last : undefined,
      } as T;
    }
    const input = body as { rkey: string; record: Record<string, unknown> };
    if (endpoint === 'com.atproto.space.putRecord') {
      if (opts.refusePutsAfter !== undefined && calls.put >= opts.refusePutsAfter) {
        throw new SpaceXrpcError('Rate Limit Exceeded', 'RateLimitExceeded', 429);
      }
      if (opts.failPuts) throw new SpaceXrpcError('boom', 'InternalServerError', 500);
      if (opts.invalid?.includes(input.rkey)) {
        throw new SpaceXrpcError('bad record', 'InvalidRecord', 400);
      }
      calls.put++;
      const cid = await recordCid(input.record as CborValue);
      records.set(input.rkey, { cid, value: input.record });
      if (opts.noCid) return {} as T;
      return { uri: `at:space/${DID}/x/self/${DID}/c/${input.rkey}`, cid } as T;
    }
    if (endpoint === 'com.atproto.space.deleteRecord') {
      calls.delete++;
      records.delete(input.rkey);
      return undefined as T;
    }
    throw new Error(`unexpected ${method} ${endpoint}`);
  };
  return { records, calls, client: new SpacesClient(call) };
}

async function addSaves(n: number, from = 0) {
  for (let i = from; i < from + n; i++) {
    const rkey = `3lsave${String(i).padStart(7, '0')}`;
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, title, source, saved_at, created_at, record_uri)
       VALUES (?, ?, ?, ?, 'url', 1700000000000, 100, ?)`
    )
      .bind(
        DID,
        rkey,
        `https://a.test/${i}`,
        `Title ${i}`,
        `at://${DID}/app.skyreader.feed.saved/${rkey}`
      )
      .run();
  }
}

async function d1Record(rkey: string) {
  const row = await env.DB.prepare(
    `SELECT ${mirror.SAVED_ROW_COLUMNS} FROM saved_articles WHERE user_did = ? AND rkey = ?`
  )
    .bind(DID, rkey)
    .first();
  const record = savedRowToSpaceRecord(row as never);
  return { record, cid: await recordCid(record as unknown as CborValue) };
}

/** Run hops as the queue would deliver them, advancing the clock by each delay. */
async function drain(deps: BackfillDeps, maxHops = 50, start = 1_000_000) {
  let now = start;
  let hops = 0;
  while (sent.length > 0 && hops < maxHops) {
    const next = sent.shift()!;
    now += (next.delay ?? 0) * 1000;
    await runSpacesBackfill(ON, next.body, now, deps);
    hops++;
  }
  return { hops, now };
}

beforeEach(async () => {
  for (const table of ['saved_articles', 'spaces_mirror_state', 'spaces_backfill_runs']) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  mirror.clearSpaceCapabilityCache();
  sent = [];
  vi.spyOn(env.JOBS, 'sendBatch').mockImplementation(async (messages, opts) => {
    for (const m of messages)
      sent.push({ body: m.body as Sent['body'], delay: opts?.delaySeconds });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('spaces backfill', () => {
  it('writes what is missing or stale, leaves what is current, and deletes orphans', async () => {
    await addSaves(5);
    const space = fakeSpace();
    // One save already current, one stale (an older title), one record whose save is gone.
    const current = await d1Record('3lsave0000000');
    space.records.set('3lsave0000000', { cid: current.cid, value: {} });
    space.records.set('3lsave0000001', { cid: 'bafystale', value: {} });
    space.records.set('3lgone0000000', { cid: 'bafygone', value: {} });

    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });

    expect(space.calls.put).toBe(4);
    expect(space.calls.delete).toBe(1);
    expect([...space.records.keys()].sort()).toEqual(
      [0, 1, 2, 3, 4].map((i) => `3lsave${String(i).padStart(7, '0')}`)
    );
    for (const rkey of space.records.keys()) {
      expect(space.records.get(rkey)!.cid).toBe((await d1Record(rkey)).cid);
    }
    const status = await spacesBackfillStatus(env, DID);
    expect(status).toMatchObject({ written: 4, deleted: 1, stalled: false, lastError: null });
    expect(status!.finishedAt).not.toBeNull();
    const state = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM spaces_mirror_state WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ n: number }>();
    expect(state!.n).toBe(5);
  });

  it('counts the saves the space holds, for Settings', async () => {
    await addSaves(4);
    const space = fakeSpace({ refusePutsAfter: 3 });
    expect(await spacesBackupCounts(env, DID)).toEqual({ total: 4, backedUp: 0, excluded: 0 });
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null }, 2);
    expect(await spacesBackupCounts(env, DID)).toEqual({ total: 4, backedUp: 3, excluded: 0 });
    // A save left by a turned-off Semble/Margin backup has no record uri: never mirrored.
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, title, source, saved_at, created_at)
       VALUES (?, '3lbacked00000', 'https://a.test/b', 'B', 'url', 1, 1)`
    )
      .bind(DID)
      .run();
    expect(await spacesBackupCounts(env, DID)).toEqual({ total: 4, backedUp: 3, excluded: 1 });
  });

  it('Settings: starts the first pass once the scope is granted, and only then', async () => {
    await addSaves(2);
    const get = () => new Request('https://x/api/dev/spaces/backfill');
    const without = { did: DID, grantedScopes: 'atproto' } as Session;
    let body = (await (await handleSpacesBackfill(get(), ON, without)).json()) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ backfill: null, total: 2, backedUp: 0, scopeGranted: false });
    expect(sent).toHaveLength(0);

    // What the PDS sends back: `self` resolved to the reader's DID.
    const resolved = SAVED_SPACE_SCOPE.replace('space:*?', `space:*?authority=${DID}&`);
    const granted = { did: DID, grantedScopes: `atproto ${resolved}` } as Session;
    body = (await (await handleSpacesBackfill(get(), ON, granted)).json()) as Record<
      string,
      unknown
    >;
    expect(body.scopeGranted).toBe(true);
    expect(body.backfill).toMatchObject({ phase: 'scan', finishedAt: null });
    expect(sent).toHaveLength(1);
    // A second load leaves the running pass alone, even one gone quiet (the cron resumes it).
    await env.DB.prepare('UPDATE spaces_backfill_runs SET next_run_at = 0 WHERE user_did = ?')
      .bind(DID)
      .run();
    await handleSpacesBackfill(get(), ON, granted);
    expect(sent).toHaveLength(1);
  });

  it('a second pass over an up-to-date space writes nothing', async () => {
    await addSaves(3);
    const space = fakeSpace();
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(3);

    await startSpacesBackfill(ON, DID, 2_000_000, { restart: true });
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(3);
  });

  it('keeps to the hourly pace: one hop writes at most 50 records, then waits', async () => {
    await addSaves(120);
    const space = fakeSpace();
    await startSpacesBackfill(ON, DID, 1_000_000);
    const deps = { client: space.client, rateLimit: () => null };
    // Scan hop (empty space), then the first write hop.
    await drain(deps, 2);
    expect(space.calls.put).toBe(50);
    expect(sent).toHaveLength(1);
    const expected = Math.ceil(((50 * 3) / BACKFILL_POINTS_PER_HOUR) * 3600);
    expect(sent[0].delay).toBe(expected);
    // The rest go through on later hops, nothing written twice.
    await drain(deps);
    expect(space.calls.put).toBe(120);
    expect(space.records.size).toBe(120);
  });

  it('stops when the PDS reports its budget under half, and resumes after the reset', async () => {
    await addSaves(10);
    const space = fakeSpace();
    let budget: PdsRateLimit | null = {
      limit: 5000,
      remaining: 2000,
      resetAt: 1_000_000 + 600_000,
    };
    await startSpacesBackfill(ON, DID, 1_000_000);
    const deps = { client: space.client, rateLimit: () => budget };
    await drain(deps, 2); // scan, then a write hop that writes nothing
    expect(space.calls.put).toBe(0);
    expect(sent[0].delay).toBe(600);

    budget = null; // the window reset
    await drain(deps);
    expect(space.calls.put).toBe(10);
  });

  it('stops on a 429 without skipping the refused save', async () => {
    await addSaves(6);
    const space = fakeSpace({ refusePutsAfter: 2 });
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null }, 2);
    expect(space.records.size).toBe(2);
    expect(sent[0].delay).toBe(60); // no budget reported: a minute

    const healthy = fakeSpace();
    for (const [k, v] of space.records) healthy.records.set(k, v);
    await drain({ client: healthy.client, rateLimit: () => null });
    expect(healthy.records.size).toBe(6);
    expect(healthy.calls.put).toBe(4);
  });

  it('backs off when every write fails, instead of skipping past the saves', async () => {
    await addSaves(4);
    const space = fakeSpace({ failPuts: true });
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null }, 2);
    const status = await spacesBackfillStatus(env, DID);
    expect(status!.finishedAt).toBeNull();
    expect(status!.lastError).toMatch(/every write/);
    expect(sent[0].delay).toBe(15 * 60);
    const run = await env.DB.prepare('SELECT after_id FROM spaces_backfill_runs WHERE user_did = ?')
      .bind(DID)
      .first<{ after_id: number }>();
    expect(run!.after_id).toBe(0);
  });

  it('ignores a repeated or replaced hop', async () => {
    await addSaves(2);
    const space = fakeSpace();
    await startSpacesBackfill(ON, DID, 1_000_000);
    const first = sent[0].body;
    await runSpacesBackfill(ON, first, 1_000_000, { client: space.client, rateLimit: () => null });
    sent = [];
    await runSpacesBackfill(ON, first, 1_000_000, { client: space.client, rateLimit: () => null });
    expect(sent).toHaveLength(0);
    await runSpacesBackfill(ON, { ...first, token: 'other' }, 1_000_000, {
      client: space.client,
      rateLimit: () => null,
    });
    expect(sent).toHaveLength(0);
  });

  it('does nothing with the flag off', async () => {
    await addSaves(2);
    const space = fakeSpace();
    await startSpacesBackfill(ON, DID, 1_000_000);
    await runSpacesBackfill(env, sent[0].body, 1_000_000, {
      client: space.client,
      rateLimit: () => null,
    });
    expect(space.calls.list + space.calls.put).toBe(0);
  });

  it('starts once per reader unless asked to restart', async () => {
    expect((await startSpacesBackfill(ON, DID, 1_000_000)).started).toBe(true);
    expect((await startSpacesBackfill(ON, DID, 1_000_100)).started).toBe(false);
    await drain({ client: fakeSpace().client, rateLimit: () => null });
    expect((await startSpacesBackfill(ON, DID, 9_000_000)).started).toBe(false);
    expect((await startSpacesBackfill(ON, DID, 9_000_000, { restart: true })).started).toBe(true);
  });

  it('the first mirrored save starts the backfill, and records what it wrote', async () => {
    await addSaves(1);
    const space = fakeSpace();
    const session = {
      did: DID,
      handle: 'sb.test',
      pdsUrl: 'https://pds.test',
      accessToken: 'tok',
      refreshToken: 'rtok',
      dpopPrivateKey: '{}',
      expiresAt: Date.now() + 3_600_000,
    };
    await mirror.mirrorSaveToSpace(ON, session, '3lsave0000000', space.client);
    expect(sent.map((s) => s.body.type)).toEqual(['spaces.backfill']);
    // The backfill's scan then finds that record current and writes nothing more.
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(1);
  });

  it('skips saves the PDS refuses as invalid, rather than stalling on them', async () => {
    await addSaves(5);
    const bad = ['3lsave0000001', '3lsave0000003'];
    const space = fakeSpace({ invalid: bad });
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });
    expect([...space.records.keys()].sort()).toEqual([
      '3lsave0000000',
      '3lsave0000002',
      '3lsave0000004',
    ]);
    const status = await spacesBackfillStatus(env, DID);
    expect(status!.finishedAt).not.toBeNull();
    expect(status!.written).toBe(3);
  });

  it('deletes orphans across pages and hops, re-reading a page cut short by the hop budget', async () => {
    const space = fakeSpace();
    for (let i = 0; i < 250; i++) {
      space.records.set(`3lgone${String(i).padStart(7, '0')}`, { cid: 'bafygone', value: {} });
    }
    await startSpacesBackfill(ON, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.records.size).toBe(0);
    expect(space.calls.delete).toBe(250);
    expect((await spacesBackfillStatus(env, DID))!.deleted).toBe(250);
  });

  it('the cron restarts a quiet chain, but not one whose hop is still running', async () => {
    await startSpacesBackfill(ON, DID, 1_000_000);
    sent = [];
    const late = 1_000_000 + 20 * 60_000;
    // A hop claimed the run a minute ago and is still inside its lease.
    await env.DB.prepare('UPDATE spaces_backfill_runs SET claimed_at = ? WHERE user_did = ?')
      .bind(late - 60_000, DID)
      .run();
    expect(await restartStaleSpacesBackfills(ON, late)).toBe(0);
    expect(sent).toHaveLength(0);
    // Its lease ran out: it died, so the chain is carried on.
    await env.DB.prepare('UPDATE spaces_backfill_runs SET claimed_at = ? WHERE user_did = ?')
      .bind(late - 16 * 60_000, DID)
      .run();
    expect(await restartStaleSpacesBackfills(ON, late)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(await restartStaleSpacesBackfills(env, late)).toBe(0); // flag off
  });

  it('a stalled pass is not started over by the next save', async () => {
    await startSpacesBackfill(ON, DID, 1_000_000);
    await env.DB.prepare('UPDATE spaces_backfill_runs SET stalled = 1 WHERE user_did = ?')
      .bind(DID)
      .run();
    expect((await startSpacesBackfill(ON, DID, 2_000_000)).started).toBe(false);
    expect((await startSpacesBackfill(ON, DID, 2_000_000, { restart: true })).started).toBe(true);
  });

  it('the live mirror retracts a save deleted mid-put before any bookkeeping, and tolerates no cid', async () => {
    const space = fakeSpace({ noCid: true });
    const session = {
      did: DID,
      handle: 'sb.test',
      pdsUrl: 'https://pds.test',
      accessToken: 'tok',
      refreshToken: 'rtok',
      dpopPrivateKey: '{}',
      expiresAt: Date.now() + 3_600_000,
    };
    await addSaves(1);
    const warn = vi.spyOn(console, 'warn');
    await mirror.mirrorSaveToSpace(ON, session, '3lsave0000000', space.client);
    expect(
      warn.mock.calls.filter((c) => String(c[0]).includes('mirrorSaveToSpace failed'))
    ).toEqual([]);
    expect(sent).toHaveLength(1); // the backfill started

    // A save deleted between the read and the put: the put lands, then is retracted.
    const read = env.DB.prepare.bind(env.DB);
    let reads = 0;
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => {
      if (sql.startsWith('SELECT 1 FROM saved_articles')) reads++;
      return sql.startsWith('SELECT 1 FROM saved_articles')
        ? read('SELECT 1 FROM saved_articles WHERE 0 AND ? AND ?')
        : read(sql);
    });
    sent = [];
    await mirror.mirrorSaveToSpace(ON, session, '3lsave0000000', space.client);
    expect(reads).toBe(1);
    expect(space.calls.delete).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it('budgetPauseSeconds leaves a budget above half alone', () => {
    expect(budgetPauseSeconds(null)).toBeNull();
    expect(budgetPauseSeconds({ limit: 100, remaining: 60, resetAt: 10_000 }, 0)).toBeNull();
    expect(budgetPauseSeconds({ limit: 100, remaining: 50, resetAt: 10_000 }, 0)).toBe(10);
    expect(budgetPauseSeconds({ limit: 100, remaining: 0, resetAt: 5 }, 10)).toBeNull();
  });
});
