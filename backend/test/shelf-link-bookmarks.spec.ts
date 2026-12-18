import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker from '../src/index';
import * as sync from '../src/services/backing/sync';
import { createPDSClient } from '../src/services/pds-client';
import {
  BOOKMARK_COLLECTION,
  KIPCLIP_ANNOTATION_COLLECTION,
  addBookmarkTag,
  bookmarkTagLinkUri,
  normalizeTag,
  parseBookmarkTagLinkUri,
  removeBookmarkTag,
  snapshotBookmarkTag,
} from '../src/services/bookmark-tags';
import { normalizeArticleUrl } from '../src/utils/url-normalize';
import { BOOKMARK_SCOPES, GRANULAR_SCOPES } from '../src/config/scopes';
import { FakePds, PDS_PROFILES, REFERENCE } from './helpers/fake-pds';

// A Shelf collection linked to the reader's public bookmarks with one tag
// (services/bookmark-tags.ts, the 'bookmarks' provider in services/shelf-link.ts).
// The reader's repo is a FakePds: real code from the route down to the PDS.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const DID = 'did:plc:bookmarktags';
const SESSION = 'sess-bookmark-tags';
const PDS_URL = 'https://bookmarks-pds.test';
const C1 = '3kbookmarktag01';
const C2 = '3kbookmarktag02';

let pds: FakePds;

/** A bookmark as another app (kipclip) would have written it. */
function bookmark(rkey: string, url: string, tags?: string[], extra: object = {}) {
  pds.seed(BOOKMARK_COLLECTION, rkey, {
    $type: BOOKMARK_COLLECTION,
    subject: url,
    createdAt: `2026-12-0${Math.min(9, Number(rkey.slice(-1)) || 1)}T00:00:00Z`,
    ...(tags ? { tags } : {}),
    ...extra,
  });
}

function bookmarks(): Map<string, Record<string, unknown>> {
  return pds.records(BOOKMARK_COLLECTION) as Map<string, Record<string, unknown>>;
}

/** The URLs of bookmarks carrying `tag`. */
function tagged(tag = 'toread'): string[] {
  return [...bookmarks().values()]
    .filter(
      (v) =>
        Array.isArray(v.tags) && v.tags.some((t) => String(t).toLowerCase() === tag.toLowerCase())
    )
    .map((v) => String(v.subject))
    .sort();
}

async function reset(scopes = `${GRANULAR_SCOPES} ${BOOKMARK_SCOPES.join(' ')}`) {
  for (const table of [
    'shelf_link_members',
    'shelf_collection_items',
    'shelf_collections',
    'saved_articles',
    'item_labels_cache',
  ]) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url, tier, created_at)
     VALUES (?, 'tags.test', ?, 'free', unixepoch())
     ON CONFLICT(did) DO NOTHING`
  )
    .bind(DID, PDS_URL)
    .run();
  pds = new FakePds(REFERENCE, { did: DID, pdsUrl: PDS_URL }).install();
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
     VALUES (?, ?, 'tags.test', ?, 'tok', 'rtok', ?, ?, ?)`
  )
    .bind(SESSION, DID, PDS_URL, pds.session().dpopPrivateKey, Date.now() + 3_600_000, scopes)
    .run();
  vi.spyOn(sync, 'extractMissingBackedContent').mockResolvedValue(0);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
}

async function call(method: string, path: string, body?: unknown) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new IncomingRequest(`http://localhost${path}`, {
      method,
      headers: {
        Cookie: `session_id=${SESSION}`,
        Origin: env.FRONTEND_URL,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    ctx
  );
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function save(rkey: string, url: string) {
  await env.DB.prepare(
    `INSERT INTO saved_articles (user_did, rkey, url, url_normalized, title, source, saved_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'url', ?, ?)`
  )
    .bind(DID, rkey, url, normalizeArticleUrl(url), `Title ${rkey}`, Date.now(), Date.now())
    .run();
}

async function memberUrls(id = C1): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT s.url FROM shelf_collection_items i
       JOIN saved_articles s ON s.user_did = i.user_did AND s.rkey = i.saved_rkey
      WHERE i.user_did = ? AND i.collection_id = ? ORDER BY i.position`
  )
    .bind(DID, id)
    .all<{ url: string }>();
  return rows.results.map((r) => r.url);
}

async function createCollection(id = C1, name = 'To read') {
  const { status } = await call('POST', '/api/shelf/collections', { id, name });
  expect(status).toBe(200);
}

const link = (tag: unknown = 'toread', id = C1) =>
  call('PUT', `/api/shelf/collections/${id}/link`, { provider: 'bookmarks', tag });

async function age(id = C1) {
  await env.DB.prepare(
    'UPDATE shelf_collections SET link_synced_at = 0 WHERE user_did = ? AND id = ?'
  )
    .bind(DID, id)
    .run();
}

const syncNow = () => call('POST', `/api/shelf/collections/${C1}/sync`, { force: true });

describe('tags and link uris', () => {
  it('normalizes a tag', () => {
    expect(normalizeTag('  #ToRead ')).toBe('toread');
    expect(normalizeTag('')).toBeNull();
    expect(normalizeTag('#')).toBeNull();
    expect(normalizeTag('a'.repeat(65))).toBeNull();
    expect(normalizeTag('bad\ntag')).toBeNull();
    expect(normalizeTag(42)).toBeNull();
  });

  it('round-trips a link uri, including a tag with spaces', () => {
    const uri = bookmarkTagLinkUri(DID, 'read later');
    expect(parseBookmarkTagLinkUri(uri)).toEqual({ did: DID, tag: 'read later' });
    expect(parseBookmarkTagLinkUri(`at://${DID}/at.margin.collection/x`)).toBeNull();
  });
});

describe.each(PDS_PROFILES)('bookmark records on a $name PDS', (profile) => {
  beforeEach(() => {
    pds = new FakePds(profile, { did: DID, pdsUrl: PDS_URL }).install();
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads the tagged bookmarks, without case, with kipclip titles', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['ToRead', 'work']);
    bookmark('3kbm0000000002', 'https://b.example/two', ['work']);
    bookmark('3kbm0000000003', 'at://did:plc:x/app.bsky.feed.post/1', ['toread']);
    pds.seed(KIPCLIP_ANNOTATION_COLLECTION, '3kann000000001', {
      subject: `at://${DID}/${BOOKMARK_COLLECTION}/3kbm0000000001`,
      title: 'One',
      createdAt: '2026-12-01T00:00:00Z',
    });

    const snap = await snapshotBookmarkTag(DID, 'toread', { pdsUrl: PDS_URL });
    expect(snap.listingComplete).toBe(true);
    expect(snap.listed).toHaveLength(2);
    expect(snap.members.map((m) => [m.url, m.title])).toEqual([['https://a.example/one', 'One']]);
    // The post URI can't be saved; it's remembered, not shown.
    expect(snap.skipped.map((s) => s.reason)).toEqual(['no-url']);
    expect([...snap.untagged.keys()]).toEqual([normalizeArticleUrl('https://b.example/two')]);
  });

  it("adds and removes a tag, keeping what other apps put on the record, and won't overwrite a change", async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['work'], { via: 'kipclip' });
    const client = createPDSClient(pds.session());
    let snap = await snapshotBookmarkTag(DID, 'toread', { pdsUrl: PDS_URL });
    const record = snap.untagged.get(normalizeArticleUrl('https://a.example/one')!)!;

    await addBookmarkTag(client, record, 'toread');
    expect(bookmarks().get('3kbm0000000001')).toMatchObject({
      tags: ['work', 'toread'],
      via: 'kipclip',
    });
    // The record moved on since `record` was read: a second write with it is refused.
    await expect(addBookmarkTag(client, { ...record, value: {} }, 'later')).rejects.toThrow();

    snap = await snapshotBookmarkTag(DID, 'toread', { pdsUrl: PDS_URL });
    const tagged = [...snap.tagged.values()][0];
    // Not ours: losing its last tag of ours never deletes it.
    expect(await removeBookmarkTag(client, tagged, 'toread', { deleteIfLast: false })).toBe(
      'untagged'
    );
    expect(bookmarks().get('3kbm0000000001')).toMatchObject({ tags: ['work'], via: 'kipclip' });
  });

  it("won't delete a bookmark it made once another app has tagged it", async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread']);
    const client = createPDSClient(pds.session());
    const snap = await snapshotBookmarkTag(DID, 'toread', { pdsUrl: PDS_URL });
    const stale = [...snap.tagged.values()][0];
    // The reader tags it in kipclip after the listing.
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread', 'keep']);
    await expect(
      removeBookmarkTag(client, stale, 'toread', { deleteIfLast: true })
    ).rejects.toThrow();
    expect(bookmarks().get('3kbm0000000001')).toMatchObject({ tags: ['toread', 'keep'] });
  });

  it('matches a tag written with a leading #', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['#ToRead']);
    const snap = await snapshotBookmarkTag(DID, 'toread', { pdsUrl: PDS_URL });
    expect(snap.listed).toHaveLength(1);
    const client = createPDSClient(pds.session());
    await removeBookmarkTag(client, [...snap.tagged.values()][0], 'toread');
    expect(bookmarks().get('3kbm0000000001')).not.toHaveProperty('tags');
  });
});

describe('GET /api/shelf/bookmark-tags', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('lists every tag, most used first, each bookmark counted once per tag', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread', 'ToRead']);
    bookmark('3kbm0000000002', 'https://b.example/two', ['work', '#toread']);
    bookmark('3kbm0000000003', 'https://c.example/three', ['work', 'zines']);
    bookmark('3kbm0000000004', 'https://d.example/four');
    const { status, body } = await call('GET', '/api/shelf/bookmark-tags');
    expect(status).toBe(200);
    expect(body).toEqual({
      tags: [
        { tag: 'toread', count: 2 },
        { tag: 'work', count: 2 },
        { tag: 'zines', count: 1 },
      ],
      truncated: false,
    });
  });

  it('is empty for a reader with no bookmarks', async () => {
    const { body } = await call('GET', '/api/shelf/bookmark-tags');
    expect(body).toEqual({ tags: [], truncated: false });
  });
});

describe('a Shelf collection linked to a tag', () => {
  beforeEach(() => reset());
  afterEach(() => vi.restoreAllMocks());

  it('brings tagged bookmarks in and bookmarks what is here', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread']);
    bookmark('3kbm0000000002', 'https://b.example/two', ['work']);
    bookmark('3kbm0000000003', 'https://c.example/three', ['work', 'toread']);
    await save('3ksaved0000001', 'https://b.example/two');
    await save('3ksaved0000002', 'https://d.example/four');
    await createCollection();
    await call('POST', `/api/shelf/collections/${C1}/items`, {
      rkeys: ['3ksaved0000001', '3ksaved0000002'],
    });

    const { status, body } = await link('#ToRead');
    expect(status).toBe(200);
    expect(body.link).toMatchObject({ provider: 'bookmarks', tag: 'toread' });
    expect(body.sync).toMatchObject({ synced: true, imported: 2, pushed: 2, pending: 0 });

    expect((await memberUrls()).sort()).toEqual([
      'https://a.example/one',
      'https://b.example/two',
      'https://c.example/three',
      'https://d.example/four',
    ]);
    // b.example's existing bookmark got the tag (no second bookmark); d.example got a new one.
    expect(bookmarks().size).toBe(4);
    expect(bookmarks().get('3kbm0000000002')).toMatchObject({ tags: ['work', 'toread'] });
    expect(tagged()).toEqual([
      'https://a.example/one',
      'https://b.example/two',
      'https://c.example/three',
      'https://d.example/four',
    ]);

    const list = await call('GET', '/api/shelf/collections');
    expect(list.body.collections[0].link).toMatchObject({ provider: 'bookmarks', tag: 'toread' });
  });

  it('takes the tag off for a removal here, and deletes only a bookmark it made', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread']);
    await save('3ksaved0000002', 'https://d.example/four');
    await createCollection();
    await call('POST', `/api/shelf/collections/${C1}/items`, { rkey: '3ksaved0000002' });
    await link();
    expect(bookmarks().size).toBe(2);
    const rows = await env.DB.prepare(
      'SELECT rkey FROM saved_articles WHERE user_did = ? AND url = ?'
    )
      .bind(DID, 'https://a.example/one')
      .first<{ rkey: string }>();

    await call('DELETE', `/api/shelf/collections/${C1}/items/${rows!.rkey}`);
    await call('DELETE', `/api/shelf/collections/${C1}/items/3ksaved0000002`);
    await syncNow();

    // The reader's own bookmark stays, untagged; the one Skyreader made is gone.
    expect(bookmarks().size).toBe(1);
    expect(bookmarks().get('3kbm0000000001')).not.toHaveProperty('tags');
    expect(tagged()).toEqual([]);
  });

  it('follows the tag coming and going over there, keeping the saves', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread']);
    await createCollection();
    await link();
    expect(await memberUrls()).toEqual(['https://a.example/one']);

    bookmark('3kbm0000000001', 'https://a.example/one', ['work']);
    bookmark('3kbm0000000002', 'https://b.example/two', ['toread']);
    await age();
    const { body } = await syncNow();
    expect(body).toMatchObject({ synced: true, imported: 1, removed: 1 });
    expect(await memberUrls()).toEqual(['https://b.example/two']);
    const kept = await env.DB.prepare('SELECT 1 FROM saved_articles WHERE user_did = ? AND url = ?')
      .bind(DID, 'https://a.example/one')
      .first();
    expect(kept).not.toBeNull();
    // Nothing was written back: the reader's untagging stands.
    expect(bookmarks().get('3kbm0000000001')).toMatchObject({ tags: ['work'] });
  });

  it('refuses a bad tag, a second collection on the same tag, and a session without the scope', async () => {
    await createCollection();
    await createCollection(C2, 'Also to read');
    expect((await link('')).status).toBe(400);
    expect((await link('a'.repeat(65))).status).toBe(400);
    expect((await link('toread')).status).toBe(200);
    expect((await link('TOREAD', C2)).status).toBe(409);

    await reset(GRANULAR_SCOPES);
    await createCollection();
    const res = await link('toread');
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'scope_upgrade_required', feature: 'bookmarks' });
  });

  it('unlinking leaves the bookmarks as they are', async () => {
    bookmark('3kbm0000000001', 'https://a.example/one', ['toread']);
    await createCollection();
    await link();
    await call('DELETE', `/api/shelf/collections/${C1}/link`);
    expect(tagged()).toEqual(['https://a.example/one']);
    expect(await memberUrls()).toEqual(['https://a.example/one']);
  });
});
