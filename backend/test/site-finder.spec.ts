import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { asAddress, KNOWN_BY, type FoundSite } from '../src/services/site-finder';
import { setUp } from './library-helpers';

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

let n = 0;

/** A feed with a post, and that many readers. */
async function feed(
  title: string,
  readers: number,
  { url = `https://finder${++n}.example/feed`, ...row }: Record<string, unknown> = {}
) {
  await run('INSERT INTO feeds (feed_url, title, site_url) VALUES (?, ?, ?)', url, title, null);
  await run(
    `INSERT INTO feed_items (feed_url, guid, item_json, published_at, first_seen_at, content_hash)
     VALUES (?, 'a', '{"title":"Salt &amp; light"}', 1000, 1000, 'h')`,
    url
  );
  for (let i = 0; i < readers; i++) await follow(`did:plc:finder${i}`, url as string, row);
  return url as string;
}

async function follow(did: string, url: string, more: Record<string, unknown> = {}) {
  const rkey = `3lf${String(++n).padStart(10, '0')}`;
  await run('INSERT OR IGNORE INTO users (did, handle, pds_url) VALUES (?, ?, ?)', did, did, 'x');
  const row = {
    user_did: did,
    record_uri: `at://${did}/app.skyreader.feed.subscription/${rkey}`,
    feed_url: url,
    active: 1,
    ...more,
  };
  const columns = Object.keys(row);
  await run(
    `INSERT INTO subscriptions_cache (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row)
  );
  return rkey;
}

const find = async (reader: Awaited<ReturnType<typeof setUp>>, q: string) =>
  await reader.call('GET', `/api/sites/find?q=${encodeURIComponent(q)}`);
const titles = (body: { found: FoundSite[] }) => body.found.map((site) => site.title);

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

it('tells an address from a name', () => {
  expect(asAddress('example.com/blog')).toBe('https://example.com/blog');
  expect(asAddress('http://example.com')).toBe('http://example.com');
  for (const name of ['moss', 'Dr. Smith', 'Vol. 2', '1.5', 'end.']) {
    expect(asAddress(name)).toBeNull();
  }
});

describe('GET /api/sites/find, by name', () => {
  it('finds feeds enough readers follow, and says which the reader does', async () => {
    const reader = await setUp();
    await feed('A walk in moss', KNOWN_BY + 1);
    const moss = await feed('The Moss Report', KNOWN_BY);
    const rkey = await follow(reader.did, moss);
    await feed('Ferns', KNOWN_BY);
    const { body } = await find(reader, 'moss');
    expect(titles(body)).toEqual(['The Moss Report', 'A walk in moss']);
    expect(body.found[0]).toEqual({
      kind: 'feed',
      source: moss,
      author: null,
      title: 'The Moss Report',
      siteUrl: null,
      icon: null,
      rkey,
      posts: [{ title: 'Salt & light', publishedAt: 1000 }],
    });
    expect(body.found[1].rkey).toBeNull();
  });

  it('never gives away a feed that may be private', async () => {
    const reader = await setUp();
    await feed('Secretly few', KNOWN_BY - 1);
    const kept = await feed('Secretly kept', KNOWN_BY);
    await follow('did:plc:finderkeeper', kept, { keep_private: 1 });
    await feed('Secretly signed', KNOWN_BY, { url: 'https://pod.example/feed?token=abc' });
    await feed('Secretly paid', KNOWN_BY, { url: 'https://www.patreon.com/rss/x' });
    await feed('Secretly mailed', KNOWN_BY, { source_type: 'email.newsletter' });
    expect(titles((await find(reader, 'secretly')).body)).toEqual([]);
    // One reader following it twice is still one.
    const twice = await feed('Secretly twice', KNOWN_BY - 1);
    await follow('did:plc:finder0', twice);
    expect(titles((await find(reader, 'secretly')).body)).toEqual([]);
  });

  it('finds publications, and takes a name as it is', async () => {
    const reader = await setUp();
    const uri = 'at://did:plc:finderauthor/site.standard.publication/a';
    await run(
      `INSERT INTO publications_cache_v2 (publication_uri, base_url, name, cached_at)
       VALUES (?, 'https://tide.example', '100% tide_pools', 1)`,
      uri
    );
    await run(
      `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, record_json, indexed_at)
       VALUES ('at://did:plc:finderauthor/site.standard.document/d', 'did:plc:finderauthor', 'd', 'c', ?, 5, '{"title":"Low"}', 1)`,
      uri
    );
    const { body } = await find(reader, '% tide_');
    expect(body.found).toMatchObject([
      { kind: 'document', source: uri, author: 'did:plc:finderauthor', posts: [{ title: 'Low' }] },
    ]);
    expect(titles((await find(reader, '%%')).body)).toEqual([]);
    expect((await find(reader, 'x')).status).toBe(400);
  });
});

describe('GET /api/sites/find, by address', () => {
  const proxy = (answers: Record<string, unknown>) => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const answer = answers[`${url.pathname} ${url.searchParams.get('url')}`];
      return answer ? Response.json(answer) : Response.json({ error: 'No' }, { status: 500 });
    }) as typeof globalThis.fetch;
  };

  it('has the feeds the site names, with their latest posts', async () => {
    const reader = await setUp();
    const rkey = await follow(reader.did, 'http://new.example/a.xml');
    proxy({
      '/discover https://new.example': {
        feeds: ['https://new.example/a.xml', 'https://new.example/b.xml'],
      },
      '/feed https://new.example/a.xml': {
        feed: {
          title: 'New &amp; good',
          siteUrl: 'https://new.example',
          items: [
            { guid: '1', title: 'Older', publishedAt: '2026-01-01T00:00:00Z' },
            { guid: '2', title: 'Newer', publishedAt: '2026-02-01T00:00:00Z' },
          ],
        },
      },
    });
    const { body } = await find(reader, 'new.example');
    expect(body.found).toMatchObject([
      { title: 'New & good', rkey, posts: [{ title: 'Newer' }, { title: 'Older' }] },
      { title: 'new.example', source: 'https://new.example/b.xml', rkey: null, posts: [] },
    ]);
    const kept = await env.DB.prepare('SELECT 1 FROM feed_items WHERE feed_url = ?')
      .bind('https://new.example/a.xml')
      .first();
    expect(kept).toBeNull();
  });

  it('says so when the site can’t be read', async () => {
    const reader = await setUp();
    proxy({});
    const { status, body } = await find(reader, 'gone.example');
    expect(status).toBe(502);
    expect(body.error).toBeTruthy();
  });
});
