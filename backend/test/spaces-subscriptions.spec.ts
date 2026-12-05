import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { syncSubscriptions } from '../src/services/subscription-sync';
import { clearSpaceCapabilityCache } from '../src/services/spaces/mirror';
import { SpacesClient, type XrpcCall } from '../src/services/spaces/client';
import { SpaceXrpcError } from '../src/services/spaces/transport';
import {
  SpaceSubscriptionStore,
  claimSpaceSync,
  countUnbackedSubscriptions,
  readSpaceState,
  subscriptionTarget,
} from '../src/services/spaces/subscription-store';
import {
  GRANULAR_SCOPES,
  SAVED_SPACE_SCOPE,
  SUBSCRIPTIONS_SPACE_SCOPE,
  buildRequestedScopes,
  clientMetadataScopes,
} from '../src/config/scopes';
import type { Session } from '../src/types';

// The private subscriptions space: the public sync's merge, run against a space,
// plus the removals the firehose answers for the public repo.

const rekeySql = Object.values(
  import.meta.glob('../migrations/0140_subscription_record_uris.sql', {
    query: '?raw',
    eager: true,
    import: 'default',
  }) as Record<string, string>
)[0];

const DID = 'did:plc:subsspace';
const COLLECTION = 'app.skyreader.feed.subscription';
const WITH_SPACE = `${GRANULAR_SCOPES} ${SUBSCRIPTIONS_SPACE_SCOPE}`;

const session: Session = {
  did: DID,
  handle: 'subs.bsky.social',
  pdsUrl: 'https://pds.test',
  accessToken: 'tok',
  refreshToken: 'rtok',
  dpopPrivateKey: '{}',
  expiresAt: Date.now() + 3_600_000,
  grantedScopes: WITH_SPACE,
};

/** A record's CID in the fake: moves whenever the record's content does. */
function cidOf(rkey: string, value: unknown): string {
  let h = 0;
  for (const ch of JSON.stringify(value)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return `cid-${rkey}-${(h >>> 0).toString(36)}`;
}

/** An in-memory spaces PDS holding one reader's records. */
function fakeSpace(
  opts: { exists?: boolean; unsupported?: boolean; onList?: () => Promise<void> } = {}
) {
  let exists = opts.exists ?? true;
  const records = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  const call: XrpcCall = async <T>(method: 'GET' | 'POST', endpoint: string, body?: unknown) => {
    const nsid = endpoint.split('?')[0];
    calls.push(nsid);
    if (opts.unsupported)
      throw new SpaceXrpcError('Method Not Implemented', 'MethodNotImplemented', 501);
    const input = (body ?? {}) as { rkey?: string; record?: Record<string, unknown> };
    switch (nsid) {
      case 'com.atproto.space.getSpace':
        if (!exists) throw new SpaceXrpcError('Space not found', 'SpaceNotFound', 400);
        return { space: 'x', policy: { $type: 'com.atproto.personalspace.policy' } } as T;
      case 'com.atproto.space.createSpace':
        exists = true;
        return { space: '' } as T;
      case 'com.atproto.space.listRecords': {
        const listed = {
          records: [...records].map(([rkey, value]) => ({
            collection: COLLECTION,
            rkey,
            cid: cidOf(rkey, value),
            value,
          })),
        };
        await opts.onList?.();
        return listed as T;
      }
      case 'com.atproto.space.putRecord':
        if (!exists) throw new SpaceXrpcError('Space not found', 'SpaceNotFound', 400);
        records.set(input.rkey!, input.record!);
        return { uri: `u/${input.rkey}`, cid: cidOf(input.rkey!, input.record) } as T;
      case 'com.atproto.space.deleteRecord':
        records.delete(input.rkey!);
        return undefined as T;
      default:
        throw new Error(`unexpected ${method} ${endpoint}`);
    }
  };
  return { client: new SpacesClient(call), records, calls };
}

function record(feedUrl: string, title?: string) {
  return { $type: COLLECTION, feedUrl, title, createdAt: '2026-01-01T00:00:00.000Z' };
}

async function addLocal(rkey: string, feedUrl: string, dirty = 0) {
  await env.DB.prepare(
    `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, title, created_at, pds_dirty)
     VALUES (?, ?, ?, 'Local', unixepoch(), ?)`
  )
    .bind(DID, `at://${DID}/${COLLECTION}/${rkey}`, feedUrl, dirty)
    .run();
}

async function localFeeds(): Promise<string[]> {
  const rows = await env.DB.prepare(
    'SELECT feed_url FROM subscriptions_cache WHERE user_did = ? ORDER BY feed_url'
  )
    .bind(DID)
    .all<{ feed_url: string }>();
  return rows.results.map((r) => r.feed_url);
}

async function sync(space: ReturnType<typeof fakeSpace>) {
  const store = new SpaceSubscriptionStore(env, session, undefined, space.client);
  const result = await syncSubscriptions(session, env, undefined, undefined, store);
  return { result, store };
}

describe('subscriptions space', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM subscriptions_cache WHERE user_did = ?').bind(DID),
      env.DB.prepare('DELETE FROM spaces_subscription_state WHERE user_did = ?').bind(DID),
      env.DB.prepare('DELETE FROM spaces_subscription_runs WHERE user_did = ?').bind(DID),
      env.DB.prepare('DELETE FROM users WHERE did = ?').bind(DID),
      env.DB.prepare(
        `INSERT INTO users (did, handle, pds_url, created_at) VALUES (?, 'subs.bsky.social', 'https://pds.test', unixepoch())`
      ).bind(DID),
    ]);
    clearSpaceCapabilityCache();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('asks for both spaces at sign-in, within the client metadata ceiling', () => {
    const requested = buildRequestedScopes({}, []).split(' ');
    expect(requested).toContain(SAVED_SPACE_SCOPE);
    expect(requested).toContain(SUBSCRIPTIONS_SPACE_SCOPE);
    expect(clientMetadataScopes({}).split(' ')).toContain(SUBSCRIPTIONS_SPACE_SCOPE);
    expect(SUBSCRIPTIONS_SPACE_SCOPE).toBe(
      'space:app.skyreader.space.subscriptions?skey=self&collection=app.skyreader.feed.subscription&manage=create'
    );
  });

  it('targets the space only with Atmospheric sync off and the scope granted', () => {
    expect(subscriptionTarget({ pdsSyncEnabled: true }, session)).toBe('pds');
    expect(subscriptionTarget({ pdsSyncEnabled: false }, session)).toBe('space');
    expect(
      subscriptionTarget({ pdsSyncEnabled: false }, { did: DID, grantedScopes: GRANULAR_SCOPES })
    ).toBeNull();
  });

  it('creates the space and writes the whole list into it on the first sync', async () => {
    const space = fakeSpace({ exists: false });
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    await addLocal('3lbbbbbbbbbbb', 'https://b.example/feed');

    const { result } = await sync(space);

    expect(result.success).toBe(true);
    expect(space.calls).toContain('com.atproto.space.createSpace');
    expect([...space.records.keys()].sort()).toEqual(['3laaaaaaaaaaa', '3lbbbbbbbbbbb']);
    expect(await readSpaceState(env, DID)).toEqual(new Set(['3laaaaaaaaaaa', '3lbbbbbbbbbbb']));
  });

  it('brings in a feed another app added, and agrees on it', async () => {
    const space = fakeSpace();
    space.records.set('3lccccccccccc', record('https://c.example/feed', 'From elsewhere'));

    const { result } = await sync(space);

    expect(result.pulledFromPds).toBe(1);
    expect(await localFeeds()).toEqual(['https://c.example/feed']);
    expect((await readSpaceState(env, DID)).has('3lccccccccccc')).toBe(true);
  });

  async function localRow(feedUrl: string) {
    return env.DB.prepare(
      'SELECT title, custom_title, category, pds_dirty FROM subscriptions_cache WHERE user_did = ? AND feed_url = ?'
    )
      .bind(DID, feedUrl)
      .first<{ title: string | null; custom_title: string | null; category: string | null }>();
  }

  it('brings in an edit another app made to a feed both sides hold', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    await sync(space);
    // Another app renames the feed and files it in a folder.
    space.records.set('3laaaaaaaaaaa', {
      ...space.records.get('3laaaaaaaaaaa'),
      customTitle: 'Renamed elsewhere',
      category: 'Elsewhere',
      theirField: 'kept',
    });

    await sync(space);

    expect(await localRow('https://a.example/feed')).toMatchObject({
      custom_title: 'Renamed elsewhere',
      category: 'Elsewhere',
    });
    // Nothing written back over it.
    expect(space.records.get('3laaaaaaaaaaa')).toMatchObject({
      customTitle: 'Renamed elsewhere',
      theirField: 'kept',
    });

    // And a later edit here goes out over the agreed record, keeping their field.
    await env.DB.prepare(
      "UPDATE subscriptions_cache SET custom_title = 'Renamed here', pds_dirty = 1 WHERE user_did = ?"
    )
      .bind(DID)
      .run();
    await sync(space);
    expect(space.records.get('3laaaaaaaaaaa')).toMatchObject({
      customTitle: 'Renamed here',
      category: 'Elsewhere',
      theirField: 'kept',
    });
    expect(await localRow('https://a.example/feed')).toMatchObject({
      custom_title: 'Renamed here',
    });
  });

  it('keeps an edit made here over one made elsewhere since', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    await sync(space);
    space.records.set('3laaaaaaaaaaa', {
      ...space.records.get('3laaaaaaaaaaa'),
      customTitle: 'Renamed elsewhere',
    });
    await env.DB.prepare(
      "UPDATE subscriptions_cache SET custom_title = 'Renamed here', pds_dirty = 1 WHERE user_did = ?"
    )
      .bind(DID)
      .run();

    await sync(space);

    expect(await localRow('https://a.example/feed')).toMatchObject({
      custom_title: 'Renamed here',
    });
    expect(space.records.get('3laaaaaaaaaaa')).toMatchObject({ customTitle: 'Renamed here' });
  });

  it('leaves a feed whose address another app changed', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    await sync(space);
    space.records.set('3laaaaaaaaaaa', {
      ...space.records.get('3laaaaaaaaaaa'),
      feedUrl: 'https://moved.example/feed',
      customTitle: 'Moved',
    });

    await sync(space);

    expect(await localRow('https://a.example/feed')).toMatchObject({ custom_title: null });
  });

  it('learns the CID of an agreement noted before CIDs were kept, without pulling', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    space.records.set('3laaaaaaaaaaa', {
      ...record('https://a.example/feed'),
      customTitle: 'Already there',
    });
    await env.DB.prepare('INSERT INTO spaces_subscription_state (user_did, rkey) VALUES (?, ?)')
      .bind(DID, '3laaaaaaaaaaa')
      .run();

    await sync(space);

    expect(await localRow('https://a.example/feed')).toMatchObject({ custom_title: null });
    const agreed = await env.DB.prepare(
      'SELECT cid FROM spaces_subscription_state WHERE user_did = ? AND rkey = ?'
    )
      .bind(DID, '3laaaaaaaaaaa')
      .first<{ cid: string | null }>();
    expect(agreed?.cid).toMatch(/^cid-3laaaaaaaaaaa-/);
  });

  it("doesn't fill a folder back over another app's removal held past the cap", async () => {
    const space = fakeSpace();
    for (let i = 0; i < 55; i++) {
      const rkey = `3l${String(i).padStart(11, 'a')}`;
      await addLocal(rkey, `https://f${i}.example/feed`);
    }
    await env.DB.prepare("UPDATE subscriptions_cache SET category = 'Folder' WHERE user_did = ?")
      .bind(DID)
      .run();
    // A sync writes at most 50; two put all 55 in.
    await sync(space);
    await sync(space);
    expect(space.records.size).toBe(55);
    for (const [rkey, value] of space.records) {
      const { category: _gone, ...rest } = value as Record<string, unknown>;
      space.records.set(rkey, rest);
    }

    const { result } = await sync(space);

    expect(result.hasMore).toBe(true);
    expect([...space.records.values()].filter((v) => 'category' in v)).toHaveLength(0);
    await sync(space);
    const filed = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM subscriptions_cache WHERE user_did = ? AND category IS NOT NULL'
    )
      .bind(DID)
      .first<{ n: number }>();
    expect(filed?.n).toBe(0);
  });

  it('keeps the agreed CID when a write returns none, so the next edit elsewhere still comes in', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    await sync(space);
    const store = new SpaceSubscriptionStore(env, session, undefined, space.client);
    const before = await env.DB.prepare(
      'SELECT cid FROM spaces_subscription_state WHERE user_did = ? AND rkey = ?'
    )
      .bind(DID, '3laaaaaaaaaaa')
      .first<{ cid: string | null }>();
    const { noteWrittenInSpace } = await import('../src/services/spaces/subscription-store');
    await noteWrittenInSpace(env, DID, '3laaaaaaaaaaa', null);
    space.records.set('3laaaaaaaaaaa', {
      ...space.records.get('3laaaaaaaaaaa'),
      customTitle: 'Renamed elsewhere',
    });

    await syncSubscriptions(session, env, undefined, undefined, store);

    expect(before?.cid).toBeTruthy();
    expect(await localRow('https://a.example/feed')).toMatchObject({
      custom_title: 'Renamed elsewhere',
    });
  });

  it('notes a pulled feed at its CID, so an edit before the next sync comes in', async () => {
    const space = fakeSpace();
    space.records.set('3lccccccccccc', record('https://c.example/feed', 'From elsewhere'));
    await sync(space);
    space.records.set('3lccccccccccc', {
      ...space.records.get('3lccccccccccc'),
      category: 'Filed elsewhere',
    });

    await sync(space);

    expect(await localRow('https://c.example/feed')).toMatchObject({ category: 'Filed elsewhere' });
  });

  it('removes a feed here that another app removed from the space', async () => {
    const space = fakeSpace();
    // Agreed on six, so one removal is inside the mass-removal limit.
    for (const c of 'abcdef') {
      const rkey = `3l${c.repeat(11)}`;
      await addLocal(rkey, `https://${c}.example/feed`);
      space.records.set(rkey, record(`https://${c}.example/feed`));
    }
    await sync(space);
    space.records.delete('3laaaaaaaaaaa');

    const { result } = await sync(space);

    expect(result.removedElsewhere).toBe(1);
    expect(await localFeeds()).not.toContain('https://a.example/feed');
    expect(space.records.has('3laaaaaaaaaaa')).toBe(false);
    expect((await readSpaceState(env, DID)).has('3laaaaaaaaaaa')).toBe(false);
  });

  it('keeps a feed removed elsewhere that carries an edit made here, and writes it back', async () => {
    const space = fakeSpace();
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    space.records.set('3laaaaaaaaaaa', record('https://a.example/feed'));
    await sync(space);
    space.records.delete('3laaaaaaaaaaa');
    await env.DB.prepare('UPDATE subscriptions_cache SET pds_dirty = 1 WHERE user_did = ?')
      .bind(DID)
      .run();

    await sync(space);

    expect(await localFeeds()).toEqual(['https://a.example/feed']);
    expect(space.records.has('3laaaaaaaaaaa')).toBe(true);
  });

  it('deletes from the space a feed removed here while it was out of reach', async () => {
    const space = fakeSpace();
    for (const c of 'abcdef') {
      const rkey = `3l${c.repeat(11)}`;
      await addLocal(rkey, `https://${c}.example/feed`);
    }
    await sync(space);
    // Removed here without reaching the space (Atmospheric sync was on, say).
    await env.DB.prepare('DELETE FROM subscriptions_cache WHERE user_did = ? AND feed_url = ?')
      .bind(DID, 'https://b.example/feed')
      .run();

    const { result } = await sync(space);

    expect(result.pulledFromPds).toBe(0);
    expect(space.records.has('3lbbbbbbbbbbb')).toBe(false);
    expect(await localFeeds()).not.toContain('https://b.example/feed');
  });

  it('never removes a feed added here while the sync was listing the space', async () => {
    const space = fakeSpace();
    for (const c of 'abcdef') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    await sync(space);
    // Mid-sync, after the listing: a subscribe writes its record and notes it.
    let added = false;
    const racing = fakeSpace({
      onList: async () => {
        if (added) return;
        added = true;
        await addLocal('3lzzzzzzzzzzz', 'https://z.example/feed');
        await env.DB.prepare('INSERT INTO spaces_subscription_state (user_did, rkey) VALUES (?, ?)')
          .bind(DID, '3lzzzzzzzzzzz')
          .run();
      },
    });
    for (const [rkey, value] of space.records) racing.records.set(rkey, value);

    await sync(racing);

    expect(await localFeeds()).toContain('https://z.example/feed');
  });

  it('removes a feed whose record sits under another rkey once another app removes it', async () => {
    const space = fakeSpace();
    for (const c of 'bcdef') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    // The same feed here as 3la…, there as 3lq… (a dedupe, or another app's record).
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    space.records.set('3lqqqqqqqqqqq', record('https://a.example/feed'));
    await sync(space);
    space.records.delete('3lqqqqqqqqqqq');

    await sync(space);

    expect(await localFeeds()).not.toContain('https://a.example/feed');
    expect(space.records.has('3laaaaaaaaaaa')).toBe(false);
  });

  it('leaves held-back removals out of the pull, so a bulk delete never comes back', async () => {
    const space = fakeSpace();
    for (const c of 'abcdefghijkl') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    await sync(space);
    // Removed here in bulk, faster than the space deletes land.
    await env.DB.prepare(
      `DELETE FROM subscriptions_cache WHERE user_did = ? AND feed_url IN
       ('https://a.example/feed', 'https://b.example/feed', 'https://c.example/feed',
        'https://d.example/feed', 'https://e.example/feed', 'https://f.example/feed')`
    )
      .bind(DID)
      .run();

    const { result } = await sync(space);

    expect(result.pulledFromPds).toBe(0);
    expect(await localFeeds()).toHaveLength(6);
  });

  it('never empties a short list on the say-so of an emptied space', async () => {
    const space = fakeSpace();
    for (const c of 'abcd') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    await sync(space);
    space.records.clear();

    await sync(space);

    expect(await localFeeds()).toHaveLength(4);
  });

  it('holds back a mass removal and restores the list instead', async () => {
    const space = fakeSpace();
    for (const c of 'abcdefgh') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    await sync(space);
    // The space comes back empty (reset, or a PDS answering from nothing).
    space.records.clear();

    await sync(space);

    expect(await localFeeds()).toHaveLength(8);
    expect(space.records.size).toBe(8);
  });

  it('deletes nothing on the say-so of a space that does not exist', async () => {
    const space = fakeSpace();
    for (const c of 'abcdefgh') {
      await addLocal(`3l${c.repeat(11)}`, `https://${c}.example/feed`);
    }
    await sync(space);
    const gone = fakeSpace({ exists: false });

    await sync(gone);

    expect(await localFeeds()).toHaveLength(8);
    expect(gone.records.size).toBe(8);
  });

  it('fails the sync quietly on a PDS without Spaces, leaving the list as it is', async () => {
    const space = fakeSpace({ unsupported: true });
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');

    const { result, store } = await sync(space);

    expect(result.success).toBe(false);
    expect(store.status).toBe('unsupported');
    expect(await localFeeds()).toEqual(['https://a.example/feed']);
  });

  it('counts a feed whose row URI is not at:// as reached once it is in the space', async () => {
    const space = fakeSpace({ exists: false });
    await addLocal('3laaaaaaaaaaa', 'https://a.example/feed');
    // An older row: its URI isn't the record's, but its last segment is the rkey.
    await env.DB.prepare(
      `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, title, created_at, source_type, subject_did)
       VALUES (?, ?, '', 'Shares', unixepoch(), 'atproto.shares', 'did:plc:someone')`
    )
      .bind(DID, 'migrated://follows/did:plc:someone/shares')
      .run();
    expect(await countUnbackedSubscriptions(env, DID)).toBe(2);

    const { result } = await sync(space);

    expect(result.success).toBe(true);
    expect([...space.records.keys()].sort()).toEqual(['3laaaaaaaaaaa', 'shares']);
    expect(await countUnbackedSubscriptions(env, DID)).toBe(0);
  });

  it('counts two older rows that end alike as not both reached', async () => {
    const space = fakeSpace({ exists: false });
    for (const who of ['did:plc:alice', 'did:plc:bob']) {
      await env.DB.prepare(
        `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, title, created_at, source_type, subject_did)
         VALUES (?, ?, ?, 'Shares', unixepoch(), 'atproto.shares', ?)`
      )
        .bind(DID, `migrated://follows/${who}/shares`, who, who)
        .run();
    }

    await sync(space);

    // Both rows went to the one rkey, so the space holds only one of them.
    expect([...space.records.keys()]).toEqual(['shares']);
    expect(await countUnbackedSubscriptions(env, DID)).toBe(2);
  });

  it('gives an older row a real TID, and the sync agrees on it with the record already there', async () => {
    const space = fakeSpace({ exists: false });
    await env.DB.prepare(
      `INSERT INTO subscriptions_cache (user_did, record_uri, feed_url, title, created_at, source_type, subject_did)
       VALUES (?, ?, '', 'Shares', 1770316638, 'atproto.shares', 'did:plc:someone')`
    )
      .bind(DID, 'migrated://follows/did:plc:someone/shares')
      .run();
    await sync(space);
    expect([...space.records.keys()]).toEqual(['shares']);

    await env.DB.prepare(rekeySql.replace(/--.*$/gm, '')).run();

    const row = await env.DB.prepare(
      'SELECT id, record_uri FROM subscriptions_cache WHERE user_did = ?'
    )
      .bind(DID)
      .first<{ id: number; record_uri: string }>();
    const prefix = `at://${DID}/${COLLECTION}/`;
    expect(row!.record_uri.startsWith(prefix)).toBe(true);
    const rkey = row!.record_uri.slice(prefix.length);
    // A real TID: 13 base32-sortable characters that decode to the row's time.
    expect(rkey).toMatch(/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/);
    const value = [...rkey].reduce(
      (n, ch) => (n << 5n) | BigInt('234567abcdefghijklmnopqrstuvwxyz'.indexOf(ch)),
      0n
    );
    expect(value >> 10n).toBe(1770316638n * 1_000_000n + BigInt(row!.id % 1_000_000));

    const { result } = await sync(space);

    expect(result.success).toBe(true);
    // No second record for the feed: the one under "shares" is matched by feed.
    expect([...space.records.keys()]).toEqual(['shares']);
    expect(await countUnbackedSubscriptions(env, DID)).toBe(0);
  });

  it('claims a background run at most once per interval', async () => {
    const now = 1_000_000_000;
    expect(await claimSpaceSync(env, DID, now)).toBe(true);
    expect(await claimSpaceSync(env, DID, now + 1000)).toBe(false);
    expect(await claimSpaceSync(env, DID, now + 6 * 60_000)).toBe(true);
  });
});
