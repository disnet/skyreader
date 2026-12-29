import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../src/index';
import { listSavedTrash } from '../src/services/saved-trash';
import * as write from '../src/services/backing/write';
import * as read from '../src/services/backing/read';
import * as sync from '../src/services/backing/sync';
import { applyHighlightList, type HighlightData } from '../src/services/highlight-store';
import { GRANULAR_SCOPES, SAVED_SPACE_SCOPE, SEMBLE_SCOPES } from '../src/config/scopes';

// Route-level coverage for /api/saved/backing (enable/disable/exportBatch) and the
// backing-aware branches of POST/DELETE /api/saved. The pure service logic is
// covered in backing-{enable,sync,write}.spec; these pin the HTTP contract: scope
// gating, validation, and which branch each request takes.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const DID = 'did:plc:savedbacking';
const SESSION = 'sess-saved-backing';
const COLLECTION = `at://${DID}/network.cosmik.collection/col1`;
// Granular saves scopes + the Semble integration scopes (enable requires both halves).
const FULL_SCOPES = `${GRANULAR_SCOPES} ${SEMBLE_SCOPES.join(' ')}`;

async function setupUser(grantedScopes: string) {
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'sb.bsky.social', 'https://pds.test', 'free', unixepoch())
     ON CONFLICT(did) DO NOTHING`
  )
    .bind(DID)
    .run();
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
     VALUES (?, ?, 'sb.bsky.social', 'https://pds.test', 'tok', 'rtok', ?, ?, ?)`
  )
    .bind(SESSION, DID, JSON.stringify({ kty: 'EC' }), Date.now() + 3_600_000, grantedScopes)
    .run();
}

async function reset(grantedScopes = FULL_SCOPES) {
  // Delete child rows before users (FK order).
  await env.DB.prepare('DELETE FROM saved_articles WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM backed_collection_members WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM backed_unsave_tombstones WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM user_settings WHERE user_did = ?').bind(DID).run();
  await env.DB.prepare('DELETE FROM users WHERE did = ?').bind(DID).run();
  await setupUser(grantedScopes);
}

function post(path: string, body: unknown, method = 'POST') {
  return new IncomingRequest(`http://localhost${path}`, {
    method,
    headers: {
      Cookie: `session_id=${SESSION}`,
      Origin: env.FRONTEND_URL,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function call(req: Request): Promise<{ status: number; body: any }> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function setBackingRow(value: string) {
  await env.DB.prepare(
    `INSERT INTO user_settings (user_did, backing) VALUES (?, ?)
     ON CONFLICT(user_did) DO UPDATE SET backing = excluded.backing`
  )
    .bind(DID, value)
    .run();
}

describe('POST /api/saved/backing — enable validation + scope gating', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('rejects enable with a 403 scope_upgrade_required when integration scopes are missing', async () => {
    await reset(GRANULAR_SCOPES); // saves scopes only, no Semble repo scopes
    const { status, body } = await call(
      post('/api/saved/backing', { action: 'enable', provider: 'semble' })
    );
    expect(status).toBe(403);
    expect(body.error).toBe('scope_upgrade_required');
    expect(body.integration).toBe('semble');
  });

  it('rejects an unknown provider with 400', async () => {
    const { status } = await call(
      post('/api/saved/backing', { action: 'enable', provider: 'notreal' })
    );
    expect(status).toBe(400);
  });

  it('rejects a non-at:// collectionUri with 400', async () => {
    const { status, body } = await call(
      post('/api/saved/backing', {
        action: 'enable',
        provider: 'semble',
        collectionUri: 'https://not-an-at-uri',
      })
    );
    expect(status).toBe(400);
    expect(body.error).toMatch(/at:\/\//);
  });

  it('enables backing against a given collection and persists the setting', async () => {
    // Empty, complete snapshot so the backfill poll is a clean no-op (no network).
    vi.spyOn(read, 'snapshotBackedCollection').mockResolvedValue({
      complete: true,
      members: [],
      skipped: [],
      typeMix: {},
      listed: [],
      listingComplete: true,
    });
    const { status, body } = await call(
      post('/api/saved/backing', {
        action: 'enable',
        provider: 'semble',
        collectionUri: COLLECTION,
      })
    );
    expect(status).toBe(200);
    expect(body.backing).toEqual({ provider: 'semble', collectionUri: COLLECTION });
    const row = await env.DB.prepare('SELECT backing FROM user_settings WHERE user_did = ?')
      .bind(DID)
      .first<{ backing: string }>();
    expect(row?.backing).toBe(`semble:${COLLECTION}`);
  });

  it('rejects an unknown action with 400', async () => {
    const { status } = await call(post('/api/saved/backing', { action: 'frobnicate' }));
    expect(status).toBe(400);
  });
});

describe('POST /api/saved/backing — disable + exportBatch', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('disable reverts to skyreader and clears the local snapshot', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/x', 'https://a.test/x', 'semble', 'at://card/1', 'at://link/1')`
    )
      .bind(DID, COLLECTION)
      .run();

    const { status, body } = await call(post('/api/saved/backing', { action: 'disable' }));
    expect(status).toBe(200);
    expect(body.backing).toEqual({ provider: 'skyreader' });
    const mem = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM backed_collection_members WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ n: number }>();
    expect(mem?.n).toBe(0);
  });

  it('disable gives backed saves a record of their own and starts the private backup', async () => {
    await reset(`${FULL_SCOPES} ${SAVED_SPACE_SCOPE}`);
    await setBackingRow(`semble:${COLLECTION}`);
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at)
       VALUES (?, 'rkbacked', 'https://a.test/backed', 'url', 100, 100)`
    )
      .bind(DID)
      .run();
    const sendBatch = vi.spyOn(env.JOBS, 'sendBatch').mockResolvedValue();

    const { status } = await call(post('/api/saved/backing', { action: 'disable' }));
    expect(status).toBe(200);
    const row = await env.DB.prepare(
      'SELECT record_uri FROM saved_articles WHERE user_did = ? AND rkey = ?'
    )
      .bind(DID, 'rkbacked')
      .first<{ record_uri: string | null }>();
    expect(row?.record_uri).toBe(`at://${DID}/app.skyreader.feed.saved/rkbacked`);
    const types = sendBatch.mock.calls.flatMap(([messages]) =>
      [...messages].map((m) => (m.body as { type: string }).type)
    );
    expect(types).toContain('spaces.backfill');
    await env.DB.prepare('DELETE FROM spaces_backfill_runs WHERE user_did = ?').bind(DID).run();
  });

  it('unlinking through settings does the same, and a backed row written late joins the next pass', async () => {
    await reset(`${FULL_SCOPES} ${SAVED_SPACE_SCOPE}`);
    await setBackingRow(`semble:${COLLECTION}`);
    const insert = (rkey: string) =>
      env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at)
         VALUES (?, ?, ?, 'url', 100, 100)`
      )
        .bind(DID, rkey, `https://a.test/${rkey}`)
        .run();
    await insert('rkset');
    const sendBatch = vi.spyOn(env.JOBS, 'sendBatch').mockResolvedValue();
    const res = await call(post('/api/settings', { backing: { provider: 'skyreader' } }, 'PUT'));
    expect(res.status).toBe(200);
    // A backed write that read the settings before the unlink lands after it.
    await insert('rklate');
    const { startSpacesBackfill } = await import('../src/services/spaces/backfill');
    await startSpacesBackfill(env, DID, Date.now(), { restart: true });

    const rows = await env.DB.prepare(
      'SELECT rkey, record_uri FROM saved_articles WHERE user_did = ? ORDER BY rkey'
    )
      .bind(DID)
      .all<{ rkey: string; record_uri: string | null }>();
    expect(rows.results.map((r) => r.record_uri)).toEqual([
      `at://${DID}/app.skyreader.feed.saved/rklate`,
      `at://${DID}/app.skyreader.feed.saved/rkset`,
    ]);
    expect(sendBatch).toHaveBeenCalled();
    await env.DB.prepare('DELETE FROM spaces_backfill_runs WHERE user_did = ?').bind(DID).run();
  });

  it('exportBatch returns 409 when backing is not enabled', async () => {
    const { status, body } = await call(
      post('/api/saved/backing', { action: 'exportBatch', offset: 0, limit: 25 })
    );
    expect(status).toBe(409);
    expect(body.error).toMatch(/not enabled/i);
  });

  it('exportBatch clamps an over-max limit, advances by scanned, and reports total', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    // 3 native saves to export; createMember is mocked so no real PDS writes.
    let n = 0;
    const createMember = vi.spyOn(write, 'createMember').mockImplementation(async () => {
      n++;
      return {
        itemUri: `at://${DID}/network.cosmik.card/c${n}`,
        linkUri: `at://${DID}/network.cosmik.collectionLink/l${n}`,
      };
    });
    for (const [rkey, url] of [
      ['rk1', 'https://a.test/1'],
      ['rk2', 'https://b.test/2'],
      ['rk3', 'https://c.test/3'],
    ]) {
      await env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at)
         VALUES (?, ?, ?, 'url', 100, 100)`
      )
        .bind(DID, rkey, url)
        .run();
    }

    const { status, body } = await call(
      post('/api/saved/backing', { action: 'exportBatch', offset: 0, limit: 9999 })
    );
    expect(status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.scanned).toBe(3); // clamped to MAX_LIMIT (50) ≥ 3, so all scanned
    expect(body.exported).toBe(3);
    expect(createMember).toHaveBeenCalledTimes(3);
  });
});

describe('POST /api/saved — backed save routing', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('routes to the backed path: creates a member, writes a NULL-record_uri enrichment row', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    const createMember = vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: `at://${DID}/network.cosmik.card/c1`,
      linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
    });

    const { status, body } = await call(
      post('/api/saved', {
        url: 'https://a.test/post',
        rkey: '3kabcde123456',
        source: 'url',
        title: 'Post',
      })
    );
    expect(status).toBe(200);
    expect(createMember).toHaveBeenCalledTimes(1);
    expect(body.uri).toBe(`at://${DID}/network.cosmik.card/c1`); // foreign item uri surfaced

    const member = await env.DB.prepare(
      'SELECT external_item_uri FROM backed_collection_members WHERE user_did = ? AND url_normalized = ?'
    )
      .bind(DID, 'https://a.test/post')
      .first<{ external_item_uri: string }>();
    expect(member?.external_item_uri).toBe(`at://${DID}/network.cosmik.card/c1`);

    const enrich = await env.DB.prepare(
      'SELECT record_uri, url_normalized FROM saved_articles WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ record_uri: string | null; url_normalized: string }>();
    expect(enrich?.record_uri).toBeNull(); // backed save has no app.skyreader.feed.saved export
    expect(enrich?.url_normalized).toBe('https://a.test/post');
  });

  it('keeps where a backed save came from on the private row, never on the card', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    const createMember = vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: `at://${DID}/network.cosmik.card/c1`,
      linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
    });
    const { status, body } = await call(
      post('/api/saved', {
        url: 'https://a.test/cited',
        rkey: '3kabcde123457',
        source: 'url',
        savedFromUrl: 'https://essay.test/source',
        savedFromTitle: 'Source',
      })
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({
      savedFromUrl: 'https://essay.test/source',
      savedFromTitle: 'Source',
    });
    expect(JSON.stringify(createMember.mock.calls)).not.toContain('essay.test');
    const row = await env.DB.prepare(
      'SELECT saved_from_url, saved_from_title FROM saved_articles WHERE user_did = ?'
    )
      .bind(DID)
      .first();
    expect(row).toEqual({
      saved_from_url: 'https://essay.test/source',
      saved_from_title: 'Source',
    });
  });

  it('a later backed save of the same page keeps where it was first saved from', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: `at://${DID}/network.cosmik.card/c1`,
      linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
    });
    const save = (rkey: string, url: string, from?: string) =>
      call(
        post('/api/saved', {
          url,
          rkey,
          source: 'url',
          ...(from ? { savedFromUrl: from, savedFromTitle: from.slice(-1) } : {}),
        })
      );
    expect((await save('3kabcde123458', 'https://a.test/p')).status).toBe(200);
    // A source arrives with a later save: the row had none, so it takes it.
    const second = await save(
      '3kabcde123459',
      'https://a.test/p?utm_source=x',
      'https://src.test/A'
    );
    expect(second.body).toMatchObject({ savedFromUrl: 'https://src.test/A', savedFromTitle: 'A' });
    // Another article's save of it doesn't move it out of A's trail.
    const third = await save('3kabcde123460', 'https://a.test/p/', 'https://src.test/B');
    expect(third.body).toMatchObject({ savedFromUrl: 'https://src.test/A', savedFromTitle: 'A' });
    const row = await env.DB.prepare(
      'SELECT saved_from_url, saved_from_title FROM saved_articles WHERE user_did = ?'
    )
      .bind(DID)
      .first();
    expect(row).toEqual({ saved_from_url: 'https://src.test/A', saved_from_title: 'A' });
  });

  it('saving a page again keeps its collections, watch and kept file', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: `at://${DID}/network.cosmik.card/c1`,
      linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
    });
    const save = (rkey: string, url: string) =>
      call(post('/api/saved', { url, rkey, source: 'url' }));
    const first = '3kabcde123461';
    const again = '3kabcde123462';
    expect((await save(first, 'https://a.test/kept')).status).toBe(200);
    expect((await save('3kabcde123463', 'https://a.test/other')).status).toBe(200);
    const run = (sql: string, ...binds: unknown[]) =>
      env.DB.prepare(sql)
        .bind(DID, ...binds)
        .run();
    for (const table of [
      'shelf_collection_items',
      'shelf_collections',
      'save_watches',
      'saved_files',
    ]) {
      await run(`DELETE FROM ${table} WHERE user_did = ?`);
    }
    for (const id of ['c1', 'c2']) {
      await run(
        `INSERT INTO shelf_collections (user_did, id, name, created_at, updated_at) VALUES (?, ?, 'x', 1, 1)`,
        id
      );
    }
    const file = (id: string, rkey: string, position: number) =>
      run(
        `INSERT INTO shelf_collection_items (user_did, collection_id, saved_rkey, position, added_at) VALUES (?, ?, ?, ?, 7)`,
        id,
        rkey,
        position
      );
    await file('c1', first, 0);
    await file('c1', '3kabcde123463', 1);
    // Filed under the new rkey already, by a device that didn't wait.
    await file('c2', first, 0);
    await file('c2', again, 1);
    await run(
      `INSERT INTO save_watches (user_did, rkey, url_key, created_at) VALUES (?, ?, 'u', 1)`,
      first
    );
    await run(
      `INSERT INTO saved_files (user_did, rkey, r2_key, mime_type, size, sha256, created_at)
       VALUES (?, ?, 'k', 'application/pdf', 1, 'h', 1)`,
      first
    );

    const kept = async () => {
      const members = await env.DB.prepare(
        `SELECT collection_id, saved_rkey FROM shelf_collection_items
          WHERE user_did = ? ORDER BY collection_id, position`
      )
        .bind(DID)
        .all<{ collection_id: string; saved_rkey: string }>();
      const rkeys = await env.DB.prepare(
        `SELECT rkey FROM save_watches WHERE user_did = ?1
         UNION ALL SELECT rkey FROM saved_files WHERE user_did = ?1`
      )
        .bind(DID)
        .all<{ rkey: string }>();
      return {
        members: members.results.map((m) => `${m.collection_id} ${m.saved_rkey}`),
        rkeys: rkeys.results.map((r) => r.rkey),
      };
    };
    const moved = {
      members: [`c1 ${again}`, 'c1 3kabcde123463', `c2 ${again}`],
      rkeys: [again, again],
    };
    expect((await save(again, 'https://a.test/kept?utm_source=x')).status).toBe(200);
    expect(await kept()).toEqual(moved);
    // The same save sent twice moves nothing.
    expect((await save(again, 'https://a.test/kept?utm_source=y')).status).toBe(200);
    expect(await kept()).toEqual(moved);
  });

  describe('saving a page again keeps its tags and highlights', () => {
    const CARD = `at://${DID}/network.cosmik.card/c1`;
    const FIRST = '3kabcde123471';
    const AGAIN = '3kabcde123472';
    const NATIVE_URI = `at://${DID}/app.skyreader.feed.saved/${FIRST}`;

    beforeEach(async () => {
      await setBackingRow(`semble:${COLLECTION}`);
      vi.spyOn(write, 'createMember').mockResolvedValue({
        itemUri: CARD,
        linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
      });
      for (const table of ['item_labels_cache', 'highlights']) {
        await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
      }
    });

    const saved = (recordUri: string | null, guid: string | null) =>
      env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, record_uri, url, url_normalized, item_guid, saved_at)
         VALUES (?, ?, ?, 'https://a.test/p', 'https://a.test/p', ?, 1)`
      )
        .bind(DID, FIRST, recordUri, guid)
        .run();
    const label = (key: string, name: string, props: unknown, at = 1000) =>
      env.DB.prepare(
        `INSERT INTO item_labels_cache
           (user_did, item_key, item_type, label, props, created_at, updated_at, client_updated_at)
         VALUES (?, ?, 'saved', ?, ?, 1, 1, ?)`
      )
        .bind(DID, key, name, JSON.stringify(props), at)
        .run();
    const again = async (extra = {}) => {
      const { status } = await call(
        post('/api/saved', {
          url: 'https://a.test/p?utm_source=x',
          rkey: AGAIN,
          source: 'url',
          ...extra,
        })
      );
      expect(status).toBe(200);
    };
    /** `key label` → props, of what's live. */
    const labels = async () => {
      const { results } = await env.DB.prepare(
        `SELECT item_key, label, props FROM item_labels_cache
          WHERE user_did = ? AND deleted_at IS NULL`
      )
        .bind(DID)
        .all<{ item_key: string; label: string; props: string }>();
      return Object.fromEntries(
        results.map((r) => [`${r.item_key} ${r.label}`, JSON.parse(r.props)])
      );
    };
    const highlight = (id: string) => ({ id, selector: { exact: id } });

    it('made before the library was linked', async () => {
      await saved(NATIVE_URI, null);
      await label(NATIVE_URI, 'tagged', { tags: ['t'] });
      await label(NATIVE_URI, 'readings', { readings: [{ startedAt: 1 }] });
      await label(NATIVE_URI, 'archived', { archivedAt: 1 });
      await label(NATIVE_URI, 'highlights', { highlights: [highlight('h')] });
      await again({ source: 'feed', fromFeed: true, itemGuid: 'guid' });
      expect(await labels()).toEqual({
        [`${CARD} tagged`]: { tags: ['t'] },
        'guid readings': { readings: [{ startedAt: 1 }] },
        // Saved again, it's back in the Queue.
        [`${NATIVE_URI} archived`]: { archivedAt: 1 },
        'guid highlights': { highlights: [highlight('h')] },
      });
    });

    it('filed under its rkey, unless the new name has newer', async () => {
      await saved(null, null);
      await label(FIRST, 'tagged', { tags: ['old'] }, 1);
      await label(`saved:${FIRST}`, 'pdfPlace', { page: 4 }, 1);
      await label(CARD, 'tagged', { tags: ['new'] }, 2);
      await label(FIRST, 'highlights', { highlights: [highlight('a')] }, 1);
      await label(CARD, 'highlights', { highlights: [highlight('b')] }, 2);
      await again();
      const after = {
        [`${CARD} tagged`]: { tags: ['new'] },
        [`${CARD} pdfPlace`]: { page: 4 },
        [`${CARD} highlights`]: { highlights: [highlight('b'), highlight('a')] },
      };
      expect(await labels()).toEqual(after);
      await again({ url: 'https://a.test/p?utm_source=y' });
      expect(await labels()).toEqual(after);
    });

    it('adds its readings up', async () => {
      await saved(NATIVE_URI, null);
      await label(NATIVE_URI, 'readings', { readings: [{ startedAt: 1 }] }, 1);
      await label(FIRST, 'readings', { readings: [{ startedAt: 2 }] }, 2);
      await label('guid', 'readings', { readings: [{ startedAt: 3 }] }, 3);
      await again({ source: 'feed', fromFeed: true, itemGuid: 'guid' });
      const { 'guid readings': readings, ...rest } = await labels();
      expect(rest).toEqual({});
      expect(readings.readings.map((r: { startedAt: number }) => r.startedAt).sort()).toEqual([
        1, 2, 3,
      ]);
    });

    it('leaves a removed tag removed', async () => {
      await saved(NATIVE_URI, null);
      await label(FIRST, 'tagged', { tags: ['t'] }, 1);
      await label(NATIVE_URI, 'tagged', { tags: ['t'] }, 2);
      await env.DB.prepare(
        `UPDATE item_labels_cache SET deleted_at = 2 WHERE user_did = ? AND item_key = ?`
      )
        .bind(DID, NATIVE_URI)
        .run();
      await again();
      expect(await labels()).toEqual({});
    });

    it('still takes highlights an older app sends late', async () => {
      await saved(NATIVE_URI, 'guid');
      await label(NATIVE_URI, 'highlights', { highlights: [highlight('a')] }, 1000);
      await label('guid', 'highlights', { highlights: [highlight('b')] }, 1000);
      await again();
      await applyHighlightList(env, DID, {
        itemKey: 'guid',
        itemType: 'saved',
        highlights: [highlight('a'), highlight('b'), highlight('c')] as HighlightData[],
        at: 2000,
      });
      const { 'guid highlights': list } = await labels();
      expect(list.highlights.map((h: { id: string }) => h.id).sort()).toEqual(['a', 'b', 'c']);
    });

    it('leaves another feed its own item', async () => {
      await saved(null, 'g1');
      await label('g1', 'tagged', { tags: ['t'] });
      await label('g1', 'highlights', { highlights: [highlight('h')] });
      const before = await labels();
      await again({ source: 'feed', fromFeed: true, itemGuid: 'g2' });
      expect(await labels()).toEqual(before);
    });

    it('answers with the guid it kept', async () => {
      await saved(null, 'g1');
      const { body } = await call(
        post('/api/saved', { url: 'https://a.test/p?utm_source=x', rkey: AGAIN, source: 'url' })
      );
      expect(body.itemGuid).toBe('g1');
    });
  });

  it('idempotency: a raw-different but normalize-equal save REUSES existing handles (no second card)', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    // Pre-seed a member keyed on the normalized url, as a prior save / poll would.
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/post', 'https://a.test/post', 'semble', 'at://existing/card', 'at://existing/link')`
    )
      .bind(DID, COLLECTION)
      .run();
    const createMember = vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: 'at://should/not/be/used',
      linkUri: 'at://should/not/be/used',
    });

    // Save the SAME article with a tracking param (raw-different, normalizes the same).
    const { status, body } = await call(
      post('/api/saved', {
        url: 'https://a.test/post?utm_source=newsletter',
        rkey: '3kxyz98765432',
        source: 'url',
      })
    );
    expect(status).toBe(200);
    expect(createMember).not.toHaveBeenCalled(); // reused, no orphan card written
    expect(body.uri).toBe('at://existing/card');
    // membership row keeps the original handles
    const member = await env.DB.prepare(
      'SELECT external_item_uri, external_link_uri FROM backed_collection_members WHERE user_did = ? AND url_normalized = ?'
    )
      .bind(DID, 'https://a.test/post')
      .first<{ external_item_uri: string; external_link_uri: string }>();
    expect(member?.external_item_uri).toBe('at://existing/card');
    expect(member?.external_link_uri).toBe('at://existing/link');
  });

  it('a re-save with no text keeps the stored body and its type', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    vi.spyOn(write, 'createMember').mockResolvedValue({
      itemUri: `at://${DID}/network.cosmik.card/c1`,
      linkUri: `at://${DID}/network.cosmik.collectionLink/l1`,
    });
    // The re-saves carry a tracking param: an exact-URL re-save never reaches the
    // upsert (409, or a content upgrade), but a normalize-equal one does.
    const save = (url: string, extra: Record<string, unknown>) =>
      call(post('/api/saved', { url, rkey: '3kpdfa1234567', source: 'url', ...extra }));
    const resaveUrl = 'https://a.test/paper.pdf?utm_source=newsletter';
    const row = () =>
      env.DB.prepare('SELECT content, content_type FROM saved_articles WHERE user_did = ?')
        .bind(DID)
        .first<{ content: string | null; content_type: string }>();

    expect(
      (await save('https://a.test/paper.pdf', { content: '<p>PDF text</p>', contentType: 'pdf' }))
        .status
    ).toBe(200);
    expect(await row()).toEqual({ content: '<p>PDF text</p>', content_type: 'pdf' });

    // The extraction failed this time: no body, no type. The PDF's text stays,
    // and so does 'pdf' — not the 'webpage' a bare URL save defaults to.
    expect((await save(resaveUrl, {})).status).toBe(200);
    expect(await row()).toEqual({ content: '<p>PDF text</p>', content_type: 'pdf' });

    // A new body brings its own type.
    expect((await save(resaveUrl, { content: '<p>Web page</p>' })).status).toBe(200);
    expect(await row()).toEqual({ content: '<p>Web page</p>', content_type: 'webpage' });
  });
});

describe('DELETE /api/saved — a private library', () => {
  beforeEach(() => reset());

  it.each([
    ['one save', '/api/saved/3kdelete00001'],
    ['by feed item', `/api/saved/by-guid/${encodeURIComponent('guid-1')}`],
  ])('puts %s in the trash, with its captures', async (_, path) => {
    await env.DB.prepare('DELETE FROM saved_trash WHERE user_did = ?').bind(DID).run();
    await env.DB.prepare('DELETE FROM saved_snapshots WHERE user_did = ?').bind(DID).run();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO saved_articles (user_did, rkey, url, item_guid, source, saved_at, created_at)
         VALUES (?, '3kdelete00001', 'https://a.test/x', 'guid-1', 'url', 100, 100)`
      ).bind(DID),
      env.DB.prepare(
        `INSERT INTO saved_snapshots
           (user_did, rkey, save_rkey, captured_at, url, content_type, sha256, size, r2_key, method)
         VALUES (?, '3ksnap0000001', '3kdelete00001', 1, 'https://a.test/x', 'text/html', 'h', 1, 'snap/1', 'save')`
      ).bind(DID),
    ]);
    const { status } = await call(post(path, undefined, 'DELETE'));
    expect(status).toBe(200);
    expect((await listSavedTrash(env, DID)).saves.map((t) => t.rkey)).toEqual(['3kdelete00001']);
    const kept = await env.DB.prepare('SELECT rkey FROM saved_snapshots WHERE user_did = ?')
      .bind(DID)
      .all();
    expect(kept.results).toHaveLength(1);
  });
});

describe('DELETE /api/saved/:rkey — backed unsave branch', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('deletes enrichment, leaves the collection (membership delete + tombstone), fires foreign delete', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    const removeMember = vi.spyOn(write, 'removeMember').mockResolvedValue(undefined);
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, url_normalized, source, saved_at, created_at)
       VALUES (?, '3kdelete00001', 'https://a.test/x', 'https://a.test/x', 'url', 100, 100)`
    )
      .bind(DID)
      .run();
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/x', 'https://a.test/x', 'semble', 'at://card/1', 'at://link/1')`
    )
      .bind(DID, COLLECTION)
      .run();

    const { status } = await call(post('/api/saved/3kdelete00001', undefined, 'DELETE'));
    expect(status).toBe(200);

    const saved = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM saved_articles WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ n: number }>();
    expect(saved?.n).toBe(0); // enrichment row deleted
    const mem = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM backed_collection_members WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ n: number }>();
    expect(mem?.n).toBe(0); // left the collection
    const tomb = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM backed_unsave_tombstones WHERE user_did = ? AND url_normalized = ?'
    )
      .bind(DID, 'https://a.test/x')
      .first<{ n: number }>();
    expect(tomb?.n).toBe(1); // resurrection guard written
    expect(removeMember).toHaveBeenCalledWith(expect.anything(), 'semble', {
      linkUri: 'at://link/1',
    });
  });
});

describe('GET /api/saved — backed list path', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('serves membership ⋈ enrichment when backing is on, and tolerates a failed poll', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    // Poll fails (incomplete) — the GET must still serve the last good membership.
    vi.spyOn(read, 'snapshotBackedCollection').mockResolvedValue({
      complete: false,
      members: [],
      skipped: [],
      typeMix: {},
      listed: [],
      listingComplete: false,
    });
    vi.spyOn(sync, 'extractMissingBackedContent').mockResolvedValue(0);
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, url_normalized, title, content, source, saved_at, created_at)
       VALUES (?, '3klist0000001', 'https://a.test/x', 'https://a.test/x', 'A', 'BODY', 'url', 200, 200)`
    )
      .bind(DID)
      .run();
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/x', 'https://a.test/x', 'semble', 'at://card/1', 'at://link/1')`
    )
      .bind(DID, COLLECTION)
      .run();

    const req = new IncomingRequest('http://localhost/api/saved', {
      method: 'GET',
      headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
    });
    const { status, body } = await call(req);
    expect(status).toBe(200);
    expect(body.articles).toHaveLength(1);
    // The list is metadata-only now — the body is hydrated separately via
    // /api/saved/bodies, so it must NOT ride along in the snapshot.
    expect(body.articles[0]).toMatchObject({ title: 'A' });
    expect('content' in body.articles[0]).toBe(false);
    // Nothing has ever snapshotted successfully, so this membership is unverified:
    // `full` would tell the client to replace its cache with it.
    expect(body.full).toBe(false);
  });

  it('forces past the poll gate — and withholds `full` — until a snapshot lands', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    // An enable-time poll just failed: the gate timestamp is fresh, but no
    // snapshot has ever completed. An unforced poll here would no-op.
    await env.DB.prepare(
      `UPDATE user_settings SET last_backing_poll = ?, last_successful_backing_poll = NULL WHERE user_did = ?`
    )
      .bind(Date.now(), DID)
      .run();
    const snapshot = vi.spyOn(read, 'snapshotBackedCollection').mockResolvedValue({
      complete: false,
      members: [],
      skipped: [],
      typeMix: {},
      listed: [],
      listingComplete: false,
    });
    vi.spyOn(sync, 'extractMissingBackedContent').mockResolvedValue(0);

    const get = () =>
      new IncomingRequest('http://localhost/api/saved', {
        method: 'GET',
        headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
      });

    const failed = await call(get());
    expect(failed.status).toBe(200);
    // Forced: the gate did not swallow the poll.
    expect(snapshot).toHaveBeenCalledTimes(1);
    // Still unverified, so the empty list must not be applied as a replace.
    expect(failed.body).toMatchObject({ articles: [], full: false });

    // Next open, the provider answers: the snapshot lands and `full` is honest.
    snapshot.mockResolvedValue({
      complete: true,
      members: [
        {
          url: 'https://a.test/x',
          urlNormalized: 'https://a.test/x',
          itemUri: 'at://card/1',
          linkUri: 'at://link/1',
          itemType: 'network.cosmik.card',
          title: 'A',
        },
      ],
      skipped: [],
      typeMix: {},
    });
    const landed = await call(get());
    expect(landed.status).toBe(200);
    expect(landed.body.full).toBe(true);
    expect(landed.body.articles).toHaveLength(1);
  });

  // The snapshot can't page (membership can shrink), so it re-ships whole on
  // every refresh — for a large collection >1MB of almost-always-identical
  // bytes. The digest short-circuit answers a matching echo with `unchanged`
  // instead; membership changes land on the open AFTER the background poll that
  // observed them, exactly as the snapshot itself always has.
  it('short-circuits an unchanged verified snapshot on the digest', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    await env.DB.prepare(
      `UPDATE user_settings SET last_backing_poll = ?, last_successful_backing_poll = ? WHERE user_did = ?`
    )
      .bind(Date.now(), Date.now(), DID)
      .run();
    const memberA = {
      url: 'https://a.test/x',
      urlNormalized: 'https://a.test/x',
      itemUri: 'at://card/1',
      linkUri: 'at://link/1',
      itemType: 'network.cosmik.card',
      title: 'A',
    };
    const snapshot = vi.spyOn(read, 'snapshotBackedCollection').mockResolvedValue({
      complete: true,
      members: [memberA],
      skipped: [],
      typeMix: {},
    });
    const extractMissing = vi.spyOn(sync, 'extractMissingBackedContent').mockResolvedValue(0);
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, url_normalized, title, source, saved_at, created_at)
       VALUES (?, '3klist0000001', 'https://a.test/x', 'https://a.test/x', 'A', 'url', 200, 200)`
    )
      .bind(DID)
      .run();
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/x', 'https://a.test/x', 'semble', 'at://card/1', 'at://link/1')`
    )
      .bind(DID, COLLECTION)
      .run();

    const get = (qs = '') =>
      new IncomingRequest(`http://localhost/api/saved${qs}`, {
        method: 'GET',
        headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
      });

    const first = await call(get());
    expect(first.body.full).toBe(true);
    expect(first.body.articles).toHaveLength(1);
    expect(first.body.digest).toBeTruthy();

    const repeat = await call(get(`?since_digest=${first.body.digest}`));
    expect(repeat.body).toMatchObject({
      unchanged: true,
      full: true,
      articles: [],
      digest: first.body.digest,
    });
    // A matching metadata digest must not suppress retries for enrichment rows
    // whose earlier extraction failed and therefore left the digest unchanged.
    expect(extractMissing).toHaveBeenCalledTimes(2);

    // Membership grows externally. The serve still answers from the last-good
    // snapshot (the poll that sees the growth runs in the background), so this
    // open is still `unchanged` — and the next one re-ships the grown list.
    snapshot.mockResolvedValue({
      complete: true,
      members: [
        memberA,
        {
          url: 'https://b.test/y',
          urlNormalized: 'https://b.test/y',
          itemUri: 'at://card/2',
          linkUri: 'at://link/2',
          itemType: 'network.cosmik.card',
          title: 'B',
        },
      ],
      skipped: [],
      typeMix: {},
    });
    // Expire the poll gate so this open's background poll actually runs (the
    // earlier opens' polls no-op'd inside the gate window, which is fine — the
    // serve never depended on them).
    await env.DB.prepare(`UPDATE user_settings SET last_backing_poll = 0 WHERE user_did = ?`)
      .bind(DID)
      .run();
    const stillOld = await call(get(`?since_digest=${first.body.digest}`));
    expect(stillOld.body.unchanged).toBe(true);

    const grown = await call(get(`?since_digest=${first.body.digest}`));
    expect(grown.body.unchanged).toBeUndefined();
    expect(grown.body.full).toBe(true);
    expect(grown.body.articles).toHaveLength(2);
    expect(grown.body.digest).not.toBe(first.body.digest);
  });
});

describe('PUT /api/settings — backing change tears down the old snapshot', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  async function seedSnapshot(collection: string) {
    await env.DB.prepare(
      `INSERT INTO backed_collection_members
         (user_did, external_collection, url_normalized, url, external_provider, external_item_uri, external_link_uri)
       VALUES (?, ?, 'https://a.test/x', 'https://a.test/x', 'semble', 'at://card/1', 'at://link/1')`
    )
      .bind(DID, collection)
      .run();
    await env.DB.prepare(
      `INSERT INTO backed_unsave_tombstones (user_did, external_collection, url_normalized, created_at)
       VALUES (?, ?, 'https://a.test/y', ?)`
    )
      .bind(DID, collection, Date.now())
      .run();
    await env.DB.prepare(
      `UPDATE user_settings SET last_successful_backing_poll = ?, last_backing_poll = ? WHERE user_did = ?`
    )
      .bind(Date.now(), Date.now(), DID)
      .run();
  }

  const counts = async () => ({
    members: (
      await env.DB.prepare(`SELECT COUNT(*) AS n FROM backed_collection_members WHERE user_did = ?`)
        .bind(DID)
        .first<{ n: number }>()
    )?.n,
    tombstones: (
      await env.DB.prepare(`SELECT COUNT(*) AS n FROM backed_unsave_tombstones WHERE user_did = ?`)
        .bind(DID)
        .first<{ n: number }>()
    )?.n,
  });

  it('clears membership + tombstones (and the poll markers) when backing changes', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    await seedSnapshot(COLLECTION);

    const { status } = await call(
      post('/api/settings', { backing: { provider: 'skyreader' } }, 'PUT')
    );
    expect(status).toBe(200);
    // Otherwise the old collection's rows would be served as the Saved list as
    // soon as a poll under the NEW backing marked the snapshot verified.
    expect(await counts()).toEqual({ members: 0, tombstones: 0 });
    const row = await env.DB.prepare(
      `SELECT last_backing_poll, last_successful_backing_poll FROM user_settings WHERE user_did = ?`
    )
      .bind(DID)
      .first<{ last_backing_poll: number | null; last_successful_backing_poll: number | null }>();
    expect(row?.last_backing_poll).toBeNull();
    expect(row?.last_successful_backing_poll).toBeNull();
  });

  it('leaves a verified snapshot alone when the write does not change backing', async () => {
    await setBackingRow(`semble:${COLLECTION}`);
    await seedSnapshot(COLLECTION);

    // Same backing re-sent, and an unrelated field changed: neither may drop the
    // snapshot, which is still the user's Saved list.
    expect(
      (
        await call(
          post(
            '/api/settings',
            { backing: { provider: 'semble', collectionUri: COLLECTION } },
            'PUT'
          )
        )
      ).status
    ).toBe(200);
    expect(await counts()).toEqual({ members: 1, tombstones: 1 });

    expect((await call(post('/api/settings', { pdsSyncEnabled: true }, 'PUT'))).status).toBe(200);
    expect(await counts()).toEqual({ members: 1, tombstones: 1 });
  });
});

describe('PUT /api/settings — content labels', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('stores the choices account-wide, dropping unknown labels and values', async () => {
    const { status, body } = await call(
      post(
        '/api/settings',
        {
          contentLabels: { 'ai-generated': 'hide', sexual: 'show', spoilers: 'hide', porn: 'nope' },
        },
        'PUT'
      )
    );
    expect(status).toBe(200);
    expect((body as { contentLabels: unknown }).contentLabels).toEqual({
      'ai-generated': 'hide',
      sexual: 'show',
    });
  });

  it('keeps them when another field changes, and replaces the whole map when sent', async () => {
    await call(post('/api/settings', { contentLabels: { 'ai-generated': 'hide' } }, 'PUT'));
    const other = await call(post('/api/settings', { pdsSyncEnabled: true }, 'PUT'));
    expect((other.body as { contentLabels: unknown }).contentLabels).toEqual({
      'ai-generated': 'hide',
    });
    const cleared = await call(post('/api/settings', { contentLabels: {} }, 'PUT'));
    expect((cleared.body as { contentLabels: unknown }).contentLabels).toEqual({});
  });
});

describe('/api/settings — unread counts', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  const get = () =>
    new IncomingRequest('http://localhost/api/settings', {
      headers: { Cookie: `session_id=${SESSION}`, Origin: env.FRONTEND_URL },
    });

  it('starts off for an account made after the setting, with no settings row', async () => {
    const { status, body } = await call(get());
    expect(status).toBe(200);
    expect(body.unreadCounts).toBe(false);
  });

  it('turns on and off, and is left alone by other writes and non-booleans', async () => {
    const on = await call(post('/api/settings', { unreadCounts: true }, 'PUT'));
    expect(on.body.unreadCounts).toBe(true);
    const other = await call(post('/api/settings', { pdsSyncEnabled: true }, 'PUT'));
    expect(other.body.unreadCounts).toBe(true);
    const junk = await call(post('/api/settings', { unreadCounts: 'no' }, 'PUT'));
    expect(junk.body.unreadCounts).toBe(true);
    const off = await call(post('/api/settings', { unreadCounts: false }, 'PUT'));
    expect(off.body.unreadCounts).toBe(false);
    expect((await call(get())).body.unreadCounts).toBe(false);
  });

  it('keeps the welcome tour dismissal for every device, unset until one says', async () => {
    expect((await call(get())).body.welcomeDismissed).toBeNull();
    const dismissed = await call(post('/api/settings', { welcomeDismissed: true }, 'PUT'));
    expect(dismissed.body.welcomeDismissed).toBe(true);
    const other = await call(post('/api/settings', { unreadCounts: true }, 'PUT'));
    expect(other.body.welcomeDismissed).toBe(true);
    const junk = await call(post('/api/settings', { welcomeDismissed: 'no' }, 'PUT'));
    expect(junk.body.welcomeDismissed).toBe(true);
    const back = await call(post('/api/settings', { welcomeDismissed: false }, 'PUT'));
    expect(back.body.welcomeDismissed).toBe(false);
    expect((await call(get())).body.welcomeDismissed).toBe(false);
  });

  it('shares the last Feeds visit across devices, keeping the newest', async () => {
    expect((await call(get())).body.feedsVisit).toEqual({ marker: null, lastSeen: null });
    const first = await call(
      post('/api/settings', { feedsVisit: { marker: 1000, lastSeen: 5000 } }, 'PUT')
    );
    expect(first.body.feedsVisit).toEqual({ marker: 1000, lastSeen: 5000 });
    // A device that last looked earlier doesn't win.
    const stale = await call(
      post('/api/settings', { feedsVisit: { marker: null, lastSeen: 4000 } }, 'PUT')
    );
    expect(stale.body.feedsVisit).toEqual({ marker: 1000, lastSeen: 5000 });
    const junk = await call(post('/api/settings', { feedsVisit: { lastSeen: 'x' } }, 'PUT'));
    expect(junk.body.feedsVisit).toEqual({ marker: 1000, lastSeen: 5000 });
    const later = await call(
      post('/api/settings', { feedsVisit: { marker: 5000, lastSeen: 9000 } }, 'PUT')
    );
    expect(later.body.feedsVisit).toEqual({ marker: 5000, lastSeen: 9000 });
    // Other writes leave it alone.
    const other = await call(post('/api/settings', { unreadCounts: true }, 'PUT'));
    expect(other.body.feedsVisit).toEqual({ marker: 5000, lastSeen: 9000 });
    // A clock running ahead, or a line after the look, isn't a visit.
    const ahead = Date.now() + 60 * 60 * 1000;
    const future = await call(
      post('/api/settings', { feedsVisit: { marker: null, lastSeen: ahead } }, 'PUT')
    );
    expect(future.body.feedsVisit).toEqual({ marker: 5000, lastSeen: 9000 });
    const backwards = await call(
      post('/api/settings', { feedsVisit: { marker: 9999, lastSeen: 9500 } }, 'PUT')
    );
    expect(backwards.body.feedsVisit).toEqual({ marker: 5000, lastSeen: 9000 });
  });

  it('lets a real visit replace one stored from a clock that ran ahead', async () => {
    await env.DB.prepare(`UPDATE users SET feeds_last_seen = ? WHERE did = ?`)
      .bind(Date.now() + 365 * 24 * 60 * 60 * 1000, DID)
      .run();
    const now = Date.now();
    const fixed = await call(
      post('/api/settings', { feedsVisit: { marker: null, lastSeen: now } }, 'PUT')
    );
    expect(fixed.body.feedsVisit).toEqual({ marker: null, lastSeen: now });
  });
});
