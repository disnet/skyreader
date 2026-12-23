import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  blobCidFromSha256,
  clearSnapshotSessionCache,
  requestSnapshotSync,
  runSnapshotSync,
  sessionMayKeepFiles,
  sessionMayKeepSnapshots,
  setSpaceFiles,
  snapshotSpaceStatus,
  wantedFiles,
  wantedSnapshots,
  type SnapshotSyncDeps,
} from '../src/services/spaces/snapshots-sync';
import {
  backfillSnapshots,
  captureSnapshot,
  listSnapshots,
} from '../src/services/archive/snapshots';
import * as mirror from '../src/services/spaces/mirror';
import { SpacesClient, type XrpcCall } from '../src/services/spaces/client';
import { SpaceXrpcError } from '../src/services/spaces/transport';
import { recordCid, type CborValue } from '../src/services/archive/dag-cbor';
import { sha256Hex } from '../src/utils/sha256';
import type { BlobRef } from '../src/services/pds-client';
import {
  FILE_BLOB_SCOPES,
  SAVED_SPACE_REQUEST_SCOPE,
  SAVED_SPACE_SCOPE,
  SAVED_SPACE_TEXT_SCOPE,
  SNAPSHOT_BLOB_SCOPE,
  SNAPSHOTS_SPACE_SCOPE,
  baseScopes,
  clientMetadataScopes,
} from '../src/config/scopes';
import { grantsScopes } from '../src/services/scope-check';

// Article text in the private saved-space: each save's first and latest capture
// as a snapshot record, its body an HTML blob, kept one way by a paced pass.

const DID = 'did:plc:spacessnapshots';
const COLLECTION = 'app.skyreader.archive.snapshot';
const FILES = 'app.skyreader.archive.file';

type Sent = { body: { type: string; did: string; token: string; seq: number }; delay?: number };
let sent: Sent[];

function fakePds(opts: { refusePut?: string[]; refuseUpload?: boolean; blobLimit?: number } = {}) {
  // Snapshot records by rkey, and file records by rkey in their own map.
  const records = new Map<string, Record<string, unknown>>();
  const files = new Map<string, Record<string, unknown>>();
  const of = (collection: string) => {
    expect([COLLECTION, FILES]).toContain(collection);
    return collection === FILES ? files : records;
  };
  const blobs = new Map<string, number>();
  const calls = { put: 0, delete: 0, upload: 0 };
  const call: XrpcCall = async <T>(method: 'GET' | 'POST', endpoint: string, body?: unknown) => {
    if (endpoint.startsWith('com.atproto.space.getSpace')) return {} as T;
    if (endpoint.startsWith('com.atproto.space.listRecords')) {
      const collection = new URLSearchParams(endpoint.split('?')[1]).get('collection')!;
      return {
        records: [...of(collection).keys()].map((rkey) => ({ collection, rkey, cid: 'x' })),
      } as T;
    }
    const input = body as { collection: string; rkey: string; record: Record<string, unknown> };
    if (endpoint === 'com.atproto.space.putRecord') {
      if (opts.refusePut?.includes(input.rkey)) {
        throw new SpaceXrpcError('bad record', 'InvalidRecord', 400);
      }
      const ref = (input.record.body as BlobRef).ref.$link;
      if (!blobs.has(ref)) throw new SpaceXrpcError('no blob', 'BlobNotFound', 400);
      calls.put++;
      of(input.collection).set(input.rkey, input.record);
      return { uri: 'at:space/x', cid: await recordCid(input.record as CborValue) } as T;
    }
    if (endpoint === 'com.atproto.space.deleteRecord') {
      calls.delete++;
      if (!of(input.collection).has(input.rkey)) {
        throw new SpaceXrpcError('gone', 'RecordNotFound', 400);
      }
      remove(input.rkey, input.collection);
      return undefined as T;
    }
    throw new Error(`unexpected ${method} ${endpoint}`);
  };
  /** Delete a record, and its blob once nothing names it, as the reference PDS does. */
  const remove = (rkey: string, collection = COLLECTION) => {
    const map = of(collection);
    const ref = (map.get(rkey)!.body as BlobRef).ref.$link;
    map.delete(rkey);
    const named = [...records.values(), ...files.values()];
    if (!named.some((r) => (r.body as BlobRef).ref.$link === ref)) blobs.delete(ref);
  };
  const deps: SnapshotSyncDeps = {
    client: new SpacesClient(call),
    rateLimit: () => null,
    blobLimit: async () => opts.blobLimit ?? 5 * 1024 * 1024,
    async uploadBlob(bytes, mimeType) {
      if (opts.refuseUpload) throw new SpaceXrpcError('too big', 'PayloadTooLarge', 413);
      calls.upload++;
      const cid = blobCidFromSha256(await sha256Hex(new Uint8Array(bytes)));
      blobs.set(cid, bytes.byteLength);
      return { $type: 'blob', ref: { $link: cid }, mimeType, size: bytes.byteLength };
    },
  };
  return { records, files, blobs, calls, deps, remove };
}

let tid = 0;
function nextTid(): string {
  tid++;
  return `3l${String(tid).padStart(11, '2')}`;
}

async function save(rkey: string, savedAt: number, extra: { source?: string } = {}) {
  await env.DB.prepare(
    `INSERT INTO saved_articles (user_did, rkey, url, title, source, saved_at, created_at, record_uri)
     VALUES (?, ?, ?, 't', ?, ?, ?, ?)`
  )
    .bind(
      DID,
      rkey,
      `https://a.test/${rkey}`,
      extra.source ?? 'url',
      savedAt,
      savedAt,
      `at://${DID}/app.skyreader.feed.saved/${rkey}`
    )
    .run();
}

async function capture(saveRkey: string, body: string, capturedAt: number): Promise<string> {
  const rkey = nextTid();
  const bytes = new TextEncoder().encode(body);
  const r2Key = `snapshots/${DID}/${saveRkey}/${rkey}.html`;
  await env.SAVED_FILES.put(r2Key, bytes);
  await env.DB.prepare(
    `INSERT INTO saved_snapshots
       (user_did, rkey, save_rkey, captured_at, url, content_type, sha256, size, r2_key, method)
     VALUES (?, ?, ?, ?, ?, 'text/html', ?, ?, ?, 'server')`
  )
    .bind(
      DID,
      rkey,
      saveRkey,
      capturedAt,
      `https://a.test/${saveRkey}`,
      await sha256Hex(bytes),
      bytes.byteLength,
      r2Key
    )
    .run();
  return rkey;
}

/** A kept original behind a save, as routes/saved-pdf.ts keeps one. */
async function keepFile(
  rkey: string,
  body: string,
  { mime = 'application/pdf', filename = 'paper.pdf' } = {}
): Promise<void> {
  const bytes = new TextEncoder().encode(body);
  const r2Key = `pdf/${DID}/${rkey}.pdf`;
  await env.SAVED_FILES.put(r2Key, bytes);
  await env.DB.prepare(
    `INSERT INTO saved_files
       (user_did, rkey, r2_key, filename, mime_type, size, sha256, created_at, storage)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'r2')`
  )
    .bind(DID, rkey, r2Key, filename, mime, bytes.byteLength, await sha256Hex(bytes))
    .run();
}

async function drain(deps: SnapshotSyncDeps, start = 1_000_000, maxHops = 100) {
  let now = start;
  let hops = 0;
  while (sent.length > 0 && hops < maxHops) {
    const next = sent.shift()!;
    if (next.body.type !== 'spaces.snapshots') continue;
    now += (next.delay ?? 0) * 1000;
    await runSnapshotSync(env, next.body, now, deps);
    hops++;
  }
  return now;
}

async function pass(deps: SnapshotSyncDeps, now = 1_000_000) {
  await requestSnapshotSync(env, DID, { now, checked: true });
  return drain(deps, now);
}

const SESSION = {
  did: DID,
  grantedScopes: `atproto ${SAVED_SPACE_REQUEST_SCOPE} ${SNAPSHOT_BLOB_SCOPE}`,
};

beforeEach(async () => {
  for (const table of [
    'saved_articles',
    'saved_snapshots',
    'saved_files',
    'spaces_archive_state',
    'spaces_snapshot_runs',
    'user_settings',
  ]) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'h.test', 'https://pds.test', 'free', unixepoch())`
  )
    .bind(DID)
    .run();
  mirror.clearSpaceCapabilityCache();
  clearSnapshotSessionCache();
  sent = [];
  vi.spyOn(env.JOBS, 'sendBatch').mockImplementation(async (messages, opts) => {
    for (const m of messages)
      sent.push({ body: m.body as Sent['body'], delay: opts?.delaySeconds });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('scopes', () => {
  it('sign-in asks for article text without costing older sessions their saves', () => {
    const base = baseScopes({}).join(' ');
    expect(grantsScopes(base, [SAVED_SPACE_SCOPE, SNAPSHOTS_SPACE_SCOPE], DID)).toBe(true);
    expect(sessionMayKeepSnapshots({ did: DID, grantedScopes: base })).toBe(true);
    // A session from before: saves yes, article text no.
    const before = `atproto ${SAVED_SPACE_SCOPE}`;
    expect(grantsScopes(before, [SAVED_SPACE_SCOPE], DID)).toBe(true);
    expect(sessionMayKeepSnapshots({ did: DID, grantedScopes: before })).toBe(false);
    // The client metadata still covers what older sessions hold.
    const ceiling = clientMetadataScopes({}).split(' ');
    expect(ceiling).toContain(SAVED_SPACE_SCOPE);
    expect(ceiling).toContain(SAVED_SPACE_REQUEST_SCOPE);
    expect(ceiling).toContain(SNAPSHOT_BLOB_SCOPE);
  });

  it('sign-in asks for files too; a session from before files keeps its article text', () => {
    const base = baseScopes({}).join(' ');
    expect(sessionMayKeepFiles({ did: DID, grantedScopes: base })).toBe(true);
    const textEra = `atproto ${SAVED_SPACE_TEXT_SCOPE} ${SNAPSHOT_BLOB_SCOPE}`;
    expect(sessionMayKeepSnapshots({ did: DID, grantedScopes: textEra })).toBe(true);
    expect(sessionMayKeepFiles({ did: DID, grantedScopes: textEra })).toBe(false);
    const ceiling = clientMetadataScopes({}).split(' ');
    expect(ceiling).toContain(SAVED_SPACE_TEXT_SCOPE);
    for (const scope of FILE_BLOB_SCOPES) expect(ceiling).toContain(scope);
  });
});

describe('blob CIDs', () => {
  it('derives the CID a PDS gives the bytes', async () => {
    // The CIDv1 raw sha2-256 of "hello", as any IPFS tool reports it.
    const hex = await sha256Hex(new TextEncoder().encode('hello'));
    expect(blobCidFromSha256(hex)).toBe(
      'bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq'
    );
  });
});

describe('what the space should hold', () => {
  it('keeps the first and latest capture of each save, newest saves first', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await save('3laaaaaaaaaa3', 2000);
    const first = await capture('3laaaaaaaaaa2', '<p>one</p>', 10);
    await capture('3laaaaaaaaaa2', '<p>two</p>', 20);
    const latest = await capture('3laaaaaaaaaa2', '<p>three</p>', 30);
    const newer = await capture('3laaaaaaaaaa3', '<p>other</p>', 40);
    const { want } = await wantedSnapshots(env, DID, 1000);
    expect(want.map((w) => w.rkey)).toEqual([newer, first, latest]);
  });

  it('takes uploads, and leaves out bodies past the blob limit and what passes the cap', async () => {
    await save('3laaaaaaaaaa2', 3000);
    await save('3laaaaaaaaaa3', 2000);
    await save('3laaaaaaaaaa4', 1000);
    await save('3laaaaaaaaaa5', 4000, { source: 'upload' });
    await capture('3laaaaaaaaaa2', 'x'.repeat(50), 1);
    await capture('3laaaaaaaaaa3', 'y'.repeat(200), 1);
    await capture('3laaaaaaaaaa4', 'z'.repeat(60), 1);
    await capture('3laaaaaaaaaa5', 'u', 1);
    const set = await wantedSnapshots(env, DID, 100, 100);
    expect(set.want.map((w) => w.save_rkey)).toEqual(['3laaaaaaaaaa5', '3laaaaaaaaaa2']);
    expect(set.tooLarge).toBe(1);
    expect(set.overCap).toBe(1);
    // Full is full: an older, smaller capture doesn't take a newer one's place.
    const tight = await wantedSnapshots(env, DID, 1000, 100);
    expect(tight.want.map((w) => w.save_rkey)).toEqual(['3laaaaaaaaaa5', '3laaaaaaaaaa2']);
    expect(tight.overCap).toBe(2);
  });

  it('a full space keeps what it holds: a newer capture waits instead of pushing one out', async () => {
    await save('3laaaaaaaaaa2', 1000);
    const old = await capture('3laaaaaaaaaa2', 'x'.repeat(80), 1);
    await env.DB.prepare(
      `INSERT INTO spaces_archive_state
         (user_did, collection, rkey, save_rkey, blob_cid, size, record_cid, refused, written_at)
       VALUES (?, 'app.skyreader.archive.snapshot', ?, '3laaaaaaaaaa2', 'bafy', 80, 'bafyr', 0, 1)`
    )
      .bind(DID, old)
      .run();
    await save('3laaaaaaaaaa3', 2000);
    await capture('3laaaaaaaaaa3', 'y'.repeat(50), 1);
    const set = await wantedSnapshots(env, DID, 1000, 100);
    expect(set.want.map((w) => w.save_rkey)).toEqual(['3laaaaaaaaaa2']);
    expect(set.overCap).toBe(1);
  });
});

describe('snapshot sync', () => {
  it('writes each capture with its body as a blob; a second pass writes nothing', async () => {
    await save('3laaaaaaaaaa2', 1000);
    const rkey = await capture('3laaaaaaaaaa2', '<p>hello</p>', 1_700_000_000_000);
    const pds = fakePds();
    await pass(pds.deps);

    const record = pds.records.get(rkey)!;
    expect(record).toMatchObject({
      $type: COLLECTION,
      save: '3laaaaaaaaaa2',
      capturedAt: '2023-11-14T22:13:20.000Z',
      url: 'https://a.test/3laaaaaaaaaa2',
      size: 12,
      method: 'server',
      body: { $type: 'blob', mimeType: 'text/html', size: 12 },
    });
    const status = await snapshotSpaceStatus(env, SESSION);
    expect(status).toMatchObject({ total: 1, stored: 1, bytes: 12, scopeGranted: true });
    expect(status.run).toMatchObject({ written: 1, lastError: null });

    await pass(pds.deps, 2_000_000);
    expect(pds.calls).toEqual({ put: 1, delete: 0, upload: 1 });
  });

  it('uploads a body two captures share once, and counts its bytes once', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await save('3laaaaaaaaaa3', 2000);
    await capture('3laaaaaaaaaa2', '<p>same</p>', 1);
    await capture('3laaaaaaaaaa3', '<p>same</p>', 2);
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.calls.put).toBe(2);
    expect(pds.calls.upload).toBe(1);
    expect((await snapshotSpaceStatus(env, SESSION)).bytes).toBe(11);
  });

  it('deletes what left the set: a deleted save, a superseded latest', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await save('3laaaaaaaaaa3', 2000);
    const first = await capture('3laaaaaaaaaa2', '<p>a</p>', 1);
    const middle = await capture('3laaaaaaaaaa2', '<p>b</p>', 2);
    const gone = await capture('3laaaaaaaaaa3', '<p>c</p>', 3);
    const pds = fakePds();
    await pass(pds.deps);
    expect([...pds.records.keys()].sort()).toEqual([first, middle, gone].sort());

    const latest = await capture('3laaaaaaaaaa2', '<p>d</p>', 4);
    await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ? AND rkey = ?')
      .bind(DID, '3laaaaaaaaaa3')
      .run();
    await pass(pds.deps, 2_000_000);
    expect([...pds.records.keys()].sort()).toEqual([first, latest].sort());
    const state = await env.DB.prepare(
      'SELECT rkey FROM spaces_archive_state WHERE user_did = ? ORDER BY rkey'
    )
      .bind(DID)
      .all<{ rkey: string }>();
    expect(state.results.map((r) => r.rkey)).toEqual([first, latest].sort());
  });

  it('skips a record the PDS refuses, ends the pass, and sends it again only when asked', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await save('3laaaaaaaaaa3', 2000);
    const refused = await capture('3laaaaaaaaaa2', '<p>a</p>', 1);
    const ok = await capture('3laaaaaaaaaa3', '<p>b</p>', 2);
    const pds = fakePds({ refusePut: [refused] });
    await pass(pds.deps);
    expect([...pds.records.keys()]).toEqual([ok]);
    const status = await snapshotSpaceStatus(env, SESSION);
    expect(status).toMatchObject({ total: 2, stored: 1 });
    expect(status.run!.finishedAt).not.toBeNull();

    expect(status.refused).toBe(1);

    const fixed = fakePds();
    // The new PDS has the blobs the first one took.
    for (const [cid, size] of pds.blobs) fixed.blobs.set(cid, size);
    for (const [rkey, value] of pds.records) fixed.records.set(rkey, value);
    // An ordinary pass leaves it alone, so a refusal isn't uploaded again and again.
    await pass(fixed.deps, 2_000_000);
    expect(fixed.records.has(refused)).toBe(false);
    expect(fixed.calls.upload).toBe(0);
    // Settings' Try again sends it.
    await requestSnapshotSync(env, DID, { now: 3_000_000, checked: true, retryRefused: true });
    await drain(fixed.deps, 3_000_000);
    expect(fixed.records.has(refused)).toBe(true);
    expect((await snapshotSpaceStatus(env, SESSION)).refused).toBe(0);
  });

  it('keeps a body the PDS won’t take as a blob on Skyreader, and finishes', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await capture('3laaaaaaaaaa2', '<p>a</p>', 1);
    const pds = fakePds({ refuseUpload: true });
    await pass(pds.deps);
    expect(pds.records.size).toBe(0);
    expect((await snapshotSpaceStatus(env, SESSION)).run!.finishedAt).not.toBeNull();
  });

  it('paces to the upload budget: a big pass spans several hops', async () => {
    for (let i = 0; i < 30; i++) {
      const rkey = `3lbbbbbbbbb${'abcdefghijklmnopqrstuvwxyz234567'[i]}2`;
      await save(rkey, 1000 + i);
      await capture(rkey, `<p>${i}</p>`, i);
    }
    const pds = fakePds();
    await requestSnapshotSync(env, DID, { now: 1_000_000, checked: true });
    const end = await drain(pds.deps);
    expect(pds.records.size).toBe(30);
    // 30 uploads is more than one hop's 20: at least one paced wait of about an hour.
    expect(end).toBeGreaterThan(1_000_000 + 30 * 60_000);
  });

  it('pauses on a 429 and carries on after', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await capture('3laaaaaaaaaa2', '<p>a</p>', 1);
    const pds = fakePds();
    let refusals = 1;
    const upload = pds.deps.uploadBlob;
    pds.deps.uploadBlob = async (bytes) => {
      if (refusals-- > 0) throw new SpaceXrpcError('slow down', 'RateLimitExceeded', 429);
      return upload(bytes, 'text/html');
    };
    await pass(pds.deps);
    expect(pds.records.size).toBe(1);
  });

  it('does nothing for a reader whose saves are backed by Semble or Margin', async () => {
    await env.DB.prepare(
      `INSERT INTO user_settings (user_did, backing) VALUES (?, ?)
       ON CONFLICT(user_did) DO UPDATE SET backing = excluded.backing`
    )
      .bind(DID, `semble:at://${DID}/network.cosmik.collection/3lcccccccccc2`)
      .run();
    await save('3laaaaaaaaaa2', 1000);
    await capture('3laaaaaaaaaa2', '<p>a</p>', 1);
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.records.size).toBe(0);
    expect((await snapshotSpaceStatus(env, SESSION)).run!.lastError).toBe('backed');
  });

  it('writes again what another app deleted, uploading a blob the PDS dropped', async () => {
    await save('3laaaaaaaaaa2', 1000);
    const a = await capture('3laaaaaaaaaa2', '<p>same</p>', 1);
    const pds = fakePds();
    await pass(pds.deps);
    pds.remove(a);
    expect(pds.blobs.size).toBe(0);
    // A new save with the same bytes, after the old record and its blob went.
    await save('3laaaaaaaaaa3', 2000);
    const b = await capture('3laaaaaaaaaa3', '<p>same</p>', 2);
    await pass(pds.deps, 2_000_000);
    expect([...pds.records.keys()].sort()).toEqual([a, b].sort());
    expect(pds.calls.upload).toBe(2);
    expect((await snapshotSpaceStatus(env, SESSION)).stored).toBe(2);
  });

  it('a blob the PDS no longer has is uploaded again, not refused for good', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await save('3laaaaaaaaaa3', 2000);
    await capture('3laaaaaaaaaa2', '<p>same</p>', 1);
    const pds = fakePds();
    await pass(pds.deps);
    // Gone from the PDS without Skyreader knowing (state still names the blob).
    pds.blobs.clear();
    const b = await capture('3laaaaaaaaaa3', '<p>same</p>', 2);
    await requestSnapshotSync(env, DID, { now: 2_000_000, checked: true });
    // Skip the first hop's look at the space, to reach the reuse path.
    await env.DB.prepare('UPDATE spaces_snapshot_runs SET seq = 1 WHERE user_did = ?')
      .bind(DID)
      .run();
    sent = sent.map((m) => ({ ...m, body: { ...m.body, seq: 1 } }));
    await drain(pds.deps, 2_000_000);
    expect(pds.records.has(b)).toBe(true);
  });

  it('bounds a hop whose puts are all refused', async () => {
    for (let i = 0; i < 80; i++) {
      const rkey = `3lddddddddd${'abcdefghijklmnopqrstuvwxyz234567'[i % 32]}${'234567'[Math.floor(i / 32)]}`;
      await save(rkey, 1000 + i);
      await capture(rkey, '<p>stub</p>', i);
    }
    const pds = fakePds();
    let puts = 0;
    pds.deps.client.putRecord = async () => {
      puts++;
      throw new SpaceXrpcError('bad record', 'InvalidRecord', 400);
    };
    await requestSnapshotSync(env, DID, { now: 1_000_000, checked: true });
    const first = sent.shift()!;
    await runSnapshotSync(env, first.body, 1_000_000, pds.deps);
    // 150 points a hop at 3 a put: at most 50 tries, not all 80.
    expect(puts).toBeLessThanOrEqual(50);
  });

  it('a device’s periodic ask never restarts a pass that stalled', async () => {
    await requestSnapshotSync(env, DID, { now: 1_000_000, checked: true });
    await env.DB.prepare('UPDATE spaces_snapshot_runs SET stalled = 1 WHERE user_did = ?')
      .bind(DID)
      .run();
    sent = [];
    const asked = await requestSnapshotSync(env, DID, {
      now: 1_000_000 + 2 * 60 * 60_000,
      ifOlderThanMs: 30 * 60_000,
      checked: true,
    });
    expect(asked.started).toBe(false);
    expect(sent).toEqual([]);
  });

  it('a capture before the pass has begun asks for nothing more', async () => {
    await requestSnapshotSync(env, DID, { now: 1_000_000, delaySeconds: 120, checked: true });
    await requestSnapshotSync(env, DID, { now: 1_010_000, checked: true });
    const run = await env.DB.prepare('SELECT dirty FROM spaces_snapshot_runs WHERE user_did = ?')
      .bind(DID)
      .first<{ dirty: number }>();
    expect(run!.dirty).toBe(0);
  });

  it('starts no pass for a reader with no session that may keep article text', async () => {
    expect((await requestSnapshotSync(env, DID, { now: 1 })).started).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('PDFs and EPUBs', () => {
  const FILE_SESSION = { did: DID, grantedScopes: baseScopes({}).join(' ') };

  it('wants every kept original, uploads too, newest first, within the limit and the cap', async () => {
    await save('3laaaaaaaaaa2', 3000);
    await save('3laaaaaaaaaa3', 2000, { source: 'upload' });
    await save('3laaaaaaaaaa4', 1000);
    await save('3laaaaaaaaaa5', 500);
    await keepFile('3laaaaaaaaaa2', 'a'.repeat(40));
    await keepFile('3laaaaaaaaaa3', 'b'.repeat(40), { mime: 'application/epub+zip' });
    await keepFile('3laaaaaaaaaa4', 'c'.repeat(300));
    await keepFile('3laaaaaaaaaa5', 'd'.repeat(40));
    const set = await wantedFiles(env, DID, 100, 90);
    expect(set.want.map((w) => w.rkey)).toEqual(['3laaaaaaaaaa2', '3laaaaaaaaaa3']);
    expect(set.tooLarge).toBe(1);
    expect(set.overCap).toBe(1);
  });

  it('on by default; turned off writes nothing, on writes the file, off deletes it', async () => {
    await save('3laaaaaaaaaa2', 1_700_000_000_000);
    await keepFile('3laaaaaaaaaa2', '%PDF-1.7 hello');
    await save('3laaaaaaaaaa3', 1_700_000_000_000, { source: 'upload' });
    await env.DB.prepare('UPDATE saved_articles SET url = ? WHERE user_did = ? AND rkey = ?')
      .bind('', DID, '3laaaaaaaaaa3')
      .run();
    await keepFile('3laaaaaaaaaa3', 'PK book', {
      mime: 'application/epub+zip',
      filename: 'book.epub',
    });
    expect((await snapshotSpaceStatus(env, FILE_SESSION)).files.enabled).toBe(true);
    await setSpaceFiles(env, DID, false);
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.files.size).toBe(0);
    expect((await snapshotSpaceStatus(env, FILE_SESSION)).files).toMatchObject({
      enabled: false,
      total: 2,
      stored: 0,
      wantedBytes: 21,
      scopeGranted: true,
    });

    await setSpaceFiles(env, DID, true);
    await pass(pds.deps, 2_000_000);
    expect(pds.files.get('3laaaaaaaaaa2')).toMatchObject({
      $type: FILES,
      save: '3laaaaaaaaaa2',
      title: 't',
      url: 'https://a.test/3laaaaaaaaaa2',
      filename: 'paper.pdf',
      savedAt: '2023-11-14T22:13:20.000Z',
      size: 14,
      body: { $type: 'blob', mimeType: 'application/pdf', size: 14 },
    });
    // An upload has no address, so its record carries none.
    const upload = pds.files.get('3laaaaaaaaaa3')!;
    expect(upload).toMatchObject({
      filename: 'book.epub',
      body: { mimeType: 'application/epub+zip' },
    });
    expect(upload.url).toBeUndefined();
    expect((await snapshotSpaceStatus(env, FILE_SESSION)).files).toMatchObject({
      enabled: true,
      total: 2,
      stored: 2,
      bytes: 21,
    });

    await setSpaceFiles(env, DID, false);
    await pass(pds.deps, 3_000_000);
    expect(pds.files.size).toBe(0);
    expect(pds.blobs.size).toBe(0);
    expect((await snapshotSpaceStatus(env, FILE_SESSION)).files.bytes).toBe(0);
  });

  it('leaves files alone when the session may not write them', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await keepFile('3laaaaaaaaaa2', '%PDF-1.7 hello');
    await setSpaceFiles(env, DID, true);
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.files.size).toBe(1);
    // A pass on a session from before files neither adds nor deletes them.
    await setSpaceFiles(env, DID, false);
    await pass({ ...pds.deps, mayKeepFiles: false }, 2_000_000);
    expect(pds.files.size).toBe(1);
    expect(pds.calls.delete).toBe(0);
  });

  it('a file and a capture with the same rkey are two records', async () => {
    await save('3laaaaaaaaaa2', 1000);
    await keepFile('3laaaaaaaaaa2', '%PDF-1.7 hello');
    await env.DB.prepare(
      `INSERT INTO saved_snapshots
         (user_did, rkey, save_rkey, captured_at, url, content_type, sha256, size, r2_key, method)
       VALUES (?, '3laaaaaaaaaa2', '3laaaaaaaaaa2', 1, 'https://a.test', 'text/html', ?, 3, 'x/same', 'upload')`
    )
      .bind(DID, await sha256Hex(new TextEncoder().encode('<p>')))
      .run();
    await env.SAVED_FILES.put('x/same', '<p>');
    await setSpaceFiles(env, DID, true);
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.records.has('3laaaaaaaaaa2')).toBe(true);
    expect(pds.files.has('3laaaaaaaaaa2')).toBe(true);
  });
});

describe('saves from before snapshots', () => {
  const hold = (rkey: string, content: string) =>
    env.DB.prepare('UPDATE saved_articles SET content = ? WHERE user_did = ? AND rkey = ?')
      .bind(content, DID, rkey)
      .run();

  it('gives each a snapshot of the text it holds, and sends it', async () => {
    await save('old', 1000);
    await hold('old', '<p>held</p>');
    await save('had', 2000);
    await hold('had', '<p>now</p>');
    const had = await capture('had', '<p>then</p>', 2000);
    // Nothing to keep: no text yet, blank, or the note a failed fetch leaves.
    await save('none', 3000);
    await save('blank', 4000);
    await hold('blank', ' \n');
    await save('failed', 5000);
    await hold('failed', '<p data-skyreader-note="fetch-failed">No text.</p>');

    const pds = fakePds();
    const before = Date.now();
    await pass(pds.deps);
    const bySave = [...pds.records.entries()].map(([rkey, r]) => ({ rkey, ...r })) as {
      rkey: string;
      save: string;
      method: string;
      capturedAt: string;
    }[];
    expect(bySave.map((r) => r.save).sort()).toEqual(['had', 'old']);
    expect(bySave.find((r) => r.save === 'had')!.rkey).toBe(had);
    const old = bySave.find((r) => r.save === 'old')!;
    expect(old.method).toBe('backfill');
    // Dated when it was copied, not when it was saved.
    expect(Date.parse(old.capturedAt)).toBeGreaterThanOrEqual(before);

    // Nothing left to do the next time, and no pass asked for by the backfill.
    expect(sent).toEqual([]);
    await pass(pds.deps, 9_000_000);
    expect(pds.calls.put).toBe(2);
  });

  it('works through more than a hop makes', async () => {
    for (let i = 0; i < 60; i++) {
      await save(`old${i}`, 1000 + i);
      await hold(`old${i}`, `<p>${i}</p>`);
    }
    const pds = fakePds();
    await pass(pds.deps);
    expect(pds.records.size).toBe(60);
  });

  it('leaves a save still making its own capture, and an imported book', async () => {
    await save('fresh', Date.now());
    await hold('fresh', '<p>fresh</p>');
    await save('book', 1000);
    await hold('book', '<blockquote>a highlight</blockquote>');
    await env.DB.prepare(
      "UPDATE saved_articles SET content_type = 'book' WHERE user_did = ? AND rkey = 'book'"
    )
      .bind(DID)
      .run();
    expect(await backfillSnapshots(env, DID, 25)).toBe(0);
  });

  it('a real capture of the same text takes its place', async () => {
    await save('old', 1000);
    await hold('old', '<p>held</p>');
    expect(await backfillSnapshots(env, DID, 25)).toBe(1);
    const again = { did: DID, saveRkey: 'old', url: 'https://a.test/old', body: '<p>held</p>' };
    const real = await captureSnapshot(env, { ...again, method: 'live-dom' });
    expect(real?.method).toBe('live-dom');
    expect((await listSnapshots(env, DID, 'old')).map((s) => s.rkey)).toEqual([real!.rkey]);
    expect(await env.SAVED_FILES.get(real!.r2_key)).not.toBeNull();
    // A second one is no news.
    expect(await captureSnapshot(env, { ...again, method: 'live-dom' })).toBeNull();
  });

  it('in a full space, gets only the room other captures leave', async () => {
    await save('old', 1000);
    await hold('old', '<p>0123456789</p>'); // 17 bytes
    const pds = fakePds();
    await pass(pds.deps);
    const [old] = [...pds.records.keys()];
    const wanted = async (cap: number) =>
      (await wantedSnapshots(env, DID, 1000, cap)).want.map((w) => w.rkey);
    // Its own save's newer capture comes first.
    const newer = await capture('old', '<p>9876543210</p>', Date.now() + 1000);
    expect(await wanted(20)).toEqual([newer]);
    await env.DB.prepare('DELETE FROM saved_snapshots WHERE rkey = ?').bind(newer).run();
    // So does another save's.
    await save('new', 2000);
    const fresh = await capture('new', '<p>abcdefghij</p>', 2000);
    expect(await wanted(20)).toEqual([fresh]);
    // One that doesn't fit anyway costs it nothing.
    await capture('new', `<p>${'x'.repeat(100)}</p>`, 3000);
    expect(await wanted(40)).toEqual([fresh, old]);
  });
});
