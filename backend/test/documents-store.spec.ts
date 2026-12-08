import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  applyDocumentEvent,
  authorRetryBackoffMs,
  backfillAuthorDocuments,
  chargeQueries,
  createDocumentApplyContext,
  createDocumentDrain,
  createQueryLedger,
  upsertDocument,
  tryChargeQueries,
  ensureAuthorDocuments,
  loadAuthorDocuments,
  serveDocumentScope,
  serveSingleDocument,
  staleDocumentAuthors,
  subscribedDocumentAuthorPage,
  subscribedDocumentAuthors,
  trimAuthorDocuments,
  AUTHOR_RETRY_BASE_MS,
  AUTHOR_RETRY_MAX_MS,
  BACKFILL_FRESHNESS_MS,
  BACKFILL_LIST_SUBREQUESTS,
  BACKFILL_QUERY_COST,
  D1_QUERIES_PER_INVOCATION,
  DOCUMENT_CYCLE_QUERY_RESERVE,
  DOCUMENT_DRAIN_QUERY_BUDGET,
  MAX_BLOB_INFLATIONS_PER_BACKFILL,
  MAX_COLLECTION_WRITES_PER_BACKFILL,
  MAX_SITE_RESOLVES_PER_BACKFILL,
  SUBREQUESTS_PER_SITE_RESOLVE,
  type DocumentCommitEvent,
} from '../src/services/document-store';
import { enqueueStaleAuthors, runJob, type Job } from '../src/services/jobs';
import {
  digestScope,
  MAX_DOCUMENTS_PER_AUTHOR,
  MAX_LIST_PAGES,
} from '../src/services/standard-site';
import {
  readDocumentFlags,
  setDocumentFlag,
  DOCUMENTS_APPLY_CAP_KEY,
  DOCUMENTS_V2_ENABLED_KEY,
  MAX_DOCUMENT_APPLY_CAP,
} from '../src/services/document-flags';
import {
  buildDocumentSubscribeUrl,
  DID_URL_PARAM_LIMIT,
} from '../src/durable-objects/jetstream-poller';
import { handleV2BatchDocumentFetch, handleV2GetDocument } from '../src/routes/feeds-v2';
import type { Env, Session } from '../src/types';

const AUTHOR = 'did:plc:documentauthor';
const OTHER = 'did:plc:someoneelse';
const PUBLICATION = `at://${AUTHOR}/site.standard.publication/pub1`;
const OTHER_PUBLICATION = `at://${AUTHOR}/site.standard.publication/pub2`;
const READER = 'did:plc:documentreader';

const SESSION = { did: READER } as Session;

function docEvent(
  rkey: string,
  overrides: {
    did?: string;
    operation?: 'create' | 'update' | 'delete';
    cid?: string;
    site?: string;
    title?: string;
    publishedAt?: string;
    path?: string;
    time_us?: number;
  } = {}
): DocumentCommitEvent & { kind: 'commit'; time_us?: number } {
  const { operation = 'create', did = AUTHOR, cid = `cid-${rkey}` } = overrides;
  return {
    did,
    kind: 'commit',
    time_us: overrides.time_us,
    commit: {
      operation,
      collection: 'site.standard.document',
      rkey,
      cid,
      record:
        operation === 'delete'
          ? undefined
          : {
              $type: 'site.standard.document',
              site: overrides.site ?? PUBLICATION,
              title: overrides.title ?? `Post ${rkey}`,
              path: overrides.path ?? `/${rkey}`,
              publishedAt: overrides.publishedAt ?? '2026-01-01T00:00:00.000Z',
            },
    },
  };
}

async function seedPublication(uri = PUBLICATION, baseUrl = 'https://ex.com'): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO publications_cache_v2 (publication_uri, base_url, icon, name, theme, fonts, cached_at)
     VALUES (?, ?, NULL, ?, NULL, NULL, ?)
     ON CONFLICT(publication_uri) DO UPDATE SET base_url = excluded.base_url, cached_at = excluded.cached_at`
  )
    .bind(uri, baseUrl, 'Ex', Date.now())
    .run();
}

/** `subscriptions_cache` is keyed to a real user row. */
async function seedReader(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO users (did, handle, pds_url) VALUES (?, ?, 'https://pds.example')
     ON CONFLICT(did) DO NOTHING`
  )
    .bind(READER, 'reader.test')
    .run();
}

async function cleanup(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM documents_v2'),
    env.DB.prepare('DELETE FROM collections_v2'),
    env.DB.prepare('DELETE FROM document_authors'),
    env.DB.prepare('DELETE FROM publications_cache_v2'),
    env.DB.prepare('DELETE FROM subscriptions_cache'),
    env.DB.prepare("DELETE FROM sync_state WHERE key LIKE 'documents%'"),
  ]);
}

describe('document event apply', () => {
  const allowed = new Set([AUTHOR]);

  beforeEach(async () => {
    await cleanup();
    await seedPublication();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup();
  });

  it('creates, edits in place, and deletes', async () => {
    expect(await applyDocumentEvent(env, docEvent('a'), allowed)).toBe(true);
    let docs = await loadAuthorDocuments(env, AUTHOR);
    expect(docs.map((d) => d.title)).toEqual(['Post a']);
    expect(docs[0].canonicalUrl).toBe('https://ex.com/a');

    // An edit to the same rkey replaces the row rather than adding one — the cid
    // change is what moves the scope digest.
    expect(
      await applyDocumentEvent(
        env,
        docEvent('a', { operation: 'update', cid: 'cid-a2', title: 'Edited' }),
        allowed
      )
    ).toBe(true);
    docs = await loadAuthorDocuments(env, AUTHOR);
    expect(docs.length).toBe(1);
    expect(docs[0].title).toBe('Edited');
    expect(docs[0].recordCid).toBe('cid-a2');

    expect(await applyDocumentEvent(env, docEvent('a', { operation: 'delete' }), allowed)).toBe(
      true
    );
    expect(await loadAuthorDocuments(env, AUTHOR)).toEqual([]);
  });

  // Layer 2 of the spike defence: even if the server-side DID filter is absent,
  // broken, or briefly not yet applied (the options_update window), a foreign
  // author's event is a no-op, never a wrong row.
  it('ignores an author nobody subscribes to', async () => {
    expect(await applyDocumentEvent(env, docEvent('x', { did: OTHER }), allowed)).toBe(false);
    expect(await loadAuthorDocuments(env, OTHER)).toEqual([]);
  });

  it('ignores collections outside the document pair', async () => {
    const event = docEvent('a');
    event.commit!.collection = 'app.bsky.feed.post';
    expect(await applyDocumentEvent(env, event, allowed)).toBe(false);
  });

  it('stores and clears a reader-collection sidecar', async () => {
    const upsert: DocumentCommitEvent = {
      did: AUTHOR,
      commit: {
        operation: 'create',
        collection: 'app.standard-reader.collection',
        rkey: 'edition1',
        cid: 'cid-edition',
        record: { document: `at://${AUTHOR}/site.standard.document/edition1`, items: [] },
      },
    };
    expect(await applyDocumentEvent(env, upsert, allowed)).toBe(true);
    let row = await env.DB.prepare('SELECT rkey FROM collections_v2 WHERE author_did = ?')
      .bind(AUTHOR)
      .first();
    expect(row).not.toBeNull();

    expect(
      await applyDocumentEvent(
        env,
        { did: AUTHOR, commit: { ...upsert.commit!, operation: 'delete', record: undefined } },
        allowed
      )
    ).toBe(true);
    row = await env.DB.prepare('SELECT rkey FROM collections_v2 WHERE author_did = ?')
      .bind(AUTHOR)
      .first();
    expect(row).toBeNull();
  });

  // Layer 4: the flood a subscribed author can cause passes every filter by
  // design, so storage per author has to be bounded at the row level.
  it('evicts an author’s oldest documents past the per-author cap', async () => {
    const rows = [];
    for (let i = 0; i < MAX_DOCUMENTS_PER_AUTHOR + 5; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      rows.push(
        env.DB.prepare(
          `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, canonical_url, record_json, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
        ).bind(
          `at://${AUTHOR}/site.standard.document/doc${i}`,
          AUTHOR,
          `doc${i}`,
          `cid${i}`,
          PUBLICATION,
          Date.parse(`2026-01-${day}T00:00:00.000Z`) + i,
          JSON.stringify({ title: `Doc ${i}`, site: PUBLICATION }),
          Date.now()
        )
      );
    }
    await env.DB.batch(rows);

    const evicted = await trimAuthorDocuments(env, AUTHOR);
    expect(evicted).toBe(5);
    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM documents_v2 WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ n: number }>();
    expect(count?.n).toBe(MAX_DOCUMENTS_PER_AUTHOR);
  });
});

describe('the per-cycle apply cap (spike drill)', () => {
  const allowed = new Set([AUTHOR]);

  beforeEach(async () => {
    await cleanup();
    await seedPublication();
  });

  afterEach(cleanup);

  it('applies exactly the cap, carries the cursor, and drains the rest next cycle', async () => {
    const burst = Array.from({ length: 12 }, (_, i) =>
      docEvent(`burst${i}`, { time_us: 1_000 + i })
    );

    const first = createDocumentDrain(env, { allowed, cap: 5, cursor: '900' });
    const outcomes: string[] = [];
    for (const event of burst) outcomes.push(await first.handle(event));

    expect(first.applied).toBe(5);
    expect(first.capped).toBe(true);
    expect(outcomes.filter((o) => o === 'applied').length).toBe(5);
    // The cursor sits at the fifth event, NOT at the twelfth: the seven skipped
    // events are still ahead of it, so the next cycle replays them.
    expect(first.cursor).toBe(String(1_000 + 4));

    const afterFirst = await loadAuthorDocuments(env, AUTHOR);
    expect(afterFirst.length).toBe(5);

    // Resume from the carried cursor with the events it never saw.
    const second = createDocumentDrain(env, { allowed, cap: 100, cursor: first.cursor });
    for (const event of burst.slice(5)) await second.handle(event);
    expect(second.capped).toBe(false);
    expect(second.applied).toBe(7);
    expect(second.cursor).toBe(String(1_000 + 11));

    const all = await loadAuthorDocuments(env, AUTHOR);
    expect(all.length).toBe(12);
  });

  it('resumes partway through a group of commits sharing one time_us', async () => {
    // One `applyWrites` lands as up to 50 commits with the same time_us, and
    // Jetstream replays from the cursor inclusively. A cycle that stops inside the
    // group has to resume after what it finished, not redo the group's head
    // forever (2026-10-27: a 1,500-document import wedged the stream for a day).
    const group = Array.from({ length: 8 }, (_, i) => docEvent(`grp${i}`, { time_us: 2_000 }));
    const after = docEvent('after', { time_us: 2_001 });

    const first = createDocumentDrain(env, { allowed, cap: 3, cursor: '1_999' });
    for (const event of [...group, after]) await first.handle(event);
    expect(first.applied).toBe(3);
    expect(first.cursor).toBe('2000');
    expect(first.doneAtCursor.length).toBe(3);

    // The replay starts at the cursor, so it re-delivers the whole group.
    let cursor = first.cursor;
    let doneAtCursor = first.doneAtCursor;
    const appliedPerCycle: number[] = [];
    for (let cycle = 0; cycle < 4 && cursor !== '2001'; cycle++) {
      const drain = createDocumentDrain(env, { allowed, cap: 3, cursor, doneAtCursor });
      for (const event of [...group, after]) await drain.handle(event);
      appliedPerCycle.push(drain.applied);
      cursor = drain.cursor;
      doneAtCursor = drain.doneAtCursor;
    }
    expect(appliedPerCycle).toEqual([3, 3]);
    expect(cursor).toBe('2001');

    const all = await loadAuthorDocuments(env, AUTHOR);
    expect(all.length).toBe(9);
  });

  it('ignores a done list saved for some other cursor', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, doneAtCursor: ['x'] });
    expect(drain.doneAtCursor).toEqual([]);
  });

  it('keeps same-rkey edits in order and counts an edit as one applied event', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '1' });
    await drain.handle(docEvent('same', { time_us: 10, title: 'First' }));
    await drain.handle(
      docEvent('same', { operation: 'update', cid: 'cid-2', title: 'Second', time_us: 20 })
    );
    const docs = await loadAuthorDocuments(env, AUTHOR);
    expect(docs.length).toBe(1);
    expect(docs[0].title).toBe('Second');
    expect(drain.applied).toBe(2);
    expect(drain.cursor).toBe('20');
  });

  it('does not advance the cursor past an event it refused on the cap', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 1, cursor: '5' });
    await drain.handle(docEvent('one', { time_us: 100 }));
    const outcome = await drain.handle(docEvent('two', { time_us: 200 }));
    expect(outcome).toBe('capped');
    expect(drain.cursor).toBe('100');
  });

  it('skips a non-document collection without spending cap budget', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 1, cursor: '5' });
    const event = docEvent('post', { time_us: 50 });
    event.commit!.collection = 'app.bsky.feed.post';
    expect(await drain.handle(event)).toBe('skipped');
    expect(drain.applied).toBe(0);
    expect(drain.capped).toBe(false);
  });

  // D1 refuses every query past its per-invocation ceiling, and the drain would
  // meet that ceiling the worst possible way: a throw per event, counted as an
  // error, cursor walked past the burst. So the budget stops the cycle first, with
  // the same cursor-carry the apply cap gets.
  it('stops on the query budget before D1 would refuse the write', async () => {
    const burst = Array.from({ length: 20 }, (_, i) => docEvent(`b${i}`, { time_us: 2_000 + i }));
    // Room for a handful of events plus the flush they earn, far below `cap`.
    const drain = createDocumentDrain(env, {
      allowed,
      cap: 1_000,
      cursor: '1_000',
      queryBudget: 20,
    });
    for (const event of burst) await drain.handle(event);

    expect(drain.capped).toBe(true);
    expect(drain.cappedBy).toBe('query-budget');
    expect(drain.applied).toBeGreaterThan(0);
    expect(drain.applied).toBeLessThan(burst.length);
    expect(drain.errors).toBe(0);
    // The cursor sits at the last event it applied, so the rest replay next cycle.
    expect(drain.cursor).toBe(String(2_000 + drain.applied - 1));

    await drain.flush();
    // Nothing was lost: what it refused, the next cycle applies.
    const second = createDocumentDrain(env, { allowed, cap: 1_000, cursor: drain.cursor });
    for (const event of burst.slice(drain.applied)) await second.handle(event);
    await second.flush();
    expect(second.capped).toBe(false);
    expect((await loadAuthorDocuments(env, AUTHOR)).length).toBe(burst.length);
  });

  // One statement per applied event is what makes the budget above affordable: the
  // cap eviction and the bookkeeping ride the flush, once per author.
  it('spends one query per applied event and evicts past the cap at the flush', async () => {
    const burst = Array.from({ length: 8 }, (_, i) => docEvent(`q${i}`, { time_us: 3_000 + i }));
    const drain = createDocumentDrain(env, { allowed, cap: 100, cursor: '2_999' });
    for (const event of burst) await drain.handle(event);

    // Eight writes, the author's one kept-documents read, and the one publication
    // resolve they share — charged whole, at five subrequests, because its three
    // cross-PDS fetches come out of the same per-invocation ceiling as its two D1
    // statements.
    expect(drain.queries).toBe(burst.length + 1 + 5);
    // Bookkeeping is deferred with the trim, so nothing has stamped the author yet.
    const before = await env.DB.prepare(
      'SELECT last_event_at FROM document_authors WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ last_event_at: number | null }>();
    expect(before).toBeNull();

    await drain.flush();
    const after = await env.DB.prepare(
      'SELECT last_event_at FROM document_authors WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ last_event_at: number | null }>();
    expect(after?.last_event_at).toBeTruthy();
    // Two statements for the one author written, whatever the event count.
    expect(drain.queries).toBe(burst.length + 1 + 7);
  });

  // `last_event_at` is meant to read as "the last event we applied for this
  // author". A cycle that only deletes applies events too, and used to leave the
  // author unstamped because only the upsert path marked them.
  it('stamps an author whose cycle only deleted', async () => {
    await applyDocumentEvent(env, docEvent('gone'), allowed);
    await env.DB.prepare('UPDATE document_authors SET last_event_at = NULL WHERE author_did = ?')
      .bind(AUTHOR)
      .run();

    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '5_000' });
    expect(await drain.handle(docEvent('gone', { operation: 'delete', time_us: 5_001 }))).toBe(
      'applied'
    );
    await drain.flush();

    const row = await env.DB.prepare(
      'SELECT last_event_at FROM document_authors WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ last_event_at: number | null }>();
    expect(row?.last_event_at).toBeTruthy();
    expect((await loadAuthorDocuments(env, AUTHOR)).length).toBe(0);
  });

  // The per-author row cap is layer 4 of the spike guard. It now lands at the
  // flush rather than on every write, so the drill is: burst past the cap in one
  // cycle, and check the cycle still ends under it.
  it('holds the per-author row cap across a burst that overshoots it', async () => {
    const overshoot = 5;
    const burst = Array.from({ length: MAX_DOCUMENTS_PER_AUTHOR + overshoot }, (_, i) =>
      docEvent(`cap${String(i).padStart(3, '0')}`, {
        time_us: 4_000 + i,
        publishedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
      })
    );
    const drain = createDocumentDrain(env, { allowed, cap: burst.length, cursor: '3_999' });
    for (const event of burst) await drain.handle(event);
    await drain.flush();

    const count = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM documents_v2 WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ n: number }>();
    expect(count?.n).toBe(MAX_DOCUMENTS_PER_AUTHOR);
    // The oldest are the ones evicted, exactly as the per-event trim did.
    const oldest = await env.DB.prepare(
      'SELECT rkey FROM documents_v2 WHERE author_did = ? ORDER BY published_at ASC LIMIT 1'
    )
      .bind(AUTHOR)
      .first<{ rkey: string }>();
    expect(oldest?.rkey).toBe(`cap${String(overshoot).padStart(3, '0')}`);
  });
});

describe('an archive import from an author already at the cap', () => {
  const allowed = new Set([AUTHOR]);

  /** The author at the cap: one document a day from 2026-01-01, `kept000` oldest. */
  async function seedAtCap(): Promise<void> {
    await env.DB.batch(
      Array.from({ length: MAX_DOCUMENTS_PER_AUTHOR }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, canonical_url, record_json, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
        ).bind(
          `at://${AUTHOR}/site.standard.document/kept${String(i).padStart(3, '0')}`,
          AUTHOR,
          `kept${String(i).padStart(3, '0')}`,
          `cid${i}`,
          PUBLICATION,
          Date.UTC(2026, 0, 1) + i * 86_400_000,
          JSON.stringify({ title: `Kept ${i}`, site: PUBLICATION }),
          Date.now()
        )
      )
    );
  }

  async function storedRkeys(): Promise<string[]> {
    const { results } = await env.DB.prepare(
      'SELECT rkey FROM documents_v2 WHERE author_did = ? ORDER BY rkey'
    )
      .bind(AUTHOR)
      .all<{ rkey: string }>();
    return results.map((r) => r.rkey);
  }

  beforeEach(async () => {
    await cleanup();
    await seedPublication();
    await seedAtCap();
  });

  afterEach(cleanup);

  // 2026-11-25: a subscribed publication imported years of back catalogue. Every
  // document was older than the 100 kept, so each write was evicted by the flush,
  // and paying for them held the stream hours behind.
  it('skips writes the trim would evict, and still moves the cursor past them', async () => {
    const before = await storedRkeys();
    const archive = Array.from({ length: 50 }, (_, i) =>
      docEvent(`old${i}`, {
        time_us: 7_000 + i,
        publishedAt: new Date(Date.UTC(2019, 4, 1) + i * 86_400_000).toISOString(),
      })
    );
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '6_999' });
    for (const event of archive) expect(await drain.handle(event)).toBe('skipped');
    await drain.flush();

    expect(drain.applied).toBe(0);
    expect(drain.capped).toBe(false);
    expect(drain.cursor).toBe('7049');
    // One read for the author, not a write per document.
    expect(drain.queries).toBe(1);
    expect(await storedRkeys()).toEqual(before);
  });

  it('still writes a newer document, which evicts the oldest kept one', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '6_999' });
    expect(
      await drain.handle(
        docEvent('fresh', { time_us: 7_000, publishedAt: '2026-11-25T00:00:00.000Z' })
      )
    ).toBe('applied');
    await drain.flush();

    const rkeys = await storedRkeys();
    expect(rkeys).toContain('fresh');
    expect(rkeys).not.toContain('kept000');
    expect(rkeys.length).toBe(MAX_DOCUMENTS_PER_AUTHOR);
  });

  it('still applies an edit to a kept document, even one that backdates it', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '6_999' });
    const edit = docEvent('kept050', {
      operation: 'update',
      time_us: 7_000,
      title: 'Edited',
      publishedAt: '2019-01-01T00:00:00.000Z',
    });
    expect(await drain.handle(edit)).toBe('applied');
    await drain.flush();

    const row = await env.DB.prepare('SELECT record_json FROM documents_v2 WHERE rkey = ?')
      .bind('kept050')
      .first<{ record_json: string }>();
    expect(JSON.parse(row!.record_json).title).toBe('Edited');
  });

  it('lowers the floor when an edit backdates a kept document', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '6_999' });
    const backdate = docEvent('kept050', {
      operation: 'update',
      time_us: 7_000,
      publishedAt: '2019-01-01T00:00:00.000Z',
    });
    expect(await drain.handle(backdate)).toBe('applied');
    // Older than every original kept row but newer than the backdated one, so the
    // trim keeps it and evicts kept050 instead.
    const between = docEvent('between', {
      time_us: 7_001,
      publishedAt: '2025-12-15T00:00:00.000Z',
    });
    expect(await drain.handle(between)).toBe('applied');
    await drain.flush();

    const rkeys = await storedRkeys();
    expect(rkeys).toContain('between');
    expect(rkeys).not.toContain('kept050');
  });

  // An older document skipped *before* the delete stays missing until the reconcile
  // relists the author; the old code lost it the same way when the delete fell in a
  // later cycle, so only the same-cycle order is new.
  it('writes an older document once a delete frees a slot, not one skipped before it', async () => {
    const drain = createDocumentDrain(env, { allowed, cap: 10, cursor: '6_999' });
    const old = { publishedAt: '2019-05-01T00:00:00.000Z' };
    expect(await drain.handle(docEvent('old1', { ...old, time_us: 7_000 }))).toBe('skipped');
    expect(await drain.handle(docEvent('kept099', { operation: 'delete', time_us: 7_001 }))).toBe(
      'applied'
    );
    expect(await drain.handle(docEvent('old2', { ...old, time_us: 7_002 }))).toBe('applied');
    await drain.flush();

    const rkeys = await storedRkeys();
    expect(rkeys).toContain('old2');
    expect(rkeys).not.toContain('old1');
    expect(rkeys.length).toBe(MAX_DOCUMENTS_PER_AUTHOR);
  });
});

describe('the connect-time DID filter', () => {
  beforeEach(cleanup);
  afterEach(cleanup);

  it('sends a small author set as wantedDids URL params', () => {
    const { url, viaFrame } = buildDocumentSubscribeUrl([AUTHOR, OTHER], '1234');
    const parsed = new URL(url);
    expect(viaFrame).toBe(false);
    expect(parsed.host).toBe('jetstream2.us-east.bsky.network');
    expect(parsed.searchParams.getAll('wantedCollections')).toEqual([
      'site.standard.document',
      'app.standard-reader.collection',
    ]);
    expect(parsed.searchParams.getAll('wantedDids')).toEqual([AUTHOR, OTHER]);
    expect(parsed.searchParams.get('cursor')).toBe('1234');
  });

  it('reads from the instance it is given', () => {
    const { url } = buildDocumentSubscribeUrl([AUTHOR], '1234', {
      host: 'jetstream1.us-west.bsky.network',
    });
    expect(url.startsWith('wss://jetstream1.us-west.bsky.network/subscribe?')).toBe(true);
  });

  it('leaves the DID filter off an unfiltered cycle, at any set size', () => {
    const many = Array.from({ length: DID_URL_PARAM_LIMIT + 1 }, (_, i) => `did:plc:author${i}`);
    for (const dids of [[AUTHOR, OTHER], many]) {
      const { url, viaFrame } = buildDocumentSubscribeUrl(dids, '1234', { unfiltered: true });
      const parsed = new URL(url);
      expect(viaFrame).toBe(false);
      expect(parsed.searchParams.getAll('wantedDids')).toEqual([]);
      expect(parsed.searchParams.getAll('wantedCollections')).toEqual([
        'site.standard.document',
        'app.standard-reader.collection',
      ]);
      expect(parsed.searchParams.get('cursor')).toBe('1234');
    }
  });

  it('switches to an options_update frame past the URL limit', () => {
    const many = Array.from({ length: DID_URL_PARAM_LIMIT + 1 }, (_, i) => `did:plc:author${i}`);
    const { url, viaFrame } = buildDocumentSubscribeUrl(many);
    expect(viaFrame).toBe(true);
    expect(new URL(url).searchParams.getAll('wantedDids')).toEqual([]);
  });

  // A junk row in D1 would be rejected by Jetstream *wholesale*, closing the socket
  // and silently killing the cycle's drain — so it must never reach the filter.
  it('excludes malformed DIDs from the subscribed-author set', async () => {
    await seedReader();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/1', PUBLICATION, AUTHOR),
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/2', OTHER_PUBLICATION, 'did:'),
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, created_at)
         VALUES (?, ?, ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/3', 'https://rss.example/feed'),
    ]);

    expect(await subscribedDocumentAuthors(env)).toEqual([AUTHOR]);
  });
});

describe('backfill and reconcile', () => {
  beforeEach(async () => {
    await cleanup();
    await seedPublication();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup();
  });

  function mockPds(
    records: Array<{ rkey: string; cid: string; title: string }>,
    collections: { rkeys?: string[]; fails?: boolean } = {}
  ): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('listRecords') && url.includes('app.standard-reader.collection')) {
        if (collections.fails) return new Response('nope', { status: 503 });
        return new Response(
          JSON.stringify({
            records: (collections.rkeys ?? []).map((rkey) => ({
              uri: `at://${AUTHOR}/app.standard-reader.collection/${rkey}`,
              value: { document: `at://${AUTHOR}/site.standard.document/${rkey}`, items: [] },
            })),
          })
        );
      }
      if (url.includes('plc.directory')) {
        return new Response(
          JSON.stringify({
            id: AUTHOR,
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: 'https://pds.example',
              },
            ],
          })
        );
      }
      if (url.includes('listRecords') && url.includes('site.standard.document')) {
        return new Response(
          JSON.stringify({
            records: records.map((r) => ({
              uri: `at://${AUTHOR}/site.standard.document/${r.rkey}`,
              cid: r.cid,
              value: {
                site: PUBLICATION,
                title: r.title,
                path: `/${r.rkey}`,
                publishedAt: '2026-01-01T00:00:00.000Z',
              },
            })),
          })
        );
      }
      if (url.includes('listRecords')) return new Response(JSON.stringify({ records: [] }));
      return new Response('{}', { status: 404 });
    });
  }

  it('is idempotent and prunes what the repo no longer has', async () => {
    mockPds([
      { rkey: 'one', cid: 'cid1', title: 'One' },
      { rkey: 'two', cid: 'cid2', title: 'Two' },
    ]);

    const first = await backfillAuthorDocuments(env, AUTHOR);
    expect(first.ok).toBe(true);
    expect(first.documents).toBe(2);
    expect(first.complete).toBe(true);

    const second = await backfillAuthorDocuments(env, AUTHOR);
    expect(second.documents).toBe(2);
    const docs = await loadAuthorDocuments(env, AUTHOR);
    expect(docs.length).toBe(2);

    // A record deleted upstream while we weren't watching is the drift the
    // firehose alone can never correct.
    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }]);
    await backfillAuthorDocuments(env, AUTHOR);
    expect((await loadAuthorDocuments(env, AUTHOR)).map((d) => d.title)).toEqual(['One']);
  });

  /**
   * A PDS that pages a repo in a caller-chosen order, with a `publishedAt` per
   * record. Both are the variables the walk used to be wrong about: `listRecords`
   * order is per implementation, and rkey order is write order, which is not
   * publication order for a repo that imported an archive.
   */
  function mockOrderedPds(
    docs: Array<{ rkey: string; publishedAt: string }>,
    { pageSize = 100 }: { pageSize?: number } = {}
  ): { documentPages: number } {
    const counts = { documentPages: 0 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'plc.directory') {
        return new Response(
          JSON.stringify({
            id: AUTHOR,
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: 'https://pds.example',
              },
            ],
          })
        );
      }
      const collection = url.searchParams.get('collection');
      if (collection === 'site.standard.document') {
        counts.documentPages++;
        const page = Number(url.searchParams.get('cursor') ?? '0');
        const start = page * pageSize;
        const slice = docs.slice(start, start + pageSize);
        const more = start + slice.length < docs.length;
        return new Response(
          JSON.stringify({
            records: slice.map((d) => ({
              uri: `at://${AUTHOR}/site.standard.document/${d.rkey}`,
              cid: `cid-${d.rkey}`,
              value: {
                site: PUBLICATION,
                title: d.rkey,
                path: `/${d.rkey}`,
                publishedAt: d.publishedAt,
              },
            })),
            ...(more ? { cursor: String(page + 1) } : {}),
          })
        );
      }
      if (url.pathname.endsWith('listRecords'))
        return new Response(JSON.stringify({ records: [] }));
      return new Response('{}', { status: 404 });
    });
    return counts;
  }

  async function storedRkeys(): Promise<string[]> {
    const rows = await env.DB.prepare(
      'SELECT rkey FROM documents_v2 WHERE author_did = ? ORDER BY published_at DESC'
    )
      .bind(AUTHOR)
      .all<{ rkey: string }>();
    return (rows.results ?? []).map((r) => r.rkey);
  }

  /** A row the firehose delivered, stamped before the walk so a prune would take it. */
  async function seedFirehoseDocument(rkey: string, publishedAt: string): Promise<void> {
    const stamp = Date.now() - 60_000;
    await env.DB.prepare(
      `INSERT INTO documents_v2
         (record_uri, author_did, rkey, record_cid, site_uri, published_at, canonical_url, record_json, indexed_at, updated_at)
       VALUES (?, ?, ?, 'cid-live', ?, ?, NULL, '{"site":"","title":"Live"}', ?, ?)`
    )
      .bind(
        `at://${AUTHOR}/site.standard.document/${rkey}`,
        AUTHOR,
        rkey,
        PUBLICATION,
        new Date(publishedAt).getTime(),
        stamp,
        stamp
      )
      .run();
  }

  // The Bridgy Fed shape: `listRecords` serves *oldest* first (and rejects
  // `reverse`), so a repo past the page bound never shows the walk its newest
  // records. Pruning against that listing deleted exactly the documents the
  // firehose had gotten right — the reader-visible half of the bug.
  it('keeps what a partial listing never saw instead of pruning it', async () => {
    const total = MAX_LIST_PAGES * 100 + 100;
    const docs = Array.from({ length: total }, (_, i) => ({
      rkey: `asc${String(i).padStart(4, '0')}`,
      // Ascending: the oldest publication is served first, the newest is past the
      // page bound and unreachable.
      publishedAt: new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString(),
    }));
    await seedFirehoseDocument('live001', '2026-09-06T00:00:00.000Z');
    mockOrderedPds(docs);

    const result = await backfillAuthorDocuments(env, AUTHOR);

    expect(result.ok).toBe(true);
    // The walk could not prove it saw the whole repo, so it must not claim to have.
    expect(result.complete).toBe(false);
    const stored = await storedRkeys();
    expect(stored).toContain('live001');
    // The cap still holds — a walk that declines to prune falls back to eviction.
    expect(stored.length).toBe(MAX_DOCUMENTS_PER_AUTHOR);
  });

  // The archive-import shape: one write batch, so rkey order is meaningless, and
  // `publishedAt` spans two decades. Taking the first 100 listed kept the 2007
  // imports and dropped everything recent.
  it('keeps the newest by publication date, not the first page the PDS served', async () => {
    const archive = Array.from({ length: 120 }, (_, i) => ({
      rkey: `old${String(i).padStart(3, '0')}`,
      publishedAt: new Date(Date.UTC(2007, 0, 1) + i * 86_400_000).toISOString(),
    }));
    const recent = Array.from({ length: 30 }, (_, i) => ({
      rkey: `new${String(i).padStart(3, '0')}`,
      publishedAt: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
    }));
    // Served archive-first: every recent document is past the per-author cap in
    // listing order, and inside it in publication order.
    mockOrderedPds([...archive, ...recent]);

    const result = await backfillAuthorDocuments(env, AUTHOR);

    expect(result.ok).toBe(true);
    const stored = await storedRkeys();
    expect(stored.length).toBe(MAX_DOCUMENTS_PER_AUTHOR);
    // Every recent post is held, and the oldest imports are the ones evicted.
    for (const doc of recent) expect(stored).toContain(doc.rkey);
    expect(stored).not.toContain('old000');
    // The listing was exhaustive, so this walk is still allowed to prune and the
    // author is genuinely past the cap.
    expect(result.complete).toBe(false);
  });

  it('records the error and leaves the stored set alone when the PDS fails', async () => {
    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }]);
    await backfillAuthorDocuments(env, AUTHOR);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('boom', { status: 500 }));
    const failed = await backfillAuthorDocuments(env, AUTHOR);
    expect(failed.ok).toBe(false);
    // The reader keeps seeing what we already hold.
    expect((await loadAuthorDocuments(env, AUTHOR)).length).toBe(1);
    const author = await env.DB.prepare(
      'SELECT error_count FROM document_authors WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ error_count: number }>();
    expect(author?.error_count).toBe(1);
  });

  it('prunes a curated edition the author deleted', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO collections_v2 (author_did, rkey, record_json, indexed_at) VALUES (?, 'keep', '{}', ?)`
      ).bind(AUTHOR, Date.now()),
      env.DB.prepare(
        `INSERT INTO collections_v2 (author_did, rkey, record_json, indexed_at) VALUES (?, 'gone', '{}', ?)`
      ).bind(AUTHOR, Date.now()),
    ]);

    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }], { rkeys: ['keep'] });
    await backfillAuthorDocuments(env, AUTHOR);

    const rows = await env.DB.prepare(
      'SELECT rkey FROM collections_v2 WHERE author_did = ? ORDER BY rkey'
    )
      .bind(AUTHOR)
      .all<{ rkey: string }>();
    expect(rows.results?.map((r) => r.rkey)).toEqual(['keep']);
  });

  // An empty map from a failed fetch and an empty map from an author with no
  // editions look identical; pruning against the first would delete every curated
  // edition we hold on one blip.
  it('leaves stored editions alone when the collection listing fails', async () => {
    await env.DB.prepare(
      `INSERT INTO collections_v2 (author_did, rkey, record_json, indexed_at) VALUES (?, 'keep', '{}', ?)`
    )
      .bind(AUTHOR, Date.now())
      .run();

    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }], { fails: true });
    const result = await backfillAuthorDocuments(env, AUTHOR);
    expect(result.ok).toBe(true);

    const row = await env.DB.prepare('SELECT rkey FROM collections_v2 WHERE author_did = ?')
      .bind(AUTHOR)
      .first();
    expect(row).not.toBeNull();
  });

  it('picks never-listed subscribed authors first and re-lists them', async () => {
    await seedReader();
    await env.DB.prepare(
      `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
       VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
    )
      .bind(READER, 'at://reader/app.skyreader.feed.subscription/1', PUBLICATION, AUTHOR)
      .run();

    expect(await staleDocumentAuthors(env, 5)).toEqual([AUTHOR]);

    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }]);
    const send = vi.spyOn(env.JOBS, 'sendBatch').mockResolvedValue();
    expect(await enqueueStaleAuthors(env, 5)).toBe(1);
    const jobs = send.mock.calls.flatMap(([messages]) => [...messages].map((m) => m.body as Job));
    expect(jobs).toEqual([
      { type: 'documents.backfill', did: AUTHOR, reconcile: true, queuedAt: expect.any(Number) },
    ]);
    await runJob(env, jobs[0]);
    // A duplicate the cron queued in the same window (the walk hadn't run yet)
    // finds the author already listed and doesn't walk them again.
    const fetches = vi.mocked(globalThis.fetch).mock.calls.length;
    await runJob(env, jobs[0]);
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(fetches);
    // Freshly listed: it drops out of the stale set until the reconcile interval.
    expect(await staleDocumentAuthors(env, 5)).toEqual([]);
  });

  // The reconcile is the only self-heal in this design. An author who can never be
  // listed — deleted account, dead PDS — used to sort first on every run forever
  // (their `last_listed_at` stays NULL), so a handful of them starved it silently.
  it('yields the reconcile slot after a failed list instead of monopolising it', async () => {
    await seedReader();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/1', PUBLICATION, AUTHOR),
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/2', OTHER_PUBLICATION, OTHER),
    ]);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('gone', { status: 404 }));
    expect((await backfillAuthorDocuments(env, AUTHOR)).ok).toBe(false);

    // Inside its backoff the dead author is out of the queue, so the other one —
    // which the old ordering could never reach — gets the slot.
    expect(await staleDocumentAuthors(env, 5)).toEqual([OTHER]);

    // Held off, not abandoned: it is retried once the backoff expires.
    const later = Date.now() + authorRetryBackoffMs(1) + 1_000;
    expect(await staleDocumentAuthors(env, 5, later)).toContain(AUTHOR);
  });

  it('backs off further with each consecutive failure', () => {
    expect(authorRetryBackoffMs(1)).toBe(AUTHOR_RETRY_BASE_MS);
    expect(authorRetryBackoffMs(3)).toBe(AUTHOR_RETRY_BASE_MS * 4);
    expect(authorRetryBackoffMs(50)).toBe(AUTHOR_RETRY_MAX_MS);
  });

  // Every path that creates an atproto.documents subscription funnels through
  // this, and the same author subscribed by ten readers must cost one walk.
  it('skips a backfill for an author listed recently', async () => {
    mockPds([{ rkey: 'one', cid: 'cid1', title: 'One' }]);
    expect((await ensureAuthorDocuments(env, AUTHOR))?.ok).toBe(true);
    const callsAfterFirst = vi.mocked(globalThis.fetch).mock.calls.length;

    expect(await ensureAuthorDocuments(env, AUTHOR)).toBeNull();
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(callsAfterFirst);

    // Past the freshness window it lists again — this is also the reconcile's path.
    const later = Date.now() + BACKFILL_FRESHNESS_MS + 1_000;
    expect((await ensureAuthorDocuments(env, AUTHOR, later))?.ok).toBe(true);
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('does not retry an author inside their failure backoff', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('gone', { status: 404 }));
    expect((await ensureAuthorDocuments(env, AUTHOR))?.ok).toBe(false);
    const calls = vi.mocked(globalThis.fetch).mock.calls.length;

    expect(await ensureAuthorDocuments(env, AUTHOR)).toBeNull();
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(calls);
  });
});

// D1 refuses everything past `D1_QUERIES_PER_INVOCATION`, and a fan-out of walks is
// the one place where crossing it mutates D1 half way and then throws. So the
// per-author cost has to be a real worst case, and the fan-out has to be admitted
// against one shared ledger rather than against a per-loop rule.
describe('the backfill query budget', () => {
  it('admits a charged operation atomically', () => {
    const ledger = createQueryLedger(10);

    chargeQueries(ledger, 3);
    expect(tryChargeQueries(ledger, 7)).toBe(true);
    expect(ledger.spent).toBe(10);
    expect(tryChargeQueries(ledger, 1)).toBe(false);
    expect(ledger.spent).toBe(10);
  });

  beforeEach(async () => {
    await cleanup();
    await seedPublication();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup();
  });

  /** A PDS with `documents` documents and `collections` curated editions. */
  function mockBigPds(documents: number, collections: number): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('plc.directory')) {
        return new Response(
          JSON.stringify({
            id: AUTHOR,
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: 'https://pds.example',
              },
            ],
          })
        );
      }
      if (url.includes('listRecords') && url.includes('app.standard-reader.collection')) {
        return new Response(
          JSON.stringify({
            records: Array.from({ length: collections }, (_, i) => ({
              uri: `at://${AUTHOR}/app.standard-reader.collection/new${String(i).padStart(3, '0')}`,
              value: { document: `at://${AUTHOR}/site.standard.document/new${i}`, items: [] },
            })),
          })
        );
      }
      if (url.includes('listRecords') && url.includes('site.standard.document')) {
        return new Response(
          JSON.stringify({
            records: Array.from({ length: documents }, (_, i) => {
              const rkey = `new${String(i).padStart(3, '0')}`;
              return {
                uri: `at://${AUTHOR}/site.standard.document/${rkey}`,
                cid: `cid-${rkey}`,
                value: {
                  site: PUBLICATION,
                  title: `New ${i}`,
                  path: `/${rkey}`,
                  publishedAt: '2026-02-01T00:00:00.000Z',
                },
              };
            }),
          })
        );
      }
      if (url.includes('listRecords')) return new Response(JSON.stringify({ records: [] }));
      return new Response('{}', { status: 404 });
    });
  }

  const DID_DOCUMENT = JSON.stringify({
    id: AUTHOR,
    service: [
      {
        id: '#atproto_pds',
        type: 'AtprotoPersonalDataServer',
        serviceEndpoint: 'https://pds.example',
      },
    ],
  });

  function listedDocument(i: number) {
    const rkey = `new${String(i).padStart(3, '0')}`;
    return {
      uri: `at://${AUTHOR}/site.standard.document/${rkey}`,
      cid: `cid-${rkey}`,
      value: {
        site: PUBLICATION,
        title: `New ${i}`,
        path: `/${rkey}`,
        publishedAt: '2026-02-01T00:00:00.000Z',
      },
    };
  }

  /** What the walk actually spent on the network, by kind of request. */
  interface PdsFetchCounts {
    didDocuments: number;
    documentPages: number;
    collectionPages: number;
  }

  /**
   * A PDS that pages its document listing — a page is whatever the server chooses to
   * return, so `MAX_LIST_PAGES` fetches for one repo is a real shape, not a
   * hypothetical. Returns the per-kind counts so a test can check what the walk spent
   * rather than what it charged itself.
   */
  function mockBigPdsPaged(documents: number, collections: number, pageSize = 20): PdsFetchCounts {
    const counts: PdsFetchCounts = { didDocuments: 0, documentPages: 0, collectionPages: 0 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'plc.directory') {
        counts.didDocuments++;
        return new Response(DID_DOCUMENT);
      }
      const collection = url.searchParams.get('collection');
      if (collection === 'app.standard-reader.collection') {
        counts.collectionPages++;
        return new Response(
          JSON.stringify({
            records: Array.from({ length: collections }, (_, i) => ({
              uri: `at://${AUTHOR}/app.standard-reader.collection/new${String(i).padStart(3, '0')}`,
              value: { document: `at://${AUTHOR}/site.standard.document/new${i}`, items: [] },
            })),
          })
        );
      }
      if (collection === 'site.standard.document') {
        counts.documentPages++;
        const page = Number(url.searchParams.get('cursor') ?? '0');
        const start = page * pageSize;
        const records = Array.from(
          { length: Math.max(0, Math.min(pageSize, documents - start)) },
          (_, i) => listedDocument(start + i)
        );
        const more = start + records.length < documents;
        return new Response(
          JSON.stringify({ records, ...(more ? { cursor: String(page + 1) } : {}) })
        );
      }
      return new Response('{}', { status: 404 });
    });
    return counts;
  }

  /** Stored rows a re-list will find nothing for — the prune-heavy shape. */
  async function seedStoredDocuments(count: number): Promise<void> {
    const stamp = Date.now() - 60_000;
    await env.DB.batch(
      Array.from({ length: count }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO documents_v2
             (record_uri, author_did, rkey, record_cid, site_uri, published_at, canonical_url, record_json, indexed_at, updated_at)
           VALUES (?, ?, ?, 'cid-old', ?, ?, NULL, '{"site":"","title":"Old"}', ?, ?)`
        ).bind(
          `at://${AUTHOR}/site.standard.document/old${String(i).padStart(3, '0')}`,
          AUTHOR,
          `old${String(i).padStart(3, '0')}`,
          PUBLICATION,
          stamp,
          stamp,
          stamp
        )
      )
    );
  }

  // The shape the old constant (`MAX_DOCUMENTS_PER_AUTHOR + 12`) was three times
  // short on: a full stored set that shares nothing with the listing, so the prune
  // is as large as the write loop, plus a sidecar page to go with it.
  it('stays under the per-author cost on a prune-heavy author', async () => {
    await seedStoredDocuments(MAX_DOCUMENTS_PER_AUTHOR);
    mockBigPds(MAX_DOCUMENTS_PER_AUTHOR, 100);

    const ctx = createDocumentApplyContext(createQueryLedger());
    const result = await backfillAuthorDocuments(env, AUTHOR, ctx);

    expect(result.ok).toBe(true);
    expect(ctx.ledger.spent).toBeLessThanOrEqual(BACKFILL_QUERY_COST);
    // The whole stored set was replaced, in one statement rather than a hundred.
    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM documents_v2 WHERE author_did = ? AND rkey LIKE 'old%'"
    )
      .bind(AUTHOR)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect((await loadAuthorDocuments(env, AUTHOR)).length).toBe(MAX_DOCUMENTS_PER_AUTHOR);
  });

  /**
   * A PDS whose whole back catalogue is offloaded-body stubs (Leaflet `blobPages`, or
   * Offprint `blob`) — the shape that turns one walk into a hundred unbudgeted blob
   * fetches if nothing caps it.
   */
  function mockBlobPagesPds(
    documents: number,
    format: 'leaflet' | 'offprint' = 'leaflet'
  ): { blobFetches: number } {
    const counts = { blobFetches: 0 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'plc.directory') return new Response(DID_DOCUMENT);
      if (url.pathname.includes('getBlob')) {
        counts.blobFetches++;
        return new Response(
          JSON.stringify(
            format === 'offprint'
              ? [{ $type: 'app.offprint.block.text', plaintext: 'Full body' }]
              : [
                  {
                    $type: 'pub.leaflet.pages.linearDocument',
                    blocks: [
                      { block: { $type: 'pub.leaflet.blocks.text', plaintext: 'Full body' } },
                    ],
                  },
                ]
          )
        );
      }
      const collection = url.searchParams.get('collection');
      if (collection === 'site.standard.document') {
        return new Response(
          JSON.stringify({
            records: Array.from({ length: documents }, (_, i) => {
              const listed = listedDocument(i);
              return {
                ...listed,
                value: {
                  ...listed.value,
                  content:
                    format === 'offprint'
                      ? {
                          $type: 'app.offprint.content',
                          blob: { $type: 'blob', ref: { $link: `bafkreiitems${i}` } },
                        }
                      : {
                          $type: 'pub.leaflet.content',
                          pages: [],
                          blobPages: { ref: { $link: `bafkreipages${i}` } },
                        },
                },
              };
            }),
          })
        );
      }
      return new Response(JSON.stringify({ records: [] }));
    });
    return counts;
  }

  /** Rows whose stored body was inflated — no offloaded-body stub left in the record. */
  async function inflatedRowCount(): Promise<number> {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM documents_v2
        WHERE author_did = ?
          AND json_extract(record_json, '$.content.blobPages') IS NULL
          AND json_extract(record_json, '$.content.blob') IS NULL`
    )
      .bind(AUTHOR)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  // The per-row term the reservation didn't have: a blob fetch per document, on a walk
  // budgeted for none. Capped, the walk stays inside its reservation — and because it
  // stamps rather than re-writes a row it already inflated, the next pass spends its
  // allowance on the documents still stubbed instead of re-fetching the same ten.
  it.each(['leaflet', 'offprint'] as const)(
    'inflates a bounded number of offloaded %s bodies per walk, and converges',
    async (format) => {
      const offloaded = MAX_BLOB_INFLATIONS_PER_BACKFILL * 2;
      const counts = mockBlobPagesPds(offloaded, format);

      const first = createDocumentApplyContext(createQueryLedger());
      expect((await backfillAuthorDocuments(env, AUTHOR, first)).ok).toBe(true);
      expect(counts.blobFetches).toBe(MAX_BLOB_INFLATIONS_PER_BACKFILL);
      expect(first.ledger.spent).toBeLessThanOrEqual(BACKFILL_QUERY_COST);
      expect(await inflatedRowCount()).toBe(MAX_BLOB_INFLATIONS_PER_BACKFILL);

      const second = createDocumentApplyContext(createQueryLedger());
      expect((await backfillAuthorDocuments(env, AUTHOR, second)).ok).toBe(true);
      expect(counts.blobFetches).toBe(offloaded);
      expect(second.ledger.spent).toBeLessThanOrEqual(BACKFILL_QUERY_COST);
      // Nothing regressed: the rows inflated by the first walk are still inflated, and
      // the prune didn't take them for untouched.
      expect(await inflatedRowCount()).toBe(offloaded);
      expect((await loadAuthorDocuments(env, AUTHOR)).length).toBe(offloaded);
    }
  );

  /** Sidecars stored for the author. */
  async function storedCollections(): Promise<number> {
    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM collections_v2 WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  // A small author leaves most of the document term unspent, and the sidecars get
  // it: the flat 20 was the worst case's share, not every walk's.
  it('spends its unused headroom on sidecars rather than a flat cap', async () => {
    const editions = MAX_COLLECTION_WRITES_PER_BACKFILL + 10;
    mockBigPds(1, editions);

    const result = await backfillAuthorDocuments(env, AUTHOR);

    expect(result.ok).toBe(true);
    expect(await storedCollections()).toBe(editions);
    const author = await env.DB.prepare(
      'SELECT collections_pending FROM document_authors WHERE author_did = ?'
    )
      .bind(AUTHOR)
      .first<{ collections_pending: number }>();
    expect(author?.collections_pending).toBe(0);
  });

  // The author who does hit the cap — a full repo of curated editions, which is the
  // magazine back catalogue a subscribe-time walk exists to pull. Each walk writes
  // what it can afford; the remainder stays in the reconcile queue instead of
  // waiting a full interval, so the whole set lands over the next passes.
  it('defers the sidecars it cannot afford and requeues the author for them', async () => {
    const editions = 90;
    mockBigPdsPaged(MAX_DOCUMENTS_PER_AUTHOR, editions);
    await seedReader();
    await env.DB.prepare(
      `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
       VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
    )
      .bind(READER, 'at://reader/app.skyreader.feed.subscription/1', PUBLICATION, AUTHOR)
      .run();

    const ctx = createDocumentApplyContext(createQueryLedger());
    await backfillAuthorDocuments(env, AUTHOR, ctx);

    const first = await storedCollections();
    expect(first).toBeGreaterThanOrEqual(MAX_COLLECTION_WRITES_PER_BACKFILL);
    expect(first).toBeLessThan(editions);
    expect(ctx.ledger.spent).toBeLessThanOrEqual(BACKFILL_QUERY_COST);

    // Freshly listed, so the interval alone would park them for a week — the
    // pending sidecars are what keeps them eligible, and they are still eligible
    // only because the walk made progress.
    expect(await staleDocumentAuthors(env, 5)).toEqual([AUTHOR]);

    // Each further pass advances by at least as much again, and stops requeueing
    // once nothing is left over.
    for (let pass = 0; pass < 3 && (await staleDocumentAuthors(env, 5)).length > 0; pass++) {
      await backfillAuthorDocuments(env, AUTHOR);
    }
    expect(await storedCollections()).toBe(editions);
    expect(await staleDocumentAuthors(env, 5)).toEqual([]);
  });

  // The fan-out bound the reviewer's scenario broke: five authors sized against a
  // per-author constant that did not hold. Now the loop asks the ledger before each
  // one and leaves the rest in the queue, where they still sort to the front.
  it('retries a queued walk the batch can no longer afford, leaving the author queued', async () => {
    await seedReader();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/1', PUBLICATION, AUTHOR),
      env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
         VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
      ).bind(READER, 'at://reader/app.skyreader.feed.subscription/2', OTHER_PUBLICATION, OTHER),
    ]);
    mockBigPds(2, 0);

    // A batch ledger with room for exactly one worst-case walk.
    const ctx = createDocumentApplyContext(createQueryLedger(BACKFILL_QUERY_COST));
    await runJob(env, { type: 'documents.backfill', did: AUTHOR, reconcile: true }, ctx);
    await expect(
      runJob(env, { type: 'documents.backfill', did: OTHER, reconcile: true }, ctx)
    ).rejects.toThrow(/budget/);

    expect(ctx.ledger.spent).toBeLessThanOrEqual(ctx.ledger.limit);
    // Nothing was recorded against the author it skipped, so they are still at the
    // front of the queue rather than in a retry backoff.
    expect(await staleDocumentAuthors(env, 5)).toEqual([OTHER]);
  });

  /**
   * A PDS whose authors publish to whatever publications the test names, none of
   * them cached — so every one of them costs a resolve out of the walk's allowance.
   */
  function mockPdsWithPublications(sites: Record<string, string[]>): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.hostname === 'plc.directory') {
        return new Response(
          JSON.stringify({
            id: url.pathname.slice(1),
            service: [
              {
                id: '#atproto_pds',
                type: 'AtprotoPersonalDataServer',
                serviceEndpoint: 'https://pds.example',
              },
            ],
          })
        );
      }
      const collection = url.searchParams.get('collection');
      const repo = url.searchParams.get('repo') ?? '';
      if (url.pathname.endsWith('getRecord') && collection === 'site.standard.publication') {
        const rkey = url.searchParams.get('rkey');
        return new Response(JSON.stringify({ value: { url: `https://${rkey}.example` } }));
      }
      if (url.pathname.endsWith('listRecords') && collection === 'site.standard.document') {
        return new Response(
          JSON.stringify({
            records: (sites[repo] ?? []).map((site, i) => ({
              uri: `at://${repo}/site.standard.document/doc${i}`,
              cid: `cid-doc${i}`,
              value: { site, title: `Doc ${i}`, path: `/doc${i}` },
            })),
          })
        );
      }
      if (url.pathname.endsWith('listRecords'))
        return new Response(JSON.stringify({ records: [] }));
      return new Response('{}', { status: 404 });
    });
  }

  async function canonicalUrlOf(authorDid: string, rkey: string): Promise<string | null> {
    const row = await env.DB.prepare(
      'SELECT canonical_url FROM documents_v2 WHERE author_did = ? AND rkey = ?'
    )
      .bind(authorDid, rkey)
      .first<{ canonical_url: string | null }>();
    return row?.canonical_url ?? null;
  }

  // A loose `https://` site is its own base URL — no cache row, no PDS record. It
  // used to be charged a full resolve anyway, so five of them starved the walk's
  // allowance on requests it never made.
  it('does not spend its resolve allowance on loose https sites', async () => {
    const loose = Array.from(
      { length: MAX_SITE_RESOLVES_PER_BACKFILL + 1 },
      (_, i) => `https://loose${i}.example`
    );
    mockPdsWithPublications({
      [AUTHOR]: [...loose, `at://${AUTHOR}/site.standard.publication/pub9`],
    });

    await backfillAuthorDocuments(env, AUTHOR);

    // The one document that actually needed a resolve still got one.
    expect(await canonicalUrlOf(AUTHOR, `doc${loose.length}`)).toBe(
      `https://pub9.example/doc${loose.length}`
    );
  });

  // The allowance is per author but the context is shared by a fan-out. A
  // publication starved during one author's walk must not stay starved for the next.
  //
  // Which document gets starved follows the walk's order, and that is publication
  // date descending — these fixtures carry no `publishedAt`, so they all tie at the
  // walk's `now` and the `record_uri DESC` tie-break decides, exactly as the cap
  // eviction would. So the walk spends its resolves on doc5..doc1 and doc0 is the
  // one left holding a bare path.
  it('gives each author in a fan-out a fresh allowance for the same publication', async () => {
    const pubs = Array.from(
      { length: MAX_SITE_RESOLVES_PER_BACKFILL + 1 },
      (_, i) => `at://${AUTHOR}/site.standard.publication/pub${i}`
    );
    const starved = pubs[0];
    mockPdsWithPublications({ [AUTHOR]: pubs, [OTHER]: [starved] });

    const ctx = createDocumentApplyContext(createQueryLedger());
    await backfillAuthorDocuments(env, AUTHOR, ctx);
    // The lowest-ranked publication is past the first author's allowance: path only.
    expect(await canonicalUrlOf(AUTHOR, 'doc0')).toBe('/doc0');

    await backfillAuthorDocuments(env, OTHER, ctx);
    expect(await canonicalUrlOf(OTHER, 'doc0')).toBe('https://pub0.example/doc0');
  });

  // The listing term, counted against the network rather than against itself. A
  // walk needs the author's PDS twice — once per listing — and `resolvePdsUrl` is an
  // uncached plc.directory fetch, so without the shared memo this is 8 spent against
  // 7 charged and the whole per-author bound is off by one.
  it('resolves the author once for both of its listings', async () => {
    const counts = mockBigPdsPaged(MAX_DOCUMENTS_PER_AUTHOR, 10);

    const ctx = createDocumentApplyContext(createQueryLedger());
    const result = await backfillAuthorDocuments(env, AUTHOR, ctx);

    expect(result.ok).toBe(true);
    expect(counts.didDocuments).toBe(1);
    expect(counts.documentPages).toBe(MAX_LIST_PAGES);
    expect(counts.collectionPages).toBe(1);
    expect(counts.didDocuments + counts.documentPages + counts.collectionPages).toBe(
      BACKFILL_LIST_SUBREQUESTS
    );
    expect(ctx.ledger.spent).toBeLessThanOrEqual(BACKFILL_QUERY_COST);
  });

  // The arithmetic each fan-out is sized by, pinned: a constant edited without its
  // budget is exactly how "five authors is well under" became untrue.
  it('sizes every fan-out budget to the worst case it admits', () => {
    // The poll cycle: the drain and what it leaves the rest of the cycle. The
    // unledgered subscriptions stream keeps the headroom the walks used to share.
    expect(DOCUMENT_CYCLE_QUERY_RESERVE).toBeGreaterThanOrEqual(424);
    expect(DOCUMENT_DRAIN_QUERY_BUDGET + DOCUMENT_CYCLE_QUERY_RESERVE).toBe(
      D1_QUERIES_PER_INVOCATION
    );

    // An apply-cap override can never claim more events than the cycle can fund.
    expect(MAX_DOCUMENT_APPLY_CAP).toBe(DOCUMENT_DRAIN_QUERY_BUDGET);

    // The sidecar allowance is derived from what a walk has left, so the flat
    // constant has to be exactly what that arithmetic leaves at every other cap at
    // once — the listing, a full repo of documents, every resolve, every blob
    // inflation, the prune, the inflated-rows read, the sidecar read and the
    // bookkeeping. Raise a term without this and the "floor" silently becomes a walk
    // that overspends its own reservation.
    const worstCaseBeforeSidecars =
      BACKFILL_LIST_SUBREQUESTS +
      MAX_DOCUMENTS_PER_AUTHOR +
      MAX_SITE_RESOLVES_PER_BACKFILL * SUBREQUESTS_PER_SITE_RESOLVE +
      MAX_BLOB_INFLATIONS_PER_BACKFILL +
      // the prune, the inflated-rows read, the sidecar read
      3;
    expect(BACKFILL_QUERY_COST - worstCaseBeforeSidecars - 1).toBe(
      MAX_COLLECTION_WRITES_PER_BACKFILL
    );
  });
});

describe('walking the subscribed-author set', () => {
  const AUTHOR_A = 'did:plc:aaaaaaaaaaaaaaaa';
  const AUTHOR_B = 'did:plc:bbbbbbbbbbbbbbbb';
  const AUTHOR_C = 'did:plc:cccccccccccccccc';

  beforeEach(async () => {
    await cleanup();
    await seedReader();
    await env.DB.batch(
      [AUTHOR_A, AUTHOR_B, AUTHOR_C].map((did, i) =>
        env.DB.prepare(
          `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
           VALUES (?, ?, ?, 'atproto.documents', ?, unixepoch())`
        ).bind(
          READER,
          `at://reader/app.skyreader.feed.subscription/${i}`,
          `at://${did}/site.standard.publication/pub`,
          did
        )
      )
    );
  });

  afterEach(cleanup);

  // The shadow-compare is the gate on the read cutover, so it has to be able to
  // reach author 26 — comparing the same first page repeatedly says nothing about
  // the rest of the set.
  it('pages the whole set and reports what is left behind each page', async () => {
    const first = await subscribedDocumentAuthorPage(env, { limit: 2 });
    expect(first.dids).toEqual([AUTHOR_A, AUTHOR_B]);
    expect(first.cursor).toBe(AUTHOR_B);
    expect(first.remaining).toBe(1);

    const second = await subscribedDocumentAuthorPage(env, { limit: 2, after: first.cursor! });
    expect(second.dids).toEqual([AUTHOR_C]);
    expect(second.cursor).toBeNull();
    expect(second.remaining).toBe(0);
  });

  it('walks past a malformed DID rather than stalling on it', async () => {
    await env.DB.prepare(
      `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, source_type, subject_did, created_at)
       VALUES (?, ?, ?, 'atproto.documents', 'did:', unixepoch())`
    )
      .bind(READER, 'at://reader/app.skyreader.feed.subscription/junk', 'at://junk/pub')
      .run();

    const first = await subscribedDocumentAuthorPage(env, { limit: 1 });
    expect(first.dids).toEqual([]); // 'did:' sorts first and is dropped…
    expect(first.cursor).toBe('did:'); // …but the cursor still moves past it.
    const second = await subscribedDocumentAuthorPage(env, { limit: 10, after: first.cursor! });
    expect(second.dids).toEqual([AUTHOR_A, AUTHOR_B, AUTHOR_C]);
  });
});

describe('serveDocumentScope', () => {
  beforeEach(async () => {
    await cleanup();
    await seedPublication();
    await seedPublication(OTHER_PUBLICATION, 'https://other.example');
  });

  afterEach(cleanup);

  async function ingest(): Promise<void> {
    const allowed = new Set([AUTHOR]);
    await applyDocumentEvent(
      env,
      docEvent('a', { publishedAt: '2026-01-01T00:00:00.000Z' }),
      allowed
    );
    await applyDocumentEvent(
      env,
      docEvent('b', { publishedAt: '2026-02-01T00:00:00.000Z' }),
      allowed
    );
    await applyDocumentEvent(
      env,
      docEvent('c', { site: OTHER_PUBLICATION, publishedAt: '2026-03-01T00:00:00.000Z' }),
      allowed
    );
    // Backfill bookkeeping is what makes an empty scope "ready and empty" rather
    // than "not ingested yet".
    await env.DB.prepare(
      `INSERT INTO document_authors (author_did, last_listed_at, complete) VALUES (?, ?, 1)
       ON CONFLICT(author_did) DO UPDATE SET last_listed_at = excluded.last_listed_at, complete = 1`
    )
      .bind(AUTHOR, Date.now())
      .run();
  }

  it('serves an author newest-first, scoped to a publication', async () => {
    await ingest();
    const entry = await serveDocumentScope(env, { did: AUTHOR }, { remaining: 0 });
    expect(entry.status).toBe('ready');
    expect(entry.complete).toBe(true);
    expect(entry.documents?.map((d) => d.title)).toEqual(['Post c', 'Post b', 'Post a']);

    const scoped = await serveDocumentScope(
      env,
      { did: AUTHOR, siteUri: PUBLICATION },
      { remaining: 0 }
    );
    expect(scoped.documents?.map((d) => d.title)).toEqual(['Post b', 'Post a']);
  });

  it('short-circuits an unchanged scope on the digest', async () => {
    await ingest();
    const first = await serveDocumentScope(env, { did: AUTHOR }, { remaining: 0 });
    expect(first.digest).toBe(await digestScope(first.documents!));

    const repeat = await serveDocumentScope(
      env,
      { did: AUTHOR, since_digest: first.digest },
      { remaining: 0 }
    );
    expect(repeat.status).toBe('unchanged');
    expect(repeat.documents).toBeUndefined();

    // An edit changes the cid, so the digest misses and the full set is re-sent.
    await applyDocumentEvent(
      env,
      docEvent('a', { operation: 'update', cid: 'cid-a-edited' }),
      new Set([AUTHOR])
    );
    const afterEdit = await serveDocumentScope(
      env,
      { did: AUTHOR, since_digest: first.digest },
      { remaining: 0 }
    );
    expect(afterEdit.status).toBe('ready');
  });

  // "Ready and empty" would tell the client to clear the scope. An author we have
  // never successfully listed is an error, so the client keeps what it holds.
  it('reports an un-ingested author as an error, not an empty ready', async () => {
    const entry = await serveDocumentScope(env, { did: AUTHOR }, { remaining: 0 });
    expect(entry.status).toBe('error');
    expect(entry.documents).toEqual([]);
  });

  it('rejects a malformed DID', async () => {
    const entry = await serveDocumentScope(env, { did: 'did:' }, { remaining: 0 });
    expect(entry.status).toBe('error');
    expect(entry.error).toBe('Invalid DID');
  });

  // `complete` says "an absent record is deleted, not merely evicted". The flag on
  // the author row was set at the last successful list and the poller keeps writing
  // afterwards, so an author listed under the cap who has since published past it
  // would otherwise claim completeness while eviction drops their oldest.
  it('reports complete from the stored row count, not the last list alone', async () => {
    await ingest();
    expect((await serveDocumentScope(env, { did: AUTHOR }, { remaining: 0 })).complete).toBe(true);

    const filler = [];
    for (let i = 0; i < MAX_DOCUMENTS_PER_AUTHOR; i++) {
      filler.push(
        env.DB.prepare(
          `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, canonical_url, record_json, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
        ).bind(
          `at://${AUTHOR}/site.standard.document/fill${i}`,
          AUTHOR,
          `fill${i}`,
          `cid-fill${i}`,
          PUBLICATION,
          Date.now() - i,
          JSON.stringify({ title: `Fill ${i}`, site: PUBLICATION }),
          Date.now()
        )
      );
    }
    await env.DB.batch(filler);

    const atCap = await serveDocumentScope(env, { did: AUTHOR }, { remaining: 0 });
    expect(atCap.status).toBe('ready');
    expect(atCap.complete).toBe(false);
  });

  // The row's stored URL is the durable one. A publication `getRecord` blip writes
  // a five-minute negative cache entry; without the fallback every document of that
  // publication serves a bare relative path for the duration.
  it('falls back to the stored canonical URL while the publication will not resolve', async () => {
    await ingest();
    await env.DB.prepare(
      'UPDATE publications_cache_v2 SET base_url = NULL, cached_at = ? WHERE publication_uri = ?'
    )
      .bind(Date.now(), PUBLICATION)
      .run();

    const entry = await serveDocumentScope(
      env,
      { did: AUTHOR, siteUri: PUBLICATION },
      {
        remaining: 0,
      }
    );
    expect(entry.documents?.map((d) => d.canonicalUrl)).toEqual([
      'https://ex.com/b',
      'https://ex.com/a',
    ]);

    const single = await serveSingleDocument(env, `at://${AUTHOR}/site.standard.document/a`);
    expect(single?.canonicalUrl).toBe('https://ex.com/a');
  });
});

describe('the read rollout gate', () => {
  beforeEach(async () => {
    await cleanup();
    await seedPublication();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanup();
  });

  function batchRequest(body: unknown): Request {
    return new Request('https://api.example/api/v2/documents/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // The cap is sized from burst shape, but it also has to fit the Worker's
  // per-invocation subrequest budget — an override typed past that would make the
  // drain fail quietly, dropping the events the cap exists to protect.
  it('clamps an apply-cap override to the subrequest budget', async () => {
    await setDocumentFlag(env, DOCUMENTS_APPLY_CAP_KEY, '5000');
    expect((await readDocumentFlags(env)).applyCap).toBe(MAX_DOCUMENT_APPLY_CAP);

    await setDocumentFlag(env, DOCUMENTS_APPLY_CAP_KEY, '120');
    expect((await readDocumentFlags(env)).applyCap).toBe(120);
  });

  it('defaults to the proxy and switches to D1 on the flag', async () => {
    expect((await readDocumentFlags(env)).serveFromD1).toBe(false);

    const allowed = new Set([AUTHOR]);
    await applyDocumentEvent(env, docEvent('a'), allowed);
    await env.DB.prepare(
      `INSERT INTO document_authors (author_did, last_listed_at, complete) VALUES (?, ?, 1)
       ON CONFLICT(author_did) DO UPDATE SET last_listed_at = excluded.last_listed_at, complete = 1`
    )
      .bind(AUTHOR, Date.now())
      .run();

    const proxyFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ authors: [{ did: AUTHOR, status: 'ready', documents: [] }] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const viaProxy = await handleV2BatchDocumentFetch(
      batchRequest({ documents: [{ did: AUTHOR }] }),
      env as Env,
      SESSION
    );
    expect(proxyFetch).toHaveBeenCalled();
    expect(((await viaProxy.json()) as { authors: unknown[] }).authors.length).toBe(1);

    proxyFetch.mockClear();
    await setDocumentFlag(env, DOCUMENTS_V2_ENABLED_KEY, '1');

    const viaD1 = await handleV2BatchDocumentFetch(
      batchRequest({ documents: [{ did: AUTHOR }] }),
      env as Env,
      SESSION
    );
    const body = (await viaD1.json()) as {
      authors: Array<{ status: string; documents?: Array<{ title: string; read?: boolean }> }>;
    };
    expect(proxyFetch).not.toHaveBeenCalled();
    expect(body.authors[0].status).toBe('ready');
    expect(body.authors[0].documents?.map((d) => d.title)).toEqual(['Post a']);
    // The per-user read annotation is applied to the D1 path exactly as before.
    expect(body.authors[0].documents?.[0].read).toBe(false);
  });

  // The batch precheck answers unchanged scopes from one query of raw
  // (record_uri, record_cid) pairs instead of ~4 per-scope loads. It must
  // reproduce serveDocumentScope's digest exactly: a served digest echoed back
  // is unchanged, an edit misses again, and a scoped request hashes only its
  // publication's rows.
  it('round-trips the digest through the batch fast path', async () => {
    const allowed = new Set([AUTHOR]);
    await seedPublication(OTHER_PUBLICATION, 'https://other.example');
    await applyDocumentEvent(env, docEvent('a'), allowed);
    await applyDocumentEvent(env, docEvent('b', { site: OTHER_PUBLICATION }), allowed);
    await env.DB.prepare(
      `INSERT INTO document_authors (author_did, last_listed_at, complete) VALUES (?, ?, 1)
       ON CONFLICT(author_did) DO UPDATE SET last_listed_at = excluded.last_listed_at, complete = 1`
    )
      .bind(AUTHOR, Date.now())
      .run();
    await setDocumentFlag(env, DOCUMENTS_V2_ENABLED_KEY, '1');

    type Entry = { status: string; digest?: string; siteUri?: string };
    const serve = async (documents: unknown[]): Promise<Entry[]> => {
      const res = await handleV2BatchDocumentFetch(
        batchRequest({ documents }),
        env as Env,
        SESSION
      );
      return ((await res.json()) as { authors: Entry[] }).authors;
    };

    const [unscoped, scoped] = await serve([
      { did: AUTHOR },
      { did: AUTHOR, siteUri: PUBLICATION },
    ]);
    expect(unscoped.status).toBe('ready');
    expect(scoped.status).toBe('ready');
    expect(scoped.digest).not.toBe(unscoped.digest);

    const repeat = await serve([
      { did: AUTHOR, since_digest: unscoped.digest },
      { did: AUTHOR, siteUri: PUBLICATION, since_digest: scoped.digest },
    ]);
    expect(repeat.map((e) => e.status)).toEqual(['unchanged', 'unchanged']);

    // An edit moves the digest: the edited scope re-serves, the other stays put.
    await applyDocumentEvent(env, docEvent('a', { operation: 'update', cid: 'cid-a2' }), allowed);
    const afterEdit = await serve([
      { did: AUTHOR, since_digest: unscoped.digest },
      { did: AUTHOR, siteUri: OTHER_PUBLICATION, since_digest: scoped.digest },
    ]);
    expect(afterEdit[0].status).toBe('ready');
    expect(afterEdit[1].status).toBe('ready'); // different scope than its digest → miss
  });

  // Inflating an offloaded body rewrites the stored record under the same cid. A
  // digest over (uri, cid) alone stayed put, so a reader who had cached the stub
  // was told `unchanged` and never saw the article. Checked through the batch
  // route so the column-based pre-check and the parsed-record slow path agree.
  it('moves the digest when an offloaded body is inflated under the same cid', async () => {
    await env.DB.prepare(
      `INSERT INTO document_authors (author_did, last_listed_at, complete) VALUES (?, ?, 1)
       ON CONFLICT(author_did) DO UPDATE SET last_listed_at = excluded.last_listed_at, complete = 1`
    )
      .bind(AUTHOR, Date.now())
      .run();
    await setDocumentFlag(env, DOCUMENTS_V2_ENABLED_KEY, '1');

    const uri = `at://${AUTHOR}/site.standard.document/offloaded`;
    const base = { site: PUBLICATION, title: 'Long post', path: '/offloaded' };
    const stub = {
      ...base,
      content: { $type: 'app.offprint.content', blob: { ref: { $link: 'bafkreiitems' } } },
    };
    const noInflations = createDocumentApplyContext(createQueryLedger());
    noInflations.blobInflations = 0;
    await upsertDocument(env, AUTHOR, uri, 'cid-long', stub, Date.now(), noInflations);

    type Entry = { status: string; digest?: string };
    const serve = async (since_digest?: string): Promise<Entry> => {
      const res = await handleV2BatchDocumentFetch(
        batchRequest({ documents: [{ did: AUTHOR, since_digest }] }),
        env as Env,
        SESSION
      );
      return ((await res.json()) as { authors: Entry[] }).authors[0];
    };

    const first = await serve();
    expect(first.status).toBe('ready');
    expect((await serve(first.digest)).status).toBe('unchanged');

    const inflated = {
      ...base,
      content: {
        $type: 'app.offprint.content',
        items: [{ $type: 'app.offprint.block.text', plaintext: 'Full body' }],
      },
    };
    await upsertDocument(env, AUTHOR, uri, 'cid-long', inflated);
    const afterInflate = await serve(first.digest);
    expect(afterInflate.status).toBe('ready');

    // A replay of the stub whose inflation fails again leaves the article alone.
    await upsertDocument(env, AUTHOR, uri, 'cid-long', stub, Date.now(), noInflations);
    expect((await serve(afterInflate.digest)).status).toBe('unchanged');
    const row = await env.DB.prepare(
      'SELECT body_offloaded, record_json FROM documents_v2 WHERE record_uri = ?'
    )
      .bind(uri)
      .first<{ body_offloaded: number; record_json: string }>();
    expect(row?.body_offloaded).toBe(0);
    expect(row?.record_json).toContain('Full body');

    // A new cid is a real edit, stub or not.
    await upsertDocument(env, AUTHOR, uri, 'cid-long-2', stub, Date.now(), noInflations);
    expect((await serve(afterInflate.digest)).status).toBe('ready');
  });

  // A never-ingested author must keep serving `error` even when the client sends
  // a digest — the precheck skips zero-row scopes precisely so it can't claim
  // `unchanged` over an answer that depends on document_authors bookkeeping.
  it('leaves a zero-row scope to the slow path, digest or not', async () => {
    await setDocumentFlag(env, DOCUMENTS_V2_ENABLED_KEY, '1');
    const res = await handleV2BatchDocumentFetch(
      batchRequest({ documents: [{ did: OTHER, since_digest: 'stale' }] }),
      env as Env,
      SESSION
    );
    const { authors } = (await res.json()) as { authors: Array<{ status: string }> };
    expect(authors[0].status).toBe('error');
  });

  it('serves a single document from D1 when the gate is on', async () => {
    await applyDocumentEvent(env, docEvent('single'), new Set([AUTHOR]));
    await setDocumentFlag(env, DOCUMENTS_V2_ENABLED_KEY, '1');
    const uri = `at://${AUTHOR}/site.standard.document/single`;

    expect((await serveSingleDocument(env, uri))?.title).toBe('Post single');

    const res = await handleV2GetDocument(
      new Request(`https://api.example/api/v2/documents/get?uri=${encodeURIComponent(uri)}`),
      env as Env,
      SESSION
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { document: { title: string; read: boolean } };
    expect(body.document.title).toBe('Post single');
    expect(body.document.read).toBe(false);
  });
});
