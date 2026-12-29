import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BACKFILL_POINTS_PER_HOUR,
  budgetPauseSeconds,
  maybePullSaves,
  restartStaleSpacesBackfills,
  SAVES_PULL_INTERVAL_MS,
  SAVES_RETRY_MS,
  runSpacesBackfill,
  spacesBackfillStatus,
  spacesBackupCounts,
  startSpacesBackfill,
  type BackfillDeps,
} from '../src/services/spaces/backfill';
import {
  listSavedTrash,
  purgeSavedTrash,
  restoreSavedTrash,
  SAVED_TRASH_RETENTION_MS,
} from '../src/services/saved-trash';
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

type Sent = { body: { type: string; did: string; token: string; seq: number }; delay?: number };
let sent: Sent[];

/** An in-memory space: rkey → { cid, value }. */
function fakeSpace(
  opts: {
    refusePutsAfter?: number;
    failPuts?: boolean;
    invalid?: string[];
    noCid?: boolean;
    /** listRecords carries each record's value (else a scan has to getRecord) */
    listValues?: boolean;
  } = {}
) {
  const records = new Map<string, { cid: string; value: Record<string, unknown> }>();
  const calls = { put: 0, delete: 0, list: 0, get: 0 };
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
          ...(opts.listValues ? { value: records.get(rkey)!.value } : {}),
        })),
        cursor: last && keys.at(-1) !== last ? last : undefined,
      } as T;
    }
    if (endpoint.startsWith('com.atproto.space.getRecord')) {
      calls.get++;
      const found = records.get(params.get('rkey')!);
      if (!found) throw new SpaceXrpcError('not found', 'RecordNotFound', 400);
      return { uri: 'at:space/x', cid: found.cid, value: found.value } as T;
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

async function updatedAt(rkey: string): Promise<number | null> {
  const row = await env.DB.prepare(
    'SELECT updated_at FROM saved_articles WHERE user_did = ? AND rkey = ?'
  )
    .bind(DID, rkey)
    .first<{ updated_at: number | null }>();
  return row?.updated_at ?? null;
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
    await runSpacesBackfill(env, next.body, now, deps);
    hops++;
  }
  return { hops, now };
}

beforeEach(async () => {
  for (const table of [
    'saved_articles',
    'spaces_mirror_state',
    'spaces_backfill_runs',
    'user_settings',
    'saved_trash',
    'saved_files',
    'shelf_collections',
    'shelf_collection_items',
  ]) {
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
  it('first pass: writes what is missing or differs, leaves what matches, deletes nothing', async () => {
    await addSaves(5);
    const space = fakeSpace();
    // One save already current, one different (no history says which side moved,
    // so D1's goes out), and a record that isn't a save we can read.
    const current = await d1Record('3lsave0000000');
    space.records.set('3lsave0000000', { cid: current.cid, value: {} });
    space.records.set('3lsave0000001', { cid: 'bafystale', value: {} });
    space.records.set('3lgone0000000', { cid: 'bafygone', value: {} });

    await startSpacesBackfill(env, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });

    expect(space.calls.put).toBe(4);
    expect(space.calls.delete).toBe(0);
    // Not Skyreader's, and not readable as a save: left alone.
    expect(space.records.has('3lgone0000000')).toBe(true);
    for (let i = 0; i < 5; i++) {
      const rkey = `3lsave${String(i).padStart(7, '0')}`;
      expect(space.records.get(rkey)!.cid).toBe((await d1Record(rkey)).cid);
    }
    const status = await spacesBackfillStatus(env, DID);
    expect(status).toMatchObject({ written: 4, deleted: 0, stalled: false, lastError: null });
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
    await startSpacesBackfill(env, DID, 1_000_000);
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
    let body = (await (await handleSpacesBackfill(get(), env, without)).json()) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({ backfill: null, total: 2, backedUp: 0, scopeGranted: false });
    expect(sent).toHaveLength(0);

    // What the PDS sends back: `self` resolved to the reader's DID.
    const resolved = SAVED_SPACE_SCOPE.replace('?', `?authority=${DID}&`);
    const granted = { did: DID, grantedScopes: `atproto ${resolved}` } as Session;
    body = (await (await handleSpacesBackfill(get(), env, granted)).json()) as Record<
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
    await handleSpacesBackfill(get(), env, granted);
    expect(sent).toHaveLength(1);
  });

  it('a second pass over an up-to-date space writes nothing', async () => {
    await addSaves(3);
    const space = fakeSpace();
    await startSpacesBackfill(env, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(3);

    await startSpacesBackfill(env, DID, 2_000_000, { restart: true });
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(3);
  });

  it('keeps to the hourly pace: one hop writes at most 50 records, then waits', async () => {
    await addSaves(120);
    const space = fakeSpace();
    await startSpacesBackfill(env, DID, 1_000_000);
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
    await startSpacesBackfill(env, DID, 1_000_000);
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
    await startSpacesBackfill(env, DID, 1_000_000);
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
    await startSpacesBackfill(env, DID, 1_000_000);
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
    await startSpacesBackfill(env, DID, 1_000_000);
    const first = sent[0].body;
    await runSpacesBackfill(env, first, 1_000_000, { client: space.client, rateLimit: () => null });
    sent = [];
    await runSpacesBackfill(env, first, 1_000_000, { client: space.client, rateLimit: () => null });
    expect(sent).toHaveLength(0);
    await runSpacesBackfill(env, { ...first, token: 'other' }, 1_000_000, {
      client: space.client,
      rateLimit: () => null,
    });
    expect(sent).toHaveLength(0);
  });

  it('starts once per reader unless asked to restart', async () => {
    expect((await startSpacesBackfill(env, DID, 1_000_000)).started).toBe(true);
    expect((await startSpacesBackfill(env, DID, 1_000_100)).started).toBe(false);
    await drain({ client: fakeSpace().client, rateLimit: () => null });
    expect((await startSpacesBackfill(env, DID, 9_000_000)).started).toBe(false);
    expect((await startSpacesBackfill(env, DID, 9_000_000, { restart: true })).started).toBe(true);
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
      grantedScopes: `atproto ${SAVED_SPACE_SCOPE}`,
    };
    await mirror.mirrorSaveToSpace(env, session, '3lsave0000000', space.client);
    expect(sent.map((s) => s.body.type)).toEqual(['spaces.backfill']);
    // The backfill's scan then finds that record current and writes nothing more.
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.calls.put).toBe(1);
  });

  it('skips saves the PDS refuses as invalid, rather than stalling on them', async () => {
    await addSaves(5);
    const bad = ['3lsave0000001', '3lsave0000003'];
    const space = fakeSpace({ invalid: bad });
    await startSpacesBackfill(env, DID, 1_000_000);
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

  it('deletes the records of saves deleted here, across pages and hops', async () => {
    const space = fakeSpace();
    for (let i = 0; i < 250; i++) {
      const rkey = `3lgone${String(i).padStart(7, '0')}`;
      space.records.set(rkey, { cid: 'bafygone', value: {} });
      // Agreed on once (Skyreader wrote it), and the save since deleted.
      await mirror.noteMirrored(env, DID, rkey, 'bafygone', 'bafygone', 1);
    }
    await startSpacesBackfill(env, DID, 1_000_000);
    await drain({ client: space.client, rateLimit: () => null });
    expect(space.records.size).toBe(0);
    expect(space.calls.delete).toBe(250);
    expect((await spacesBackfillStatus(env, DID))!.deleted).toBe(250);
  });

  describe('the space is the source of truth', () => {
    const otherApp = (url: string, title: string) => ({
      $type: 'app.skyreader.feed.saved',
      savedAt: '2026-11-30T10:00:00.000Z',
      url,
      title,
    });
    async function put(
      space: ReturnType<typeof fakeSpace>,
      rkey: string,
      value: Record<string, unknown>
    ) {
      space.records.set(rkey, { cid: await recordCid(value as CborValue), value });
    }
    async function savedRow(rkey: string) {
      return env.DB.prepare(
        'SELECT title, url, record_uri FROM saved_articles WHERE user_did = ? AND rkey = ?'
      )
        .bind(DID, rkey)
        .first<{ title: string; url: string; record_uri: string }>();
    }
    async function pass(space: ReturnType<typeof fakeSpace>, at: number) {
      await startSpacesBackfill(env, DID, at, { restart: true });
      return drain({ client: space.client, rateLimit: () => null }, 50, at);
    }

    for (const listValues of [false, true]) {
      it(`imports a save another app wrote, without writing it back (listing values: ${listValues})`, async () => {
        const space = fakeSpace({ listValues });
        await put(space, '3lother0000001', otherApp('https://b.test/x', 'From elsewhere'));
        await pass(space, 1_000_000);
        expect(await savedRow('3lother0000001')).toMatchObject({
          title: 'From elsewhere',
          url: 'https://b.test/x',
          record_uri: `at://${DID}/app.skyreader.feed.saved/3lother0000001`,
        });
        expect(space.calls.get).toBe(listValues ? 0 : 1);
        expect(space.calls.put).toBe(0);
        expect((await spacesBackfillStatus(env, DID))!.imported).toBe(1);
        // A second pass finds the two agreed: nothing to do.
        await pass(space, 2_000_000);
        expect(space.calls.put).toBe(0);
        expect((await spacesBackfillStatus(env, DID))!.imported).toBe(0);
      });
    }

    it('stamps an imported save, so devices that hold the list already pick it up', async () => {
      const space = fakeSpace();
      await put(space, '3lother0000001', otherApp('https://b.test/x', 'From elsewhere'));
      await pass(space, 1_000_000);
      expect(await updatedAt('3lother0000001')).not.toBeNull();
    });

    it("doesn't import a URL already saved here under another rkey", async () => {
      await addSaves(1);
      const space = fakeSpace();
      await put(space, '3lother0000001', otherApp('https://a.test/0', 'Dupe'));
      await pass(space, 1_000_000);
      expect(await savedRow('3lother0000001')).toBeNull();
      expect(space.records.has('3lother0000001')).toBe(true);
    });

    it('pulls an edit another app made into D1, and keeps it', async () => {
      await addSaves(2);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      const edited = { ...space.records.get('3lsave0000001')!.value, title: 'Retitled elsewhere' };
      await put(space, '3lsave0000001', edited);
      const putsBefore = space.calls.put;

      await pass(space, 2_000_000);
      expect((await savedRow('3lsave0000001'))!.title).toBe('Retitled elsewhere');
      // Stamped, so devices that hold the list already pick the edit up.
      expect(await updatedAt('3lsave0000001')).not.toBeNull();
      expect(await updatedAt('3lsave0000000')).toBeNull();
      expect(space.calls.put).toBe(putsBefore);
      expect((await spacesBackfillStatus(env, DID))!.pulled).toBe(1);
    });

    it('an uploaded file is a save there too, with no url, and takes edits', async () => {
      await env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, url, title, source, content_type, saved_at, created_at, record_uri)
         VALUES (?, '3lupload00000', '', 'A book', 'upload', 'epub', 1700000000000, 100, ?)`
      )
        .bind(DID, `at://${DID}/app.skyreader.feed.saved/3lupload00000`)
        .run();
      const space = fakeSpace();
      await pass(space, 1_000_000);
      const value = space.records.get('3lupload00000')!.value;
      expect(value).toMatchObject({ title: 'A book', source: 'upload' });
      expect(value.url).toBeUndefined();

      // An edit that drops its kind: the file is still an EPUB.
      const { contentType: _kind, ...edited } = value;
      await put(space, '3lupload00000', { ...edited, title: 'Retitled elsewhere' });
      await pass(space, 2_000_000);
      const row = (await savedRow('3lupload00000'))!;
      expect(row).toMatchObject({ title: 'Retitled elsewhere', url: '' });
      const { content_type } = (await env.DB.prepare(
        "SELECT content_type FROM saved_articles WHERE user_did = ? AND rkey = '3lupload00000'"
      )
        .bind(DID)
        .first<{ content_type: string }>())!;
      expect(content_type).toBe('epub');
    });

    it('an edit made here still goes out', async () => {
      await addSaves(2);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      await env.DB.prepare(
        "UPDATE saved_articles SET title = 'Retitled here' WHERE user_did = ? AND rkey = '3lsave0000000'"
      )
        .bind(DID)
        .run();
      await pass(space, 2_000_000);
      expect(space.records.get('3lsave0000000')!.value.title).toBe('Retitled here');
    });

    it('deletes the save when another app deleted its record', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      space.records.delete('3lsave0000004');

      await pass(space, 2_000_000);
      expect(await savedRow('3lsave0000004')).toBeNull();
      expect(await savedRow('3lsave0000005')).not.toBeNull();
      expect(space.records.has('3lsave0000004')).toBe(false);
      expect((await spacesBackfillStatus(env, DID))!.removed).toBe(1);
    });

    it("a trashed upload's key isn't taken by a page saved elsewhere", async () => {
      await addSaves(30);
      await env.DB.prepare(
        `UPDATE saved_articles SET source = 'upload', url = '', content_type = 'pdf'
          WHERE user_did = ? AND rkey = '3lsave0000004'`
      )
        .bind(DID)
        .run();
      const space = fakeSpace();
      await pass(space, 1_000_000);
      space.records.delete('3lsave0000004');
      await pass(space, 2_000_000);
      expect(await savedRow('3lsave0000004')).toBeNull();

      await put(space, '3lsave0000004', otherApp('https://b.test/page', 'A page'));
      await pass(space, 3_000_000);
      expect(await savedRow('3lsave0000004')).toBeNull();
      expect((await listSavedTrash(env, DID)).saves.map((t) => t.rkey)).toEqual(['3lsave0000004']);
    });

    it('moves the save to the trash, with its file and collection places, and puts it back', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      const rkey = '3lsave0000004';
      await env.DB.prepare(
        `UPDATE saved_articles SET content = 'Kept text', doi = '10.1/x' WHERE user_did = ? AND rkey = ?`
      )
        .bind(DID, rkey)
        .run();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO shelf_collections (user_did, id, name, position, created_at, updated_at)
           VALUES (?, 'c1', 'Reading', 0, 1, 1)`
        ).bind(DID),
        env.DB.prepare(
          `INSERT INTO shelf_collection_items (user_did, collection_id, saved_rkey, position, added_at)
           VALUES (?, 'c1', ?, 2.5, 7)`
        ).bind(DID, rkey),
        env.DB.prepare(
          `INSERT INTO saved_files (user_did, rkey, r2_key, mime_type, size, sha256, created_at)
           VALUES (?, ?, 'files/x.pdf', 'application/pdf', 10, 'abc', 1)`
        ).bind(DID, rkey),
      ]);
      space.records.delete(rkey);

      await pass(space, 2_000_000);
      expect(await savedRow(rkey)).toBeNull();
      const trash = (await listSavedTrash(env, DID)).saves;
      expect(trash).toMatchObject([{ rkey, url: 'https://a.test/4', title: 'Title 4' }]);
      // The file stays while the save is in the trash; its collection place goes.
      expect(
        await env.DB.prepare('SELECT 1 FROM saved_files WHERE user_did = ? AND rkey = ?')
          .bind(DID, rkey)
          .first()
      ).not.toBeNull();
      expect(
        await env.DB.prepare(
          'SELECT 1 FROM shelf_collection_items WHERE user_did = ? AND saved_rkey = ?'
        )
          .bind(DID, rkey)
          .first()
      ).toBeNull();

      const restored = await restoreSavedTrash(env, DID, [rkey, '3lnope0000000'], 5_000);
      expect(restored).toEqual({ restored: [rkey], alreadySaved: [], missing: ['3lnope0000000'] });
      const back = await env.DB.prepare(
        'SELECT title, content, doi, updated_at, saved_at FROM saved_articles WHERE user_did = ? AND rkey = ?'
      )
        .bind(DID, rkey)
        .first();
      expect(back).toEqual({
        title: 'Title 4',
        content: 'Kept text',
        doi: '10.1/x',
        updated_at: 5_000,
        saved_at: 1700000000000,
      });
      expect(
        await env.DB.prepare(
          'SELECT position, added_at FROM shelf_collection_items WHERE user_did = ? AND saved_rkey = ?'
        )
          .bind(DID, rkey)
          .first()
      ).toEqual({ position: 2.5, added_at: 7 });
      expect((await listSavedTrash(env, DID)).saves).toEqual([]);

      // The next pass writes it back to the space and keeps it.
      await pass(space, 3_000_000);
      expect(space.records.has(rkey)).toBe(true);
      expect(await savedRow(rkey)).not.toBeNull();
    });

    it('leaves a save in the trash when its page was saved again since', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      space.records.delete('3lsave0000004');
      space.records.delete('3lsave0000005');
      await pass(space, 2_000_000);
      // Saved again as a new save would be: by link, with no url_normalized.
      await env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at)
         VALUES (?, '3lagain000000', 'https://a.test/4', 'url', 1, 1)`
      )
        .bind(DID)
        .run();
      expect(await restoreSavedTrash(env, DID, ['3lsave0000004', '3lsave0000005'])).toEqual({
        restored: ['3lsave0000005'],
        alreadySaved: ['3lsave0000004'],
        missing: [],
      });
      const left = await env.DB.prepare('SELECT rkey FROM saved_trash WHERE user_did = ?')
        .bind(DID)
        .all();
      expect(left.results).toEqual([{ rkey: '3lsave0000004' }]);
      // Not offered: there's nothing to put back.
      expect((await listSavedTrash(env, DID)).total).toBe(0);
    });

    it('trashes a save whose text is near the row limit', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      // Quotes and line breaks grow when escaped into JSON.
      const big = '<p class="x">"a"\n</p>'.repeat(85_000);
      await env.DB.prepare(
        "UPDATE saved_articles SET content = ? WHERE user_did = ? AND rkey = '3lsave0000004'"
      )
        .bind(big, DID)
        .run();
      space.records.delete('3lsave0000004');
      await pass(space, 2_000_000);
      expect(await savedRow('3lsave0000004')).toBeNull();
      expect((await restoreSavedTrash(env, DID, ['3lsave0000004'])).restored).toEqual([
        '3lsave0000004',
      ]);
      const back = await env.DB.prepare(
        "SELECT length(content) AS n FROM saved_articles WHERE user_did = ? AND rkey = '3lsave0000004'"
      )
        .bind(DID)
        .first<{ n: number }>();
      expect(back?.n).toBe(big.length);
    });

    it('deletes what has been in the trash 30 days for good, with its file', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      await env.DB.prepare(
        `INSERT INTO saved_files (user_did, rkey, r2_key, mime_type, size, sha256, created_at)
         VALUES (?, '3lsave0000004', 'files/y.pdf', 'application/pdf', 10, 'abc', 1)`
      )
        .bind(DID)
        .run();
      space.records.delete('3lsave0000004');
      await pass(space, 2_000_000);
      const [{ trashedAt }] = (await listSavedTrash(env, DID)).saves;

      await purgeSavedTrash(env, trashedAt + SAVED_TRASH_RETENTION_MS - 1);
      expect((await listSavedTrash(env, DID)).saves).toHaveLength(1);

      await purgeSavedTrash(env, trashedAt + SAVED_TRASH_RETENTION_MS + 1);
      expect((await listSavedTrash(env, DID)).saves).toEqual([]);
      expect(
        await env.DB.prepare('SELECT 1 FROM saved_files WHERE user_did = ? AND rkey = ?')
          .bind(DID, '3lsave0000004')
          .first()
      ).toBeNull();
    });

    it('hides a trashed save that came back from the space', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      const value = space.records.get('3lsave0000004')!.value;
      space.records.delete('3lsave0000004');
      await pass(space, 2_000_000);
      expect((await listSavedTrash(env, DID)).saves).toHaveLength(1);
      // Another app writes it again; the next pull takes it in.
      await put(space, '3lsave0000004', value);
      await pass(space, 3_000_000);
      expect(await savedRow('3lsave0000004')).not.toBeNull();
      expect((await listSavedTrash(env, DID)).saves).toEqual([]);
      // And once the reader removes it themselves, it doesn't turn up again.
      await env.DB.prepare(
        "DELETE FROM saved_articles WHERE user_did = ? AND rkey = '3lsave0000004'"
      )
        .bind(DID)
        .run();
      expect((await listSavedTrash(env, DID)).total).toBe(0);
    });

    it('before a first full pass, puts back what the space lacks instead of deleting saves', async () => {
      await addSaves(3);
      const space = fakeSpace();
      // The live mirror wrote these, but the space has since lost them.
      for (let i = 0; i < 3; i++) {
        const { cid } = await d1Record(`3lsave${String(i).padStart(7, '0')}`);
        await mirror.noteMirrored(env, DID, `3lsave${String(i).padStart(7, '0')}`, cid, cid, 1);
      }
      await pass(space, 1_000_000);
      expect(space.records.size).toBe(3);
      expect(await savedRow('3lsave0000000')).not.toBeNull();
    });

    it('never deletes a save whose record was listed, even one it cannot read', async () => {
      await addSaves(10);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      // Another app rewrites one into something that isn't a save we can read.
      await put(space, '3lsave0000002', { $type: 'app.skyreader.feed.saved', title: 'no date' });
      await pass(space, 2_000_000);
      expect(await savedRow('3lsave0000002')).not.toBeNull();
      expect((await spacesBackfillStatus(env, DID))!.removed).toBe(0);
    });

    it('a listing that stops short deletes nothing', async () => {
      await addSaves(10);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      // A PDS whose cursor stops moving after the first page.
      const real = space.client.listRecords.bind(space.client);
      space.client.listRecords = async (input) => {
        const page = await real({ ...input, limit: 3 });
        return { records: page.records, cursor: input.cursor ?? 'stuck' };
      };
      await pass(space, 2_000_000);
      const left = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM saved_articles WHERE user_did = ?'
      )
        .bind(DID)
        .first<{ n: number }>();
      expect(left!.n).toBe(10);
    });

    it('a small library in a reset space is put back, not deleted', async () => {
      await addSaves(3);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      space.records.clear();
      await pass(space, 2_000_000);
      expect(space.records.size).toBe(3);
      expect(await savedRow('3lsave0000000')).not.toBeNull();
    });

    it("a failed delete of a save deleted here doesn't bring it back", async () => {
      await addSaves(10);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      await env.DB.prepare(
        "DELETE FROM saved_articles WHERE user_did = ? AND rkey = '3lsave0000003'"
      )
        .bind(DID)
        .run();
      const realDelete = space.client.deleteRecord.bind(space.client);
      space.client.deleteRecord = async () => {
        throw new SpaceXrpcError('boom', 'InternalServerError', 500);
      };
      await pass(space, 2_000_000);
      expect(await savedRow('3lsave0000003')).toBeNull();
      space.client.deleteRecord = realDelete;
      await pass(space, 3_000_000);
      expect(await savedRow('3lsave0000003')).toBeNull();
      expect(space.records.has('3lsave0000003')).toBe(false);
    });

    it('imports a feed item with no web URL, and skips rkeys Skyreader could not edit', async () => {
      const space = fakeSpace();
      await put(space, '3lother0000009', {
        $type: 'app.skyreader.feed.saved',
        savedAt: '2026-11-30T10:00:00.000Z',
        itemGuid: 'guid-1',
        title: 'Feed only',
      });
      await put(space, 'Not-A-Tid', otherApp('https://b.test/y', 'Odd key'));
      await pass(space, 1_000_000);
      expect(await savedRow('3lother0000009')).toMatchObject({ title: 'Feed only', url: '' });
      expect(await savedRow('Not-A-Tid')).toBeNull();
      expect(space.records.has('Not-A-Tid')).toBe(true);
    });

    it('a space that lost most of its records is restored, not used to delete saves', async () => {
      await addSaves(30);
      const space = fakeSpace();
      await pass(space, 1_000_000);
      space.records.clear(); // reset, or recreated empty

      await pass(space, 2_000_000);
      const left = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM saved_articles WHERE user_did = ?'
      )
        .bind(DID)
        .first<{ n: number }>();
      expect(left!.n).toBe(30);
      expect(space.records.size).toBe(30);
    });
  });

  it('the cron restarts a quiet chain, but not one whose hop is still running', async () => {
    await startSpacesBackfill(env, DID, 1_000_000);
    sent = [];
    const late = 1_000_000 + 20 * 60_000;
    // A hop claimed the run a minute ago and is still inside its lease.
    await env.DB.prepare('UPDATE spaces_backfill_runs SET claimed_at = ? WHERE user_did = ?')
      .bind(late - 60_000, DID)
      .run();
    expect(await restartStaleSpacesBackfills(env, late)).toBe(0);
    expect(sent).toHaveLength(0);
    // Its lease ran out: it died, so the chain is carried on.
    await env.DB.prepare('UPDATE spaces_backfill_runs SET claimed_at = ? WHERE user_did = ?')
      .bind(late - 16 * 60_000, DID)
      .run();
    expect(await restartStaleSpacesBackfills(env, late)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(await restartStaleSpacesBackfills(env, late)).toBe(0); // flag off
  });

  describe('a device loading its saves', () => {
    const reader = { did: DID, grantedScopes: `atproto ${SAVED_SPACE_SCOPE}` };
    async function finishedAt(startedAt: number) {
      await startSpacesBackfill(env, DID, startedAt);
      await env.DB.prepare(
        'UPDATE spaces_backfill_runs SET finished_at = ?, synced_at = ? WHERE user_did = ?'
      )
        .bind(startedAt + 1000, startedAt + 1000, DID)
        .run();
      sent = [];
    }

    it('runs another pass once the last one finished half an hour ago', async () => {
      await finishedAt(1_000_000);
      await maybePullSaves(env, reader, 1_000_000 + SAVES_PULL_INTERVAL_MS - 1);
      expect(sent).toHaveLength(0);

      const later = 1_000_000 + SAVES_PULL_INTERVAL_MS;
      await maybePullSaves(env, reader, later);
      expect(sent).toHaveLength(1);
      const status = (await spacesBackfillStatus(env, DID))!;
      expect(status.finishedAt).toBeNull();
      expect(status.startedAt).toBe(later);
      // A second load meanwhile starts nothing more.
      await maybePullSaves(env, reader, later + 1);
      expect(sent).toHaveLength(1);
    });

    it('a pass that comes from loading saves brings in what another app wrote', async () => {
      const space = fakeSpace();
      await startSpacesBackfill(env, DID, 1_000_000);
      await drain({ client: space.client, rateLimit: () => null }, 50, 1_000_000);
      const value = {
        $type: 'app.skyreader.feed.saved',
        savedAt: '2026-11-30T10:00:00.000Z',
        url: 'https://b.test/later',
        title: 'Added later',
      };
      space.records.set('3lother0000009', {
        cid: await recordCid(value as CborValue),
        value,
      });

      const later = 1_000_000 + SAVES_PULL_INTERVAL_MS * 2;
      await maybePullSaves(env, reader, later);
      await drain({ client: space.client, rateLimit: () => null }, 50, later);
      expect(await updatedAt('3lother0000009')).not.toBeNull();
    });

    it('starts the first pass, which brings back the saves of an account made again', async () => {
      const space = fakeSpace();
      const value = {
        $type: 'app.skyreader.feed.saved',
        savedAt: '2026-11-30T10:00:00.000Z',
        url: 'https://b.test/kept',
        title: 'Kept in the space',
      };
      space.records.set('3lother0000009', {
        cid: await recordCid(value as CborValue),
        value,
      });
      // Two loads at once start one pass; without the permission, none.
      await maybePullSaves(env, { did: DID, grantedScopes: 'atproto' }, 1_000_000);
      expect(sent).toHaveLength(0);
      await Promise.all([
        maybePullSaves(env, reader, 1_000_000),
        maybePullSaves(env, reader, 1_000_000),
      ]);
      expect(sent).toHaveLength(1);
      await drain({ client: space.client, rateLimit: () => null }, 50, 1_000_000);
      expect(await updatedAt('3lother0000009')).not.toBeNull();
      expect(space.records.size).toBe(1);
    });

    it('leaves a pass under way, and tries a stalled first one again only after a day', async () => {
      const later = 1_000_000 + SAVES_PULL_INTERVAL_MS * 2;
      await startSpacesBackfill(env, DID, 1_000_000);
      sent = [];
      await maybePullSaves(env, reader, later);
      expect(sent).toHaveLength(0);

      await env.DB.prepare('UPDATE spaces_backfill_runs SET stalled = 1 WHERE user_did = ?')
        .bind(DID)
        .run();
      await maybePullSaves(env, reader, later);
      expect(sent).toHaveLength(0);
      await maybePullSaves(env, reader, 1_000_000 + SAVES_RETRY_MS);
      expect(sent).toHaveLength(1);
    });

    it('tries a stalled pull again, but a PDS without Spaces only once a day', async () => {
      await finishedAt(1_000_000);
      await env.DB.prepare(
        'UPDATE spaces_backfill_runs SET finished_at = NULL, stalled = 1 WHERE user_did = ?'
      )
        .bind(DID)
        .run();
      const later = 1_000_000 + SAVES_PULL_INTERVAL_MS;
      await maybePullSaves(env, reader, later);
      expect(sent).toHaveLength(1);

      await env.DB.prepare(
        "UPDATE spaces_backfill_runs SET finished_at = ?, stalled = 0, last_error = 'unsupported' WHERE user_did = ?"
      )
        .bind(later + 1000, DID)
        .run();
      sent = [];
      await maybePullSaves(env, reader, later + SAVES_PULL_INTERVAL_MS * 2);
      expect(sent).toHaveLength(0);
      await maybePullSaves(env, reader, later + SAVES_RETRY_MS);
      expect(sent).toHaveLength(1);
    });

    it('a pass ends when the saves move to Semble or Margin meanwhile', async () => {
      const space = fakeSpace();
      await put(space);
      await startSpacesBackfill(env, DID, 1_000_000);
      await env.DB.prepare(
        "INSERT OR IGNORE INTO users (did, handle, pds_url, created_at) VALUES (?, 'b.test', 'https://pds.test', unixepoch())"
      )
        .bind(DID)
        .run();
      await env.DB.prepare(
        "INSERT INTO user_settings (user_did, backing) VALUES (?, 'margin:at://did:plc:x/at.margin.collection/1')"
      )
        .bind(DID)
        .run();
      await drain({ client: space.client, rateLimit: () => null }, 50, 1_000_000);
      expect(await updatedAt('3lother0000009')).toBeNull();
      const status = (await spacesBackfillStatus(env, DID))!;
      expect(status.lastError).toBe('backed');
      expect(status.syncedAt).toBeNull();
    });

    async function put(space: ReturnType<typeof fakeSpace>) {
      const value = {
        $type: 'app.skyreader.feed.saved',
        savedAt: '2026-11-30T10:00:00.000Z',
        url: 'https://b.test/later',
        title: 'Added later',
      };
      space.records.set('3lother0000009', { cid: await recordCid(value as CborValue), value });
    }

    it('leaves a reader without the scope, or whose saves are in Semble or Margin', async () => {
      await finishedAt(1_000_000);
      const later = 1_000_000 + SAVES_PULL_INTERVAL_MS * 2;
      await maybePullSaves(env, { did: DID, grantedScopes: 'atproto' }, later);
      expect(sent).toHaveLength(0);

      await env.DB.prepare(
        "INSERT OR IGNORE INTO users (did, handle, pds_url, created_at) VALUES (?, 'b.test', 'https://pds.test', unixepoch())"
      )
        .bind(DID)
        .run();
      await env.DB.prepare(
        "INSERT INTO user_settings (user_did, backing) VALUES (?, 'semble:at://did:plc:x/network.cosmik.collection/1')"
      )
        .bind(DID)
        .run();
      await maybePullSaves(env, reader, later);
      expect(sent).toHaveLength(0);
    });
  });

  it('a stalled pass is not started over by the next save', async () => {
    await startSpacesBackfill(env, DID, 1_000_000);
    await env.DB.prepare('UPDATE spaces_backfill_runs SET stalled = 1 WHERE user_did = ?')
      .bind(DID)
      .run();
    expect((await startSpacesBackfill(env, DID, 2_000_000)).started).toBe(false);
    expect((await startSpacesBackfill(env, DID, 2_000_000, { restart: true })).started).toBe(true);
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
      grantedScopes: `atproto ${SAVED_SPACE_SCOPE}`,
    };
    await addSaves(1);
    const warn = vi.spyOn(console, 'warn');
    await mirror.mirrorSaveToSpace(env, session, '3lsave0000000', space.client);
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
    await mirror.mirrorSaveToSpace(env, session, '3lsave0000000', space.client);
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
