import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  CHECK_INTERVAL_MS,
  PULL_INTERVAL_MS,
  maybePullHighlights,
  requestHighlightsSync,
  resumeHighlightsSync,
  restartStaleHighlightsSyncs,
  runHighlightsSync,
  highlightsSyncStatus,
  highlightsBackupCounts,
  requestTouchesHighlights,
  type HighlightsSyncDeps,
} from '../src/services/spaces/highlights-sync';
import {
  applyMetaEdit,
  applyNoteEdit,
  highlightFromNoteRecord,
  highlightSpaceRkey,
  highlightToMetaRecord,
  highlightToNoteRecord,
  noteTags,
} from '../src/services/spaces/highlight-records';
import * as mirror from '../src/services/spaces/mirror';
import { SpacesClient, type XrpcCall } from '../src/services/spaces/client';
import { SpaceXrpcError } from '../src/services/spaces/transport';
import { recordCid, type CborValue } from '../src/services/archive/dag-cbor';
import { grantsScopes } from '../src/services/scope-check';
import { HIGHLIGHTS_SPACE_SCOPE } from '../src/config/scopes';

// The private highlights space: each highlight as a Margin note plus
// Skyreader's sidecar, kept in step both ways by a paced pass per reader.

const DID = 'did:plc:spaceshighlights';
const NOTE = 'at.margin.note';
const META = 'app.skyreader.highlight.meta';
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

type Sent = { body: { type: string; did: string; token: string; seq: number }; delay?: number };
let sent: Sent[];

type Stored = { cid: string; value: Record<string, unknown> };

/** An in-memory space with two collections. */
function fakeSpace(opts: { refuse?: string[]; onGet?: () => Promise<void> } = {}) {
  const collections = new Map<string, Map<string, Stored>>([
    [NOTE, new Map()],
    [META, new Map()],
  ]);
  const calls = { put: 0, delete: 0, list: 0, get: 0 };
  const call: XrpcCall = async <T>(method: 'GET' | 'POST', endpoint: string, body?: unknown) => {
    const params = new URL(`https://x/${endpoint}`).searchParams;
    if (endpoint.startsWith('com.atproto.space.getSpace')) return {} as T;
    if (endpoint.startsWith('com.atproto.space.listRecords')) {
      calls.list++;
      const records = collections.get(params.get('collection')!)!;
      const keys = [...records.keys()].sort();
      const after = params.get('cursor');
      const page = keys.filter((k) => !after || k > after).slice(0, Number(params.get('limit')));
      const last = page.at(-1);
      return {
        records: page.map((rkey) => ({
          collection: params.get('collection'),
          rkey,
          cid: records.get(rkey)!.cid,
        })),
        cursor: last && keys.at(-1) !== last ? last : undefined,
      } as T;
    }
    if (endpoint.startsWith('com.atproto.space.getRecord')) {
      calls.get++;
      await opts.onGet?.();
      const found = collections.get(params.get('collection')!)!.get(params.get('rkey')!);
      if (!found) throw new SpaceXrpcError('not found', 'RecordNotFound', 400);
      return { uri: 'at:space/x', cid: found.cid, value: found.value } as T;
    }
    const input = body as { collection: string; rkey: string; record: Record<string, unknown> };
    if (endpoint === 'com.atproto.space.putRecord') {
      if (opts.refuse?.includes(input.rkey)) {
        throw new SpaceXrpcError('bad record', 'InvalidRecord', 400);
      }
      calls.put++;
      const cid = await recordCid(input.record as CborValue);
      collections.get(input.collection)!.set(input.rkey, { cid, value: input.record });
      return { uri: `at:space/${DID}/x/self/${DID}/${input.collection}/${input.rkey}`, cid } as T;
    }
    if (endpoint === 'com.atproto.space.deleteRecord') {
      calls.delete++;
      collections.get(input.collection)!.delete(input.rkey);
      return undefined as T;
    }
    throw new Error(`unexpected ${method} ${endpoint}`);
  };
  /** Put a record as another app would. */
  const write = async (collection: string, rkey: string, value: Record<string, unknown>) => {
    collections.get(collection)!.set(rkey, { cid: await recordCid(value as CborValue), value });
  };
  return {
    notes: collections.get(NOTE)!,
    metas: collections.get(META)!,
    write,
    calls,
    client: new SpacesClient(call),
  };
}

function highlight(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    selector: { type: 'TextQuoteSelector', exact: `passage ${id}` },
    createdAt: 1_700_000_000_000,
    sourceUrl: `https://a.test/${id}`,
    ...extra,
  };
}

async function setHighlights(itemKey: string, list: unknown[], updatedAt = 1000) {
  await env.DB.prepare(
    `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, props, rkey, created_at, updated_at, client_updated_at)
     VALUES (?, ?, 'article', 'highlights', ?, 'x', ?, ?, ?)
     ON CONFLICT(user_did, item_key, label) DO UPDATE SET props = excluded.props,
       updated_at = excluded.updated_at, client_updated_at = excluded.client_updated_at,
       deleted_at = NULL`
  )
    .bind(
      DID,
      itemKey,
      JSON.stringify({ highlights: list }),
      updatedAt,
      updatedAt,
      updatedAt * 1000
    )
    .run();
}

async function storedHighlights(itemKey: string) {
  const row = await env.DB.prepare(
    `SELECT props FROM item_labels_cache WHERE user_did = ? AND item_key = ? AND label = 'highlights'`
  )
    .bind(DID, itemKey)
    .first<{ props: string }>();
  return row ? (JSON.parse(row.props).highlights as Record<string, unknown>[]) : null;
}

/** Run hops as the queue would deliver them, advancing the clock by each delay. */
async function drain(deps: HighlightsSyncDeps, start = 1_000_000, maxHops = 60) {
  let now = start;
  let hops = 0;
  while (sent.length > 0 && hops < maxHops) {
    const next = sent.shift()!;
    if (next.body.type !== 'spaces.highlights') continue;
    now += (next.delay ?? 0) * 1000;
    await runHighlightsSync(env, next.body, now, deps);
    hops++;
  }
  return now;
}

async function pass(deps: HighlightsSyncDeps, now = 1_000_000) {
  await requestHighlightsSync(env, DID, { now });
  return drain(deps, now);
}

beforeEach(async () => {
  for (const table of [
    'item_labels_cache',
    'saved_articles',
    'spaces_highlight_state',
    'spaces_highlight_runs',
  ]) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  await env.DB.prepare(
    `INSERT OR IGNORE INTO users (did, handle, pds_url, tier, created_at) VALUES (?, 'h.test', 'https://pds.test', 'free', unixepoch())`
  )
    .bind(DID)
    .run();
  mirror.clearSpaceCapabilityCache();
  sent = [];
  vi.spyOn(env.JOBS, 'sendBatch').mockImplementation(async (messages, opts) => {
    for (const m of messages)
      sent.push({ body: m.body as Sent['body'], delay: opts?.delaySeconds });
  });
});
afterEach(() => vi.restoreAllMocks());

describe('highlight records', () => {
  it('derives a stable, valid TID key; an imported highlight keeps its record key', async () => {
    const a = await highlightSpaceRkey({ id: 'm1abc-xyz', createdAt: 1_700_000_000_000 });
    expect(a).toMatch(TID);
    expect(await highlightSpaceRkey({ id: 'm1abc-xyz', createdAt: 1_700_000_000_000 })).toBe(a);
    expect(await highlightSpaceRkey({ id: 'm1abc-xyy', createdAt: 1_700_000_000_000 })).not.toBe(a);
    // Sorts by when it was made.
    const later = await highlightSpaceRkey({ id: 'm1abc-xyz', createdAt: 1_800_000_000_000 });
    expect(later > a).toBe(true);
    expect(await highlightSpaceRkey({ id: 'margin:3lb2mzt5uxk2a' })).toBe('3lb2mzt5uxk2a');
    expect(await highlightSpaceRkey({ id: 'space:3lb2mzt5uxk2a' })).toBe('3lb2mzt5uxk2a');
    // No usable time still gives a valid key.
    expect(await highlightSpaceRkey({ id: 'x', createdAt: 'never' })).toMatch(TID);
  });

  it('writes the note Margin would, and keeps the rest in the sidecar', () => {
    const h = highlight('h1', {
      note: '  a thought ',
      tags: ['one', 'x'.repeat(40)],
      sourceTitle: 'Title',
      pinnedAt: 1_700_000_000_500,
      reviewIntent: 'soon',
      passage: 'line one\nline two',
      futureField: { nested: true },
    });
    const note = highlightToNoteRecord(h, 'https://a.test/h1')!;
    expect(note).toEqual({
      $type: NOTE,
      motivation: 'commenting',
      target: {
        source: 'https://a.test/h1',
        title: 'Title',
        selector: { type: 'TextQuoteSelector', exact: 'passage h1' },
      },
      body: { value: 'a thought', format: 'text/plain' },
      tags: ['one'],
      generator: { name: 'Skyreader', homepage: 'https://skyreader.app' },
      createdAt: new Date(1_700_000_000_000).toISOString(),
    });
    const meta = highlightToMetaRecord(h, { itemKey: 'k', itemType: 'article' });
    expect(meta).toMatchObject({
      $type: META,
      highlightId: 'h1',
      subject: { itemKey: 'k', itemType: 'article' },
      tags: ['one', 'x'.repeat(40)],
      pinnedAt: new Date(1_700_000_000_500).toISOString(),
      reviewIntent: 'soon',
      passage: 'line one\nline two',
      extra: '{"futureField":{"nested":true}}',
    });
    // The sidecar comes back as the same highlight.
    expect(applyMetaEdit(h, meta)).toEqual(h);
  });

  it('leaves out what a note cannot be', () => {
    expect(highlightToNoteRecord(highlight('h'), null)).toBeNull();
    expect(highlightToNoteRecord(highlight('h', { createdAt: 1.5 }), 'https://a.test')).toBeNull();
    expect(
      highlightToNoteRecord(highlight('h', { selector: { type: 'X' } }), 'https://a.test')
    ).toBeNull();
  });

  it('cuts a long title to 500 bytes of UTF-8, between characters', () => {
    const note = highlightToNoteRecord(
      highlight('h', { sourceTitle: '日本語'.repeat(100) }),
      'https://a.test'
    )!;
    const title = (note.target as { title: string }).title;
    expect(new TextEncoder().encode(title).length).toBeLessThanOrEqual(500);
    expect(title.isWellFormed()).toBe(true);
    expect(title.length).toBe(166);
  });

  it('caps the note tags at Margin limits', () => {
    const tags = Array.from({ length: 12 }, (_, i) => `t${i}`);
    expect(noteTags(tags)).toHaveLength(10);
    expect(noteTags(['ok', 'y'.repeat(33), ''])).toEqual(['ok']);
  });

  it('applies an edit made elsewhere to the passage, note and tags only', () => {
    const h = highlight('h1', { note: 'old', passage: 'p', reviewIntent: 'soon', tags: ['a'] });
    const edited = applyNoteEdit(h, {
      target: {
        source: 'https://a.test/h1',
        selector: { type: 'TextQuoteSelector', exact: 'new' },
      },
      tags: ['b'],
    })!;
    expect(edited).toEqual({
      id: 'h1',
      selector: { type: 'TextQuoteSelector', exact: 'new' },
      createdAt: h.createdAt,
      sourceUrl: h.sourceUrl,
      reviewIntent: 'soon',
      tags: ['b'],
    });
  });

  it('reads another app’s passage note as a highlight, and nothing else', () => {
    const h = highlightFromNoteRecord('3lb2mzt5uxk2a', {
      $type: NOTE,
      motivation: 'highlighting',
      target: {
        source: 'https://b.test/x',
        selector: { type: 'TextQuoteSelector', exact: 'quote' },
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(h).toMatchObject({
      id: 'space:3lb2mzt5uxk2a',
      selector: { exact: 'quote' },
      sourceUrl: 'https://b.test/x',
    });
    expect(
      highlightFromNoteRecord('3lb2mzt5uxk2a', {
        $type: NOTE,
        motivation: 'bookmarking',
        target: { source: 'https://b.test/x' },
      })
    ).toBeNull();
  });
});

describe('highlights space sync', () => {
  it('first pass writes each highlight and its sidecar; a second pass writes nothing', async () => {
    await setHighlights('guid-1', [highlight('h1'), highlight('h2', { note: 'n' })]);
    // No web page: stays out of the space.
    await setHighlights('guid-2', [highlight('h3', { sourceUrl: undefined })]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    expect(space.notes.size).toBe(2);
    expect(space.metas.size).toBe(2);
    const rkey = await highlightSpaceRkey(highlight('h1'));
    expect(space.notes.get(rkey)!.value).toMatchObject({ motivation: 'highlighting' });
    expect(space.metas.get(rkey)!.value).toMatchObject({ highlightId: 'h1' });
    expect(await highlightsBackupCounts(env, DID)).toEqual({ total: 2, backedUp: 2, excluded: 1 });
    const status = await highlightsSyncStatus(env, DID);
    expect(status).toMatchObject({ written: 2, stalled: false, lastError: null });
    expect(status!.syncedAt).not.toBeNull();

    const puts = space.calls.put;
    await pass(deps, 2_000_000);
    expect(space.calls.put).toBe(puts);
    expect(space.calls.delete).toBe(0);
  });

  it('takes the item URL from the save a highlight is filed under', async () => {
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, title, source, saved_at, created_at, record_uri)
       VALUES (?, '3lsave0000000', 'https://saved.test/a', 't', 'url', 1, 1, ?)`
    )
      .bind(DID, `at://${DID}/app.skyreader.feed.saved/3lsave0000000`)
      .run();
    await setHighlights(`at://${DID}/app.skyreader.feed.saved/3lsave0000000`, [
      highlight('h1', { sourceUrl: undefined }),
    ]);
    const space = fakeSpace();
    await pass({ client: space.client, rateLimit: () => null });
    const [note] = [...space.notes.values()];
    expect(note.value.target).toMatchObject({ source: 'https://saved.test/a' });
  });

  it('sends an edit made here, and deletes what was deleted here', async () => {
    await setHighlights('guid-1', [highlight('h1'), highlight('h2')]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    await setHighlights('guid-1', [highlight('h1', { note: 'added', pinnedAt: 5 })], 2000);
    await pass(deps, 2_000_000);

    const h1 = await highlightSpaceRkey(highlight('h1'));
    const h2 = await highlightSpaceRkey(highlight('h2'));
    expect(space.notes.get(h1)!.value).toMatchObject({ body: { value: 'added' } });
    expect(space.metas.get(h1)!.value).toMatchObject({ pinnedAt: new Date(5).toISOString() });
    expect(space.notes.has(h2)).toBe(false);
    expect(space.metas.has(h2)).toBe(false);
    expect((await highlightsSyncStatus(env, DID))!.deleted).toBe(1);
  });

  it('pulls an edit another app made into D1', async () => {
    await setHighlights('guid-1', [highlight('h1', { reviewIntent: 'soon' })]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    const rkey = await highlightSpaceRkey(highlight('h1'));
    const note = space.notes.get(rkey)!.value;
    await space.write(NOTE, rkey, {
      ...note,
      motivation: 'commenting',
      body: { value: 'written on margin', format: 'text/plain' },
      color: 'yellow',
    });
    const before = space.calls.put;
    await pass(deps, 2_000_000);

    const [stored] = (await storedHighlights('guid-1'))!;
    expect(stored).toMatchObject({ id: 'h1', note: 'written on margin', reviewIntent: 'soon' });
    // Their record is left as they wrote it (its colour included).
    expect(space.notes.get(rkey)!.value).toMatchObject({ color: 'yellow' });
    expect(space.calls.put).toBe(before);
    expect((await highlightsSyncStatus(env, DID))!.pulled).toBe(1);
  });

  it('deletes a highlight another app deleted, once a pass has finished', async () => {
    await setHighlights('guid-1', [
      highlight('h1'),
      highlight('h2'),
      highlight('h3'),
      highlight('h4'),
      highlight('h5'),
    ]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    const rkey = await highlightSpaceRkey(highlight('h1'));
    space.notes.delete(rkey);
    await pass(deps, 2_000_000);

    const stored = (await storedHighlights('guid-1'))!;
    expect(stored.map((h) => h.id)).toEqual(['h2', 'h3', 'h4', 'h5']);
    expect(space.metas.has(rkey)).toBe(false);
    expect((await highlightsSyncStatus(env, DID))!.removed).toBe(1);
  });

  it('puts back records a reset space lost, rather than deleting highlights', async () => {
    await setHighlights('guid-1', [highlight('h1'), highlight('h2')]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    space.notes.clear();
    space.metas.clear();
    await pass(deps, 2_000_000);

    expect((await storedHighlights('guid-1'))!).toHaveLength(2);
    expect(space.notes.size).toBe(2);
    expect(space.metas.size).toBe(2);
  });

  it('never deletes on a first pass', async () => {
    await setHighlights('guid-1', [highlight('h1')]);
    const rkey = await highlightSpaceRkey(highlight('h1'));
    // State from a pass that never finished, claiming an agreement.
    await env.DB.prepare(
      `INSERT INTO spaces_highlight_state (user_did, rkey, highlight_id, note_cid, d1_note_cid)
       VALUES (?, ?, 'h1', 'bafyold', 'bafyold')`
    )
      .bind(DID, rkey)
      .run();
    const space = fakeSpace();
    await pass({ client: space.client, rateLimit: () => null });
    expect((await storedHighlights('guid-1'))!).toHaveLength(1);
    expect(space.notes.has(rkey)).toBe(true);
  });

  it('imports a passage note another app wrote, onto the save of its page', async () => {
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, url_key, title, source, saved_at, created_at, record_uri)
       VALUES (?, '3lsave0000000', 'https://b.test/x', 'https://b.test/x', 't', 'url', 1, 1, ?)`
    )
      .bind(DID, `at://${DID}/app.skyreader.feed.saved/3lsave0000000`)
      .run();
    const space = fakeSpace();
    await space.write(NOTE, '3lb2mzt5uxk2a', {
      $type: NOTE,
      motivation: 'highlighting',
      target: { source: 'https://b.test/x', selector: { type: 'TextQuoteSelector', exact: 'q' } },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    // A bookmark: not a highlight, and not Skyreader's to delete.
    await space.write(NOTE, '3lb2mzt5uxk2b', {
      $type: NOTE,
      motivation: 'bookmarking',
      target: { source: 'https://b.test/y' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);

    const stored = await storedHighlights(`at://${DID}/app.skyreader.feed.saved/3lsave0000000`);
    expect(stored).toHaveLength(1);
    expect(stored![0]).toMatchObject({ id: 'space:3lb2mzt5uxk2a', selector: { exact: 'q' } });
    // Its sidecar went out; their note was left as they wrote it.
    expect(space.metas.has('3lb2mzt5uxk2a')).toBe(true);
    expect(space.notes.has('3lb2mzt5uxk2b')).toBe(true);
    expect(space.calls.delete).toBe(0);
    expect((await highlightsSyncStatus(env, DID))!.imported).toBe(1);

    // Settles: the next pass changes nothing.
    const puts = space.calls.put;
    await pass(deps, 2_000_000);
    expect(space.calls.put).toBe(puts);
    expect(space.calls.delete).toBe(0);
  });

  it('keeps a device’s write made while a pulled edit was being fetched', async () => {
    await setHighlights('guid-1', [highlight('h1')]);
    let space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    const rkey = await highlightSpaceRkey(highlight('h1'));
    await space.write(NOTE, rkey, {
      ...space.notes.get(rkey)!.value,
      motivation: 'commenting',
      body: { value: 'from elsewhere', format: 'text/plain' },
    });
    // The reader pins it on another device while the hop fetches the note.
    let once = false;
    const racing = fakeSpace({
      onGet: async () => {
        if (once) return;
        once = true;
        await setHighlights('guid-1', [highlight('h1', { pinnedAt: 7 })], 3000);
      },
    });
    for (const [k, v] of space.notes) racing.notes.set(k, v);
    for (const [k, v] of space.metas) racing.metas.set(k, v);
    space = racing;
    await pass({ client: space.client, rateLimit: () => null }, 2_000_000);
    const [stored] = (await storedHighlights('guid-1'))!;
    expect(stored.pinnedAt).toBe(7);
  });

  it('keeps Skyreader’s edit when both sides edited a note', async () => {
    await setHighlights('guid-1', [highlight('h1')]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    const rkey = await highlightSpaceRkey(highlight('h1'));
    await space.write(NOTE, rkey, {
      ...space.notes.get(rkey)!.value,
      motivation: 'commenting',
      body: { value: 'there', format: 'text/plain' },
    });
    await setHighlights('guid-1', [highlight('h1', { note: 'here' })], 2000);
    await pass(deps, 2_000_000);
    expect((await storedHighlights('guid-1'))![0].note).toBe('here');
    expect(space.notes.get(rkey)!.value).toMatchObject({ body: { value: 'here' } });
  });

  it('puts Skyreader’s copy back over a sidecar it can’t read', async () => {
    await setHighlights('guid-1', [highlight('h1', { reviewIntent: 'soon' })]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    const rkey = await highlightSpaceRkey(highlight('h1'));
    await space.write(META, rkey, { $type: META, highlightId: 'someone-else' });
    await pass(deps, 2_000_000);
    expect(space.metas.get(rkey)!.value).toMatchObject({ highlightId: 'h1', reviewIntent: 'soon' });
    expect((await storedHighlights('guid-1'))![0].reviewIntent).toBe('soon');
  });

  it('honours a deletion elsewhere for a reader with one highlight', async () => {
    await setHighlights('guid-1', [highlight('h1')]);
    const space = fakeSpace();
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    space.notes.delete(await highlightSpaceRkey(highlight('h1')));
    await pass(deps, 2_000_000);
    expect(await storedHighlights('guid-1')).toEqual([]);
  });

  it('leaves alone a note whose key isn’t a TID', async () => {
    const space = fakeSpace();
    await space.write(NOTE, 'not-a-tid', {
      $type: NOTE,
      motivation: 'highlighting',
      target: { source: 'https://b.test/x', selector: { type: 'TextQuoteSelector', exact: 'q' } },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    await pass(deps, 2_000_000);
    expect(space.notes.has('not-a-tid')).toBe(true);
    expect(space.calls.delete).toBe(0);
    expect((await highlightsSyncStatus(env, DID))!.imported).toBe(0);
  });

  it('stops fetching a record gone since the scan, and ends the pass', async () => {
    const space = fakeSpace();
    for (let i = 0; i < 120; i++) {
      const rkey = `3lb2mzt5u${(1000 + i).toString(36).padStart(4, 'a')}`;
      await space.write(NOTE, rkey, { $type: NOTE, motivation: 'highlighting' });
    }
    const deps = { client: space.client, rateLimit: () => null };
    await requestHighlightsSync(env, DID, { now: 1_000_000 });
    // Scan both collections, then lose the notes before reconciling.
    await drain(deps, 1_000_000, 2);
    space.notes.clear();
    await drain(deps, 1_100_000, 20);
    expect((await highlightsSyncStatus(env, DID))!.finishedAt).not.toBeNull();
    expect(space.calls.get).toBeLessThanOrEqual(120);
  });

  it('remembers a refused record, so refusals can’t hold up the rest', async () => {
    const list = Array.from({ length: 60 }, (_, i) => highlight(`h${i}`));
    await setHighlights('guid-1', list);
    const refuse = await Promise.all(list.slice(0, 55).map((h) => highlightSpaceRkey(h)));
    const space = fakeSpace({ refuse });
    await pass({ client: space.client, rateLimit: () => null });
    expect((await highlightsSyncStatus(env, DID))!.finishedAt).not.toBeNull();
    expect(space.notes.size).toBe(5);
  });

  it('spreads highlights made in the same millisecond over distinct keys', async () => {
    const keys = new Set(
      await Promise.all(
        Array.from({ length: 5000 }, (_, i) =>
          highlightSpaceRkey({ id: `same-ms-${i}`, createdAt: 1_700_000_000_000 })
        )
      )
    );
    expect(keys.size).toBeGreaterThan(4980);
  });

  it('leaves alone a note it couldn’t write back the same way', async () => {
    const space = fakeSpace();
    await space.write(NOTE, '3lb2mzt5uxk2c', {
      $type: NOTE,
      motivation: 'highlighting',
      target: { source: 'https://b.test/x', selector: { type: 'TextQuoteSelector', exact: 'q' } },
      createdAt: '1960-01-01T00:00:00.000Z',
    });
    const deps = { client: space.client, rateLimit: () => null };
    await pass(deps);
    await pass(deps, 2_000_000);
    expect(space.notes.has('3lb2mzt5uxk2c')).toBe(true);
    expect(space.calls.delete).toBe(0);
  });

  it('skips a record the PDS refuses and still ends the pass', async () => {
    await setHighlights('guid-1', [highlight('h1'), highlight('h2')]);
    const refused = await highlightSpaceRkey(highlight('h1'));
    const space = fakeSpace({ refuse: [refused] });
    await pass({ client: space.client, rateLimit: () => null });
    expect(space.notes.has(refused)).toBe(false);
    expect(space.notes.size).toBe(1);
    expect((await highlightsSyncStatus(env, DID))!.finishedAt).not.toBeNull();
  });

  it('paces to the budget: a big first pass spans several hops', async () => {
    await setHighlights(
      'guid-1',
      Array.from({ length: 40 }, (_, i) => highlight(`h${i}`))
    );
    const space = fakeSpace();
    await requestHighlightsSync(env, DID, { now: 1_000_000 });
    const end = await drain({ client: space.client, rateLimit: () => null });
    expect(space.notes.size).toBe(40);
    expect(space.metas.size).toBe(40);
    // 80 puts at 3 points is more than one hop's 150: at least one paced wait.
    expect(end).toBeGreaterThan(1_000_000 + 60_000);
  });

  it('a write while a pass runs asks for another after it', async () => {
    await setHighlights('guid-1', [highlight('h1')]);
    await requestHighlightsSync(env, DID, { now: 1_000_000 });
    expect((await requestHighlightsSync(env, DID, { now: 1_000_500 })).started).toBe(false);
    const space = fakeSpace();
    await drain({ client: space.client, rateLimit: () => null });
    // A second pass ran after the first: it started later than the request.
    const status = await highlightsSyncStatus(env, DID);
    expect(status!.startedAt).toBeGreaterThan(1_000_000);
    expect(status!.finishedAt).not.toBeNull();
  });
});

describe('what asks for a pass', () => {
  it('parks a pass while the reader is signed out, and carries on at sign-in', async () => {
    const now = 1_000_000;
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
    await requestHighlightsSync(env, DID, { now });
    // No session for the reader: the hop parks the pass, retrying nothing.
    await runHighlightsSync(env, sent.shift()!.body, now);
    const parked = await highlightsSyncStatus(env, DID);
    expect(parked?.lastError).toBe('signed_out');
    expect(sent).toHaveLength(0);
    const row = await env.DB.prepare(
      'SELECT failures FROM spaces_highlight_runs WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ failures: number }>();
    expect(row?.failures).toBe(0);
    // Nor does the cron pick it up, or a request with no session resume it.
    expect(await restartStaleHighlightsSyncs(env, now + 86_400_000)).toBe(0);
    expect(await resumeHighlightsSync(env, DID, { now: now + 30_000 })).toBe(false);
    expect(sent).toHaveLength(0);

    // Signed in again.
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token,
         dpop_private_key, expires_at, created_at, granted_scopes, client_id)
       VALUES ('resume-test', ?, 'h.test', 'https://pds.test', 'a', 'r', '{}', ?, unixepoch(), ?, 'https://client.test')`
    )
      .bind(DID, Date.now() + 3_600_000, HIGHLIGHTS_SPACE_SCOPE)
      .run();
    // Parked mid-pass: the resume scans the space again.
    await env.DB.prepare(
      "UPDATE spaces_highlight_runs SET phase = 'reconcile', list_cursor = 'x' WHERE user_did = ?"
    )
      .bind(DID)
      .run();
    expect(await resumeHighlightsSync(env, DID, { now: now + 60_000 })).toBe(true);
    expect((await highlightsSyncStatus(env, DID))!.phase).toBe('scan_notes');

    const resumed = await highlightsSyncStatus(env, DID);
    expect(resumed!.nextRunAt).toBe(now + 60_000);
    expect(resumed!.lastError).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0].delay).toBe(0);
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  });

  it('carries on a parked pass when a device asks for one, though a pass started recently', async () => {
    const now = 1_000_000;
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
    await requestHighlightsSync(env, DID, { now });
    await runHighlightsSync(env, sent.shift()!.body, now);
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token,
         dpop_private_key, expires_at, created_at, granted_scopes, client_id)
       VALUES ('resume-test', ?, 'h.test', 'https://pds.test', 'a', 'r', '{}', ?, unixepoch(), ?, 'https://client.test')`
    )
      .bind(DID, Date.now() + 3_600_000, HIGHLIGHTS_SPACE_SCOPE)
      .run();

    await requestHighlightsSync(env, DID, { now: now + 60_000, ifOlderThanMs: 30 * 60_000 });

    expect((await highlightsSyncStatus(env, DID))!.nextRunAt).toBe(now + 60_000);
    expect(sent).toHaveLength(1);
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  });

  it('backs off, not parks, when a session may use the space but cannot be used now', async () => {
    const now = 1_000_000;
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
    // Scoped, but no client id: background passes can't use it.
    await env.DB.prepare(
      `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token,
         dpop_private_key, expires_at, created_at, granted_scopes)
       VALUES ('no-client', ?, 'h.test', 'https://pds.test', 'a', 'r', '{}', ?, unixepoch(), ?)`
    )
      .bind(DID, Date.now() + 3_600_000, HIGHLIGHTS_SPACE_SCOPE)
      .run();
    await requestHighlightsSync(env, DID, { now });
    await runHighlightsSync(env, sent.shift()!.body, now);

    const status = await highlightsSyncStatus(env, DID);
    expect(status?.lastError).toBe('no usable session for the highlights space');
    expect(status!.nextRunAt).toBe(now + 15 * 60_000);
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
  });

  it('starts afresh when asked for a pass that is parked and still cannot resume', async () => {
    const now = 1_000_000;
    await env.DB.prepare('DELETE FROM sessions WHERE did = ?').bind(DID).run();
    await requestHighlightsSync(env, DID, { now });
    await runHighlightsSync(env, sent.shift()!.body, now);
    sent = [];

    expect((await requestHighlightsSync(env, DID, { now: now + 60_000 })).started).toBe(true);
    expect((await highlightsSyncStatus(env, DID))!.lastError).toBeNull();
    expect(sent).toHaveLength(1);
  });

  describe('a device loading its labels', () => {
    const reader = { did: DID, grantedScopes: HIGHLIGHTS_SPACE_SCOPE };
    const canvasNote = (exact: string) => ({
      $type: NOTE,
      motivation: 'highlighting',
      target: { source: 'https://a.test/page', selector: { type: 'TextQuoteSelector', exact } },
      generator: { name: 'Skyreader Canvas', homepage: 'https://canvas.skyreader.app' },
      createdAt: '2026-12-25T18:00:00.000Z',
    });
    /** On a minute boundary, so each step below is one check window. */
    const start = 100 * CHECK_INTERVAL_MS;

    beforeEach(async () => {
      await env.DB.prepare('DELETE FROM rate_limits WHERE did = ?').bind(DID).run();
    });

    it("brings in another app's highlight without waiting out the half hour", async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      await pass(deps, start);
      await space.write(NOTE, '3n5j7owzol22i', canvasNote('from canvas'));

      const before = Math.floor(Date.now() / 1000);
      await maybePullHighlights(env, reader, start + CHECK_INTERVAL_MS, deps);
      expect(sent).toHaveLength(1);
      await drain(deps, start + CHECK_INTERVAL_MS);

      expect((await storedHighlights('https://a.test/page'))?.map((h) => h.id)).toEqual([
        'space:3n5j7owzol22i',
      ]);
      // Stamped when written, so a device's label cursor can't already be past it.
      const row = await env.DB.prepare(
        `SELECT updated_at FROM item_labels_cache
          WHERE user_did = ? AND item_key = 'https://a.test/page' AND label = 'highlights'`
      )
        .bind(DID)
        .first<{ updated_at: number }>();
      expect(row!.updated_at).toBeGreaterThanOrEqual(before);
    });

    it('starts a pass for a note edited or deleted elsewhere, and none for an unchanged space', async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      await space.write(NOTE, '3n5j7owzol22i', canvasNote('one'));
      await space.write(NOTE, '3n5j76k3eoc2i', canvasNote('two'));
      await pass(deps, start);

      await maybePullHighlights(env, reader, start + CHECK_INTERVAL_MS, deps);
      expect(sent).toHaveLength(0);

      await space.write(NOTE, '3n5j7owzol22i', canvasNote('edited'));
      await maybePullHighlights(env, reader, start + 2 * CHECK_INTERVAL_MS, deps);
      expect(sent).toHaveLength(1);
      await drain(deps, start + 2 * CHECK_INTERVAL_MS);

      space.notes.delete('3n5j76k3eoc2i');
      await maybePullHighlights(env, reader, start + 4 * CHECK_INTERVAL_MS, deps);
      expect(sent).toHaveLength(1);
    });

    it('checks at most once a minute, and not over a pass under way', async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      await pass(deps, start);
      const listed = space.calls.list;
      await maybePullHighlights(env, reader, start + CHECK_INTERVAL_MS, deps);
      await maybePullHighlights(env, reader, start + CHECK_INTERVAL_MS + 1, deps);
      expect(space.calls.list).toBe(listed + 1);

      await requestHighlightsSync(env, DID, { now: start + 2 * CHECK_INTERVAL_MS });
      await maybePullHighlights(env, reader, start + 3 * CHECK_INTERVAL_MS, deps);
      expect(space.calls.list).toBe(listed + 1);
    });

    it('finishes a pass that imported highlights without waiting out their sidecars', async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      for (let i = 0; i < 9; i++) {
        await space.write(NOTE, `3n5j7owzol2${'abcdefghi'[i]}i`, canvasNote(`passage ${i}`));
      }
      const end = await pass(deps, start);
      expect(space.metas.size).toBe(9);
      expect((await highlightsSyncStatus(env, DID))!.finishedAt).not.toBeNull();
      expect(end - start).toBeLessThan(10_000);
    });

    it("leaves a space larger than a check reads to the half hour's pass", async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      await pass(deps, start);
      const listed = space.calls.list;
      await env.DB.prepare(
        `INSERT INTO spaces_highlight_state (user_did, rkey, seen_note_cid)
         SELECT ?, 'k' || value, 'c' FROM json_each(?)`
      )
        .bind(DID, JSON.stringify([...Array(2000).keys()]))
        .run();
      await maybePullHighlights(env, reader, start + CHECK_INTERVAL_MS, deps);
      expect(space.calls.list).toBe(listed);
      expect(sent).toHaveLength(0);
    });

    it('still starts a pass every half hour, changed or not', async () => {
      const space = fakeSpace();
      const deps = { client: space.client, rateLimit: () => null };
      await pass(deps, start);
      const listed = space.calls.list;
      await maybePullHighlights(env, reader, start + PULL_INTERVAL_MS, deps);
      expect(sent).toHaveLength(1);
      expect(space.calls.list).toBe(listed);
    });
  });

  it('reads the label off the body without consuming it', async () => {
    const make = (body: unknown) =>
      new Request('https://x/api/labels', { method: 'POST', body: JSON.stringify(body) });
    expect(await requestTouchesHighlights(make({ label: 'highlights' }), '/api/labels')).toBe(true);
    expect(await requestTouchesHighlights(make({ label: 'read' }), '/api/labels')).toBe(false);
    expect(
      await requestTouchesHighlights(
        make({ labels: [{ label: 'tagged' }, { label: 'highlights' }] }),
        '/api/labels/bulk'
      )
    ).toBe(true);
  });

  it('is covered by the scope sign-in asks for', () => {
    expect(grantsScopes(HIGHLIGHTS_SPACE_SCOPE, [HIGHLIGHTS_SPACE_SCOPE], DID)).toBe(true);
    expect(grantsScopes('atproto', [HIGHLIGHTS_SPACE_SCOPE], DID)).toBe(false);
  });
});
