import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDeleteAccount } from '../src/routes/account';
import { ingestBatch } from '../src/routes/ingest';
import { itemBodyKey } from '../src/routes/item-bodies';
import { mcpOAuthApi, mcpUserId } from '../src/routes/mcp';
import {
  READER_TABLES,
  beginAccountDeletion,
  forgetFeeds,
  isAccountBeingDeleted,
  restartStaleAccountDeletions,
  runAccountDeletion,
} from '../src/services/account-deletion';
import { scanGraphFollows } from '../src/services/atmosphere-graph-import';
import type { Job } from '../src/services/jobs';
import {
  getDisabledLinkblogAuthors,
  getLinkblogVisibility,
  getPageHiddenAuthors,
  linkblogBaseUrl,
} from '../src/services/linkblog-sync';
import { searchIndexStub } from '../src/services/search-index';
import type { Env, Session } from '../src/types';

const DID = 'did:plc:deleteme';
const OTHER = 'did:plc:deletemenot'; // DID is a prefix of it, so prefixes must stop at '/'

/** Columns that name someone, but not the reader whose row it is. */
const NOT_THE_READER = [
  'account_deletions.did', // the deletion itself, removed last
  'users.did', // removed last
  'shares.reshare_of_author_did',
  'subscriptions_cache.subject_did',
  'inapp_follows.following_did',
  'social_read_positions_cache.author_did',
  'follow_link_shares.sharer_did',
  // Public records read off the network, kept for whoever follows them.
  'documents.author_did',
  'documents_v2.author_did',
  'collections_v2.author_did',
  'document_authors.author_did',
  'publications_cache.author_did',
  'room_snapshots.owner_did',
  'semble_connections.curator_did',
];

/** The queue, kept instead of sent, so a test runs the hops itself. */
let queued: Job[];
let testEnv: Env;
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

async function runQueued(): Promise<number> {
  let hops = 0;
  for (let job = queued.shift(); job; job = queued.shift()) {
    if (job.type === 'feeds.forget') await forgetFeeds(testEnv, job);
    else if (job.type === 'account.delete') await runAccountDeletion(testEnv, job);
    else throw new Error(`unexpected job ${job.type}`);
    if (++hops > 100) throw new Error('the deletion never finishes');
  }
  return hops;
}

const run = (sql: string, ...args: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...args)
    .run();
const count = async (table: string, column: string, did: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
    .bind(did)
    .first<{ n: number }>())!.n;

/** One row in `table` for `did`, with something in every column that must have it. */
async function addRow(table: string, column: string, did: string) {
  const columns = await env.DB.prepare(`SELECT * FROM pragma_table_info('${table}')`).all<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
  }>();
  const wanted = columns.results.filter(
    (c) =>
      c.name === column ||
      ((c.notnull || (c.pk && c.type !== 'INTEGER')) && c.dflt_value === null && c.name !== 'seq')
  );
  const values = wanted.map((c) =>
    c.name === column ? did : c.type === 'INTEGER' ? 1 : `${did}:${table}:${c.name}`
  );
  await run(
    `INSERT INTO ${table} (${wanted.map((c) => c.name).join(', ')})
     VALUES (${wanted.map(() => '?').join(', ')})`,
    ...values
  );
}

async function addUser(did: string) {
  await run(
    `INSERT INTO users (did, handle, pds_url, registered_at) VALUES (?, ?, 'https://pds.test', 1)`,
    did,
    `${did.split(':')[2]}.test`
  );
}

const session = { did: DID, handle: 'deleteme.test' } as Session;
const request = (confirm: unknown = 'DELETE') =>
  new Request('http://localhost/api/account/delete', {
    method: 'POST',
    body: JSON.stringify({ confirm }),
  });

/** Polar's answers: the subscriptions it lists, and what revoking one gets. */
function polar(items: { id: string; status: string }[], revoke = new Response('{}')) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.polar.sh/')) throw new Error(`unexpected fetch ${url}`);
    return init?.method === 'DELETE' ? revoke.clone() : Response.json({ items });
  });
}

beforeEach(async () => {
  for (const [table, column] of READER_TABLES) {
    await run(`DELETE FROM ${table} WHERE ${column} IN (?, ?)`, DID, OTHER);
  }
  await run('DELETE FROM users WHERE did IN (?, ?)', DID, OTHER);
  await run('DELETE FROM account_deletions');
  await run('DELETE FROM feed_items');
  await run('DELETE FROM feeds');
  queued = [];
  waits.length = 0;
  testEnv = {
    ...env,
    JOBS: {
      sendBatch: async (batch: { body: Job }[]) => {
        queued.push(...batch.map((m) => m.body));
      },
    },
  } as unknown as Env;
  await addUser(DID);
  await addUser(OTHER);
});

describe('what a deletion covers', () => {
  it('knows every table that holds rows about a reader', async () => {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*'"
    ).all<{ name: string }>();
    const known = new Set([...READER_TABLES.map(([t, c]) => `${t}.${c}`), ...NOT_THE_READER]);
    const found: string[] = [];
    for (const { name } of tables.results) {
      const columns = await env.DB.prepare(`SELECT name FROM pragma_table_info('${name}')`).all<{
        name: string;
      }>();
      const dids = columns.results.filter((c) => c.name === 'did' || c.name.endsWith('_did'));
      found.push(...dids.map((c) => `${name}.${c.name}`));
    }
    // Something new here? Add it to READER_TABLES, or say above why it isn't the reader's.
    expect(found.filter((name) => !known.has(name))).toEqual([]);
    expect([...known].filter((name) => !found.includes(name))).toEqual([]);
  });

  it("empties every one of them, and leaves another reader's alone", async () => {
    for (const [table, column] of READER_TABLES) {
      await addRow(table, column, DID);
      await addRow(table, column, OTHER);
    }
    await beginAccountDeletion(testEnv, DID);
    await runQueued();
    for (const [table, column] of READER_TABLES) {
      expect(await count(table, column, DID), table).toBe(0);
      expect(await count(table, column, OTHER), table).toBeGreaterThan(0);
    }
    expect(await count('users', 'did', DID)).toBe(0);
    expect(await count('users', 'did', OTHER)).toBe(1);
    expect(await isAccountBeingDeleted(env, DID)).toBe(false);
  });

  it('deletes feeds only this reader had, and no shared ones', async () => {
    const feeds = {
      newsletter: 'newsletter:inbox-1/a@b.test',
      likes: `bsky-likes:${DID}`,
      push: `push:${DID}/abc`,
      keptPrivate: 'https://feeds.test/mine',
      signed: 'https://feeds.test/?token=mine',
    };
    const kept = [
      'newsletter:inbox-10/a@b.test',
      `bsky-likes:${OTHER}`,
      `push:${OTHER}/abc`,
      'https://feeds.test/shared-private',
      'https://feeds.test/public',
    ];
    for (const feedUrl of [...Object.values(feeds), ...kept]) {
      await run('INSERT INTO feeds (feed_url) VALUES (?)', feedUrl);
      await run(
        `INSERT INTO feed_items (feed_url, guid, item_json, published_at, first_seen_at, content_hash)
         VALUES (?, 'g', '{}', 1, 1, 'h')`,
        feedUrl
      );
      await env.ITEM_BODIES!.put(await itemBodyKey(feedUrl, 'g'), 'body');
    }
    await run(
      `INSERT INTO newsletter_inboxes (user_did, inbox_id, address_token, created_at)
       VALUES (?, 'inbox-1', 'tok', 1)`,
      DID
    );
    const subscribe = (did: string, feedUrl: string, keepPrivate: number) =>
      run(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, created_at, keep_private)
         VALUES (?, ?, ?, 1, ?)`,
        did,
        `at://${did}/${feedUrl}`,
        feedUrl,
        keepPrivate
      );
    await subscribe(DID, feeds.keptPrivate, 1);
    await subscribe(DID, feeds.signed, 0);
    await subscribe(DID, 'https://feeds.test/shared-private', 1);
    await subscribe(OTHER, 'https://feeds.test/shared-private', 0);
    await subscribe(DID, 'https://feeds.test/public', 0);

    await beginAccountDeletion(testEnv, DID);
    // Mail stops at once, while the job still has the inbox to go by.
    expect(
      await env.DB.prepare("SELECT 1 FROM newsletter_inboxes WHERE address_token = 'tok'").first()
    ).toBeNull();
    await runQueued();

    for (const table of ['feeds', 'feed_items']) {
      const left = await env.DB.prepare(`SELECT feed_url FROM ${table}`).all<{
        feed_url: string;
      }>();
      expect(left.results.map((r) => r.feed_url).sort()).toEqual([...kept].sort());
    }
    expect(await env.ITEM_BODIES!.head(await itemBodyKey(feeds.newsletter, 'g'))).toBeNull();
    expect(await env.ITEM_BODIES!.head(await itemBodyKey(kept[0], 'g'))).not.toBeNull();
  });

  it('deletes private feeds again when the crawler brings them back', async () => {
    const feedUrl = 'https://feeds.test/?token=mine';
    const subscribe = (did: string) =>
      run(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, created_at)
         VALUES (?, ?, ?, 1)`,
        did,
        `at://${did}/sub`,
        feedUrl
      );
    const left = async () =>
      (await env.DB.prepare('SELECT count(*) AS n FROM feeds').first<{ n: number }>())!.n;
    await subscribe(DID);
    await beginAccountDeletion(testEnv, DID);
    await runAccountDeletion(testEnv, queued.shift() as Extract<Job, { type: 'account.delete' }>);
    while (queued[0]?.type === 'account.delete')
      await runAccountDeletion(testEnv, queued.shift() as never);
    const later = queued.find((job) => job.type === 'feeds.forget')!;
    expect(later).toMatchObject({ feedUrls: [feedUrl] });

    await ingestBatch(testEnv, [{ feedUrl }], []);
    expect(await left()).toBe(1);
    await forgetFeeds(testEnv, later as Extract<Job, { type: 'feeds.forget' }>);
    expect(await left()).toBe(0);

    // Someone follows it now, so it's theirs.
    await subscribe(OTHER);
    await ingestBatch(testEnv, [{ feedUrl }], []);
    await forgetFeeds(testEnv, later as Extract<Job, { type: 'feeds.forget' }>);
    expect(await left()).toBe(1);
  });

  it('deletes kept files, connected apps and the search index', async () => {
    const files = env.SAVED_FILES!;
    const keys = (did: string) => [
      `pdf/${did}/a.pdf`,
      `epub/${did}/a.epub`,
      `images/${did}/a/b`,
      `snapshots/${did}/a/b.html`,
      `staged/epub/${did}/a.epub`,
    ];
    for (const key of [...keys(DID), ...keys(OTHER)]) await files.put(key, 'x');
    for (const id of Array.from({ length: 12 }, (_, i) => `g${i}`)) {
      const userId = mcpUserId(DID);
      const grant = { id, clientId: 'c', userId, scope: [], metadata: {}, createdAt: 1 };
      await env.OAUTH_KV.put(`grant:${userId}:${id}`, JSON.stringify(grant));
      await env.OAUTH_KV.put(`token:${userId}:${id}:t`, '{}');
    }
    const index = searchIndexStub(env, DID);
    await index.nudge(DID);
    expect((await index.stats()).did).toBe(DID);

    await beginAccountDeletion(testEnv, DID);
    await runQueued();

    for (const key of keys(DID)) expect(await files.head(key), key).toBeNull();
    for (const key of keys(OTHER)) expect(await files.head(key), key).not.toBeNull();
    const grants = await mcpOAuthApi(env, 'https://skyreader.app').listUserGrants(mcpUserId(DID));
    expect(grants.items).toEqual([]);
    expect((await env.OAUTH_KV.list({ prefix: `token:${mcpUserId(DID)}` })).keys).toEqual([]);
    expect((await index.stats()).did).toBeNull();
  });

  it('works through a library bigger than one hop', async () => {
    await run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30000)
       INSERT INTO item_labels_cache (user_did, item_key, item_type, label, rkey, record_uri, created_at, updated_at)
       SELECT ?1, 'k' || i, 'article', 'read', 'r' || i, 'at://' || i, 1, 1 FROM n`,
      DID
    );
    await beginAccountDeletion(testEnv, DID);
    expect(await runQueued()).toBeGreaterThan(1);
    expect(await count('item_labels_cache', 'user_did', DID)).toBe(0);
  });
});

describe('a deletion in progress', () => {
  it('forgets the private space before the saves, so no pass empties it', async () => {
    await addRow('spaces_mirror_state', 'user_did', DID);
    await addRow('spaces_backfill_runs', 'user_did', DID);
    await addRow('saved_articles', 'user_did', DID);
    await beginAccountDeletion(testEnv, DID);
    expect(await count('spaces_mirror_state', 'user_did', DID)).toBe(0);
    expect(await count('spaces_backfill_runs', 'user_did', DID)).toBe(0);
    expect(await count('saved_articles', 'user_did', DID)).toBe(1);
  });

  it('leaves an account made again since alone', async () => {
    await beginAccountDeletion(testEnv, DID);
    const late = { ...queued[0] } as Extract<Job, { type: 'account.delete' }>;
    await runQueued();
    await addUser(DID);
    await addRow('saved_articles', 'user_did', DID);
    await runAccountDeletion(testEnv, late);
    expect(await count('saved_articles', 'user_did', DID)).toBe(1);
    expect(await count('users', 'did', DID)).toBe(1);
  });

  it('leaves nothing a private-space pass noted while the job ran', async () => {
    // Added once the saves go, by a pass still running, after that table was emptied.
    await run(
      `CREATE TRIGGER late_pass AFTER DELETE ON saved_articles BEGIN
         INSERT OR REPLACE INTO spaces_mirror_state (user_did, rkey, cid, d1_cid, seen_at)
         VALUES (OLD.user_did, 'late', 'c', 'c', 1); END`
    );
    try {
      await addRow('saved_articles', 'user_did', DID);
      await beginAccountDeletion(testEnv, DID);
      await runQueued();
      expect(await count('spaces_mirror_state', 'user_did', DID)).toBe(0);
    } finally {
      await run('DROP TRIGGER late_pass');
    }
  });

  it("isn't undone by a follow scan that was already queued", async () => {
    await beginAccountDeletion(testEnv, DID);
    await runQueued();
    await scanGraphFollows(testEnv, DID, true);
    expect(await count('atmosphere_graph_scans', 'user_did', DID)).toBe(0);
  });

  it('is started again by the cron once it goes quiet', async () => {
    const now = Date.now();
    await beginAccountDeletion(testEnv, DID, now);
    queued = []; // the job was lost
    expect(await restartStaleAccountDeletions(testEnv, now + 60_000)).toBe(0);
    expect(await restartStaleAccountDeletions(testEnv, now + 31 * 60_000)).toBe(1);
    await runQueued();
    expect(await count('users', 'did', DID)).toBe(0);
  });
});

describe('POST /api/account/delete', () => {
  it('needs a session, and the typed confirmation', async () => {
    const anonymous = await SELF.fetch(request());
    expect(anonymous.status).toBe(401);
    const unconfirmed = await handleDeleteAccount(request('yes'), testEnv, session, ctx);
    expect(unconfirmed.status).toBe(400);
    expect(await isAccountBeingDeleted(env, DID)).toBe(false);
  });

  it('ends a paid plan, then signs the reader out', async () => {
    await run("UPDATE users SET polar_customer_id = 'cus' WHERE did = ?", DID);
    await addRow('sessions', 'did', DID);
    const fetched = polar([
      { id: 'sub-late', status: 'past_due' },
      { id: 'sub-old', status: 'canceled' },
    ]);
    const response = await handleDeleteAccount(request(), testEnv, session, ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('Set-Cookie')).toMatch(/^session_id=;/);
    const revoked = fetched.mock.calls.filter(([, init]) => init?.method === 'DELETE');
    expect(revoked.map(([url]) => String(url))).toEqual([
      'https://api.polar.sh/v1/subscriptions/sub-late',
    ]);
    expect(await count('sessions', 'did', DID)).toBe(0);
    expect(await isAccountBeingDeleted(env, DID)).toBe(true);
    expect(queued).toEqual([{ type: 'account.delete', did: DID, step: 0 }]);
    await Promise.all(waits);
  });

  it("deletes nothing when a paid plan can't be ended", async () => {
    await run("UPDATE users SET polar_customer_id = 'cus' WHERE did = ?", DID);
    await addRow('sessions', 'did', DID);
    polar(
      [{ id: 'sub', status: 'active' }],
      Response.json({ error: 'insufficient_scope' }, { status: 403 })
    );
    const response = await handleDeleteAccount(request(), testEnv, session, ctx);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'billing_failed' });
    expect(await count('sessions', 'did', DID)).toBe(1);
    expect(await isAccountBeingDeleted(env, DID)).toBe(false);
  });

  it('counts a plan that already ended as ended', async () => {
    await run("UPDATE users SET polar_customer_id = 'cus' WHERE did = ?", DID);
    polar(
      [{ id: 'sub', status: 'active' }],
      Response.json({ error: 'AlreadyCanceledSubscription' }, { status: 403 })
    );
    expect((await handleDeleteAccount(request(), testEnv, session, ctx)).status).toBe(200);
  });

  it('deletes nothing when a live plan can’t be ended, even one its webhook hasn’t told us of', async () => {
    polar([{ id: 'sub', status: 'active' }], new Response('{}', { status: 500 }));
    expect((await handleDeleteAccount(request(), testEnv, session, ctx)).status).toBe(502);
    expect(await isAccountBeingDeleted(env, DID)).toBe(false);
  });

  it("doesn't hold up someone who never paid when Polar is down", async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    expect((await handleDeleteAccount(request(), testEnv, session, ctx)).status).toBe(200);
  });
});

describe('the public linkblog page', () => {
  it('goes with the account, even where the reader had hidden nothing', async () => {
    expect(await getLinkblogVisibility(env, DID)).toEqual({ disabled: false, pageHidden: false });
    await beginAccountDeletion(testEnv, DID);
    await runQueued();
    expect((await getLinkblogVisibility(env, DID)).disabled).toBe(true);
    expect(await getDisabledLinkblogAuthors(env, [DID, OTHER])).toEqual([DID]);
    expect(await getPageHiddenAuthors(env, [DID, OTHER])).toEqual([DID]);
  });

  it("takes its address off its followers' subscriptions", async () => {
    await run(
      `INSERT INTO subscriptions_cache (user_did, record_uri, source_type, feed_url, subject_did, site_url, created_at)
       VALUES (?, 'at://follow', 'atproto.documents', 'at://pub', ?, ?, 1)`,
      OTHER,
      DID,
      linkblogBaseUrl(env, DID)
    );
    await beginAccountDeletion(testEnv, DID);
    await runQueued();
    const row = await env.DB.prepare(
      "SELECT site_url FROM subscriptions_cache WHERE record_uri = 'at://follow'"
    ).first<{ site_url: string | null }>();
    expect(row).toEqual({ site_url: null });
  });
});
