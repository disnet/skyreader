import {
  env,
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker from '../src/index';
import {
  GRANULAR_SCOPES,
  FOLLOWS_LINKS_ACCESS_SCOPES,
  FOLLOWS_LINKS_SCOPES,
} from '../src/config/scopes';
import type { Session } from '../src/types';
import {
  FIRST_REFRESH_MAX_PAGES,
  FOLLOW_LINKS_GATE_MS,
  FOLLOW_LINKS_RETENTION_MS,
  FOLLOW_LINKS_SCOPE_DENIED,
  LIKES_STALE_MS,
  MAX_SHARES_PER_REFRESH,
  REFRESH_MAX_PAGES,
  FOLLOW_LINKS_WINDOWS,
  SERVE_LINK_LIMIT,
  compareCodePoints,
  decodeAllLinksCursor,
  followLinksPollerStub,
  groupFollowLinks,
  purgeFollowLinks,
  readAllFollowLinks,
  readFollowLinks,
  refreshFollowLinks,
  type FollowLink,
} from '../src/services/follow-links-store';
import type { FollowLinksPoller } from '../src/durable-objects/follow-links-poller';
import { clearShares, seedShares, sharesSql, withShares } from './helpers/follow-link-shares';

// From your follows (docs/plans/FOLLOWS_LINKS_PLAN.md): refresh and serving. The
// shares are kept in the reader's FollowLinksPoller; the refresh state in D1.
//
// What matters here:
//  - A refresh walks the timeline newest-first and stops at the high-water mark,
//    so a steady-state refresh is a page, not the whole window.
//  - A page that fails mid-walk does NOT advance the high-water mark; the next
//    refresh re-walks that ground instead of leaving a hole.
//  - The gate holds: a second read inside 10 minutes serves from D1 only.
//  - Serving groups by article, ranks by distinct sharers, and borrows a card
//    from another sharer when the freshest share was a bare link.
//  - The route needs the getTimeline scope, and sends the appview proxy header.

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const TEST_DPOP_KEY = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
  d: 'jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI',
};

const DID = 'did:plc:followlinkstest';
const SESSION_ID = 'test-session-follow-links';
const PDS = 'https://test.pds.example';
const SCOPES = [GRANULAR_SCOPES, ...FOLLOWS_LINKS_SCOPES].join(' ');

const SESSION: Session = {
  did: DID,
  handle: 'reader.test',
  pdsUrl: PDS,
  accessToken: 'test-access-token',
  refreshToken: 'test-refresh-token',
  dpopPrivateKey: JSON.stringify(TEST_DPOP_KEY),
  expiresAt: Date.now() + 3600000,
  grantedScopes: SCOPES,
};

const HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function linkItem(opts: {
  n: number;
  at: number;
  url: string;
  author?: string;
  title?: string;
  repostBy?: string;
  likes?: number;
}) {
  const author = opts.author ?? `did:plc:author${opts.n}`;
  return {
    post: {
      uri: `at://${author}/app.bsky.feed.post/${opts.n}`,
      author: { did: author, handle: `${author.slice(8)}.test` },
      record: {
        text: `post ${opts.n}`,
        ...(opts.title
          ? {}
          : {
              facets: [{ features: [{ $type: 'app.bsky.richtext.facet#link', uri: opts.url }] }],
            }),
      },
      embed: opts.title
        ? {
            $type: 'app.bsky.embed.external#view',
            external: { uri: opts.url, title: opts.title },
          }
        : undefined,
      indexedAt: iso(opts.at),
      ...(opts.likes !== undefined ? { likeCount: opts.likes } : {}),
    },
    ...(opts.repostBy
      ? {
          reason: {
            $type: 'app.bsky.feed.defs#reasonRepost',
            by: { did: opts.repostBy, handle: `${opts.repostBy.slice(8)}.test` },
            indexedAt: iso(opts.at),
          },
        }
      : {}),
  };
}

function textItem(n: number, at: number) {
  return {
    post: {
      uri: `at://did:plc:quiet/app.bsky.feed.post/t${n}`,
      author: { did: 'did:plc:quiet' },
      record: { text: 'no link' },
      indexedAt: iso(at),
    },
  };
}

/**
 * Serve timeline pages keyed by cursor ('' = first page). `fail` makes the page
 * with that cursor return a 500. Records every call so tests can count pages
 * and check headers.
 */
/** Every getPosts call (public appview) the stub answered: the uris it asked for. */
let likeLookups: string[][] = [];
/** What the stubbed getPosts reports, by post uri. */
let currentLikes: Record<string, number> = {};

function stubTimeline(pages: Record<string, { feed: unknown[]; cursor?: string }>, fail?: string) {
  const calls: { cursor: string; proxy: string | null }[] = [];
  likeLookups = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/xrpc/app.bsky.feed.getPosts')) {
      const uris = url.searchParams.getAll('uris');
      likeLookups.push(uris);
      const posts = uris
        .filter((uri) => uri in currentLikes)
        .map((uri) => ({ uri, likeCount: currentLikes[uri] }));
      return new Response(JSON.stringify({ posts }), { status: 200 });
    }
    if (!url.pathname.endsWith('/xrpc/app.bsky.feed.getTimeline')) {
      throw new Error(`Unexpected fetch: ${url}`);
    }
    const cursor = url.searchParams.get('cursor') ?? '';
    const headers = new Headers(init?.headers);
    calls.push({ cursor, proxy: headers.get('atproto-proxy') });
    if (cursor === fail) {
      return new Response(JSON.stringify({ error: 'InternalServerError' }), { status: 500 });
    }
    const page = pages[cursor] ?? { feed: [] };
    return new Response(JSON.stringify(page), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return calls;
}

/** What rsky answers getTimeline with when the grant names the appview's service id. */
function stubScopeDenied() {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    return new Response(
      JSON.stringify({
        error: 'InsufficientScope',
        message:
          'Token scope does not permit calling app.bsky.feed.getTimeline on did:web:api.bsky.app',
      }),
      { status: 403 }
    );
  }) as unknown as typeof fetch;
  return calls;
}

async function syncRow() {
  return env.DB.prepare(
    'SELECT last_poll_at, newest_seen_at, complete, last_error, gap_cursor, gap_stop_at FROM follow_link_sync WHERE user_did = ?'
  )
    .bind(DID)
    .first<{
      last_poll_at: number;
      newest_seen_at: number | null;
      complete: number;
      last_error: string | null;
      gap_cursor: string | null;
      gap_stop_at: number | null;
    }>();
}

async function send(path: string, opts: { method?: string; body?: unknown } = {}) {
  const request = new IncomingRequest(`http://localhost${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      Cookie: `session_id=${SESSION_ID}`,
      'Content-Type': 'application/json',
      Origin: env.FRONTEND_URL,
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(request as never, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function seedSession(scopes: string) {
  await env.DB.prepare(
    `INSERT INTO sessions (session_id, did, handle, pds_url, access_token, refresh_token, dpop_private_key, expires_at, granted_scopes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      SESSION_ID,
      DID,
      'reader.test',
      PDS,
      'test-access-token',
      'test-refresh-token',
      JSON.stringify(TEST_DPOP_KEY),
      Date.now() + 3600000,
      scopes
    )
    .run();
}

describe('follow links store', () => {
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    originalFetch = globalThis.fetch;
    for (const [table, column] of [
      ['follow_link_shares', 'user_did'],
      ['follow_link_sync', 'user_did'],
      ['rate_limits', 'user_did'],
      ['sessions', 'did'],
      ['users', 'did'],
    ]) {
      await env.DB.prepare(`DELETE FROM ${table} WHERE ${column} = ?`)
        .bind(DID)
        .run()
        .catch(() => {});
    }
    await clearShares(DID);
    await env.DB.prepare(
      'INSERT INTO users (did, handle, pds_url, created_at) VALUES (?, ?, ?, unixepoch())'
    )
      .bind(DID, 'reader.test', PDS)
      .run();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('refreshFollowLinks', () => {
    it('walks back through the window on the first run and stores the shares', async () => {
      const now = Date.now();
      const calls = stubTimeline({
        '': {
          feed: [
            linkItem({ n: 1, at: now - 1 * HOUR, url: 'https://a.example/one', title: 'One' }),
            textItem(1, now - 2 * HOUR),
          ],
          cursor: 'p2',
        },
        p2: {
          feed: [linkItem({ n: 2, at: now - 30 * HOUR, url: 'https://b.example/two' })],
          cursor: 'p3',
        },
        // Past the retention window: the walk stops here, and nothing on it is kept.
        p3: {
          feed: [
            linkItem({
              n: 3,
              at: now - FOLLOW_LINKS_RETENTION_MS - HOUR,
              url: 'https://c.example',
            }),
          ],
          cursor: 'p4',
        },
      });

      const result = await refreshFollowLinks(env, SESSION, { now });
      expect(result).toMatchObject({ refreshed: true, pages: 3, shares: 2, reachedEnd: true });
      expect(calls.map((c) => c.cursor)).toEqual(['', 'p2', 'p3']);
      expect(calls.every((c) => c.proxy === 'did:web:api.bsky.app#bsky_appview')).toBe(true);

      const sync = await syncRow();
      expect(sync).toMatchObject({ complete: 1, newest_seen_at: now - HOUR, last_error: null });

      const links = await readFollowLinks(env, DID, '7d', now);
      expect(links.map((l) => l.urlNormalized)).toEqual([
        'https://a.example/one',
        'https://b.example/two',
      ]);
    });

    it('stops at the high-water mark on the next run', async () => {
      const t0 = Date.now() - 2 * HOUR;
      stubTimeline({
        '': { feed: [linkItem({ n: 1, at: t0, url: 'https://a.example' })], cursor: 'old' },
      });
      await refreshFollowLinks(env, SESSION, { now: t0 + 1000 });

      const t1 = t0 + FOLLOW_LINKS_GATE_MS + 1000;
      const calls = stubTimeline({
        '': {
          feed: [
            linkItem({ n: 2, at: t0 + 60_000, url: 'https://new.example' }),
            linkItem({ n: 1, at: t0, url: 'https://a.example' }),
            textItem(9, t0 - 1000),
          ],
          cursor: 'older',
        },
        older: { feed: [linkItem({ n: 0, at: t0 - HOUR, url: 'https://x.example' })] },
      });
      const result = await refreshFollowLinks(env, SESSION, { now: t1 });

      expect(result).toMatchObject({ refreshed: true, pages: 1, reachedEnd: true });
      expect(calls).toHaveLength(1);
      expect((await syncRow())?.newest_seen_at).toBe(t0 + 60_000);
    });

    it('does not advance the high-water mark when a page fails mid-walk', async () => {
      const now = Date.now();
      stubTimeline(
        {
          '': {
            feed: [linkItem({ n: 1, at: now - HOUR, url: 'https://a.example' })],
            cursor: 'p2',
          },
        },
        'p2'
      );
      const result = await refreshFollowLinks(env, SESSION, { now });

      expect(result).toMatchObject({ refreshed: true, pages: 1, reachedEnd: false });
      expect(result.refreshed && result.error).toBeTruthy();
      const sync = await syncRow();
      expect(sync?.newest_seen_at).toBeNull();
      expect(sync?.complete).toBe(0);
      expect(sync?.last_error).toBeTruthy();
      // What it did get is kept: the upserts make the re-walk harmless.
      expect(await readFollowLinks(env, DID, '24h', now)).toHaveLength(1);
    });

    it('saves a gap when the first run hits the page cap, and finishes it later', async () => {
      const now = Date.now();
      const total = FIRST_REFRESH_MAX_PAGES + 5;
      // One link per page, an hour apart, all inside the window.
      const pages: Record<string, { feed: unknown[]; cursor?: string }> = {};
      for (let i = 0; i < total; i++) {
        pages[i === 0 ? '' : `p${i}`] = {
          feed: [linkItem({ n: i, at: now - i * HOUR, url: `https://p${i}.example` })],
          ...(i < total - 1 ? { cursor: `p${i + 1}` } : {}),
        };
      }
      stubTimeline(pages);
      const first = await refreshFollowLinks(env, SESSION, { now });
      expect(first).toMatchObject({ pages: FIRST_REFRESH_MAX_PAGES, reachedEnd: false });
      expect(await syncRow()).toMatchObject({
        complete: 1,
        newest_seen_at: now,
        gap_cursor: `p${FIRST_REFRESH_MAX_PAGES}`,
        gap_stop_at: now - FOLLOW_LINKS_RETENTION_MS,
      });

      // Next time: catch up on the new post first, then carry on down the gap.
      const later = now + FOLLOW_LINKS_GATE_MS + 1;
      const calls = stubTimeline({
        ...pages,
        '': {
          feed: [
            linkItem({ n: 100, at: later - 1000, url: 'https://new.example' }),
            textItem(1, now - 1000),
          ],
          cursor: 'unused',
        },
      });
      const second = await refreshFollowLinks(env, SESSION, { now: later });
      expect(second).toMatchObject({ reachedEnd: true, shares: 1 + 5 });
      expect(calls.map((c) => c.cursor)).toEqual([
        '',
        ...Array.from({ length: 5 }, (_, i) => `p${FIRST_REFRESH_MAX_PAGES + i}`),
      ]);
      expect(await syncRow()).toMatchObject({ newest_seen_at: later - 1000, gap_cursor: null });
      expect(await readFollowLinks(env, DID, '7d', later)).toHaveLength(total + 1);
    });

    it('does not skip the posts past the page cap on an incremental run', async () => {
      // Seed a high-water mark two days back, then come back to a busy timeline.
      const t0 = Date.now() - 48 * HOUR;
      stubTimeline({ '': { feed: [linkItem({ n: 0, at: t0, url: 'https://old.example' })] } });
      await refreshFollowLinks(env, SESSION, { now: t0 + 1000 });

      const now = Date.now();
      const total = REFRESH_MAX_PAGES + 2;
      const pages: Record<string, { feed: unknown[]; cursor?: string }> = {};
      for (let i = 0; i < total; i++) {
        pages[i === 0 ? '' : `p${i}`] = {
          feed: [linkItem({ n: i + 1, at: now - (i + 1) * HOUR, url: `https://p${i}.example` })],
          cursor: `p${i + 1}`,
        };
      }
      pages[`p${total}`] = { feed: [textItem(1, t0 - HOUR)] };
      stubTimeline(pages);
      const first = await refreshFollowLinks(env, SESSION, { now });
      expect(first).toMatchObject({ pages: REFRESH_MAX_PAGES, reachedEnd: false });
      expect(await syncRow()).toMatchObject({
        newest_seen_at: now - HOUR,
        gap_cursor: `p${REFRESH_MAX_PAGES}`,
        gap_stop_at: t0,
      });

      const calls = stubTimeline({
        ...pages,
        '': { feed: [textItem(2, now - 2 * HOUR)], cursor: 'x' },
      });
      const second = await refreshFollowLinks(env, SESSION, {
        now: now + FOLLOW_LINKS_GATE_MS + 1,
      });
      expect(second).toMatchObject({ reachedEnd: true });
      expect(calls.map((c) => c.cursor)).toEqual(['', 'p10', 'p11', 'p12']);
      expect((await syncRow())?.gap_cursor).toBeNull();
      expect(await readFollowLinks(env, DID, '7d', now)).toHaveLength(total + 1);
    });

    it('stops before a page that would pass the share cap, and resumes there', async () => {
      const now = Date.now();
      const perPage = 100;
      const pageCount = MAX_SHARES_PER_REFRESH / perPage + 1;
      const pages: Record<string, { feed: unknown[]; cursor?: string }> = {};
      for (let p = 0; p < pageCount; p++) {
        pages[p === 0 ? '' : `p${p}`] = {
          feed: Array.from({ length: perPage }, (_, i) => {
            const n = p * perPage + i;
            return linkItem({ n, at: now - n * 60_000, url: `https://s${n}.example` });
          }),
          ...(p < pageCount - 1 ? { cursor: `p${p + 1}` } : {}),
        };
      }
      stubTimeline(pages);
      const first = await refreshFollowLinks(env, SESSION, { now });
      expect(first).toMatchObject({ shares: MAX_SHARES_PER_REFRESH, reachedEnd: false });
      expect((await syncRow())?.gap_cursor).toBe(`p${pageCount - 1}`);

      const later = now + FOLLOW_LINKS_GATE_MS + 1;
      stubTimeline({ ...pages, '': { feed: [textItem(1, now - 1000)], cursor: 'x' } });
      const second = await refreshFollowLinks(env, SESSION, { now: later });
      expect(second).toMatchObject({ shares: perPage, reachedEnd: true });
      expect(await readFollowLinks(env, DID, '7d', later)).toHaveLength(60);
      expect(await withShares(DID, (store) => store.count())).toBe(pageCount * perPage);
    });

    it('is gated, and a concurrent claim loses', async () => {
      const now = Date.now();
      stubTimeline({ '': { feed: [] } });
      await refreshFollowLinks(env, SESSION, { now });

      expect(await refreshFollowLinks(env, SESSION, { now: now + 1000 })).toEqual({
        refreshed: false,
        reason: 'gated',
      });

      // Two refreshes racing past the gate: only one wins the compare-and-set.
      const later = now + FOLLOW_LINKS_GATE_MS + 1;
      const results = await Promise.all([
        refreshFollowLinks(env, SESSION, { now: later }),
        refreshFollowLinks(env, SESSION, { now: later + 1 }),
      ]);
      expect(results.filter((r) => r.refreshed)).toHaveLength(1);
    });

    it('credits reposts to the reposter, so two reposts of one post are two sharers', async () => {
      const now = Date.now();
      stubTimeline({
        '': {
          feed: [
            linkItem({ n: 1, at: now - HOUR, url: 'https://a.example', repostBy: 'did:plc:ben' }),
            linkItem({
              n: 1,
              at: now - 2 * HOUR,
              url: 'https://a.example',
              repostBy: 'did:plc:cy',
            }),
          ],
        },
      });
      await refreshFollowLinks(env, SESSION, { now });
      const [link] = await readFollowLinks(env, DID, '24h', now);
      expect(link.sharerCount).toBe(2);
      expect(link.sharers.map((s) => s.did)).toEqual(['did:plc:ben', 'did:plc:cy']);
    });
  });

  describe('groupFollowLinks', () => {
    const row = (o: {
      url: string;
      sharer: string;
      at: number;
      title?: string;
      post?: string;
    }) => ({
      post_uri: o.post ?? `at://${o.sharer}/p/${o.at}`,
      sharer_did: o.sharer,
      kind: 'post' as const,
      url: `${o.url}?utm_source=bsky`,
      url_normalized: o.url,
      post_text: null,
      card_title: o.title ?? null,
      card_description: null,
      card_thumb: null,
      sharer_handle: null,
      sharer_name: null,
      sharer_avatar: null,
      shared_at: o.at,
      like_count: null,
    });

    it('ranks by distinct sharers, then by latest share', () => {
      const rows = [
        row({ url: 'https://solo.example/new', sharer: 'did:a', at: 900 }),
        row({ url: 'https://pair.example', sharer: 'did:a', at: 500 }),
        row({ url: 'https://pair.example', sharer: 'did:b', at: 400 }),
        // Same sharer twice is still one sharer.
        row({ url: 'https://twice.example', sharer: 'did:c', at: 300 }),
        row({ url: 'https://twice.example', sharer: 'did:c', at: 200 }),
        row({ url: 'https://solo.example/old', sharer: 'did:d', at: 100 }),
      ];
      const links = groupFollowLinks(rows);
      expect(links.map((l: FollowLink) => [l.urlNormalized, l.sharerCount])).toEqual([
        ['https://pair.example', 2],
        ['https://solo.example/new', 1],
        ['https://twice.example', 1],
        ['https://solo.example/old', 1],
      ]);
      expect(
        links.find((l) => l.urlNormalized === 'https://twice.example')?.sharers[0].sharedAt
      ).toBe(300);
    });

    it('orders by first share, newest first, when asked for every link', () => {
      const rows = [
        row({ url: 'https://solo.example/new', sharer: 'did:a', at: 900 }),
        // A late reshare doesn't lift an older link: it's dated by its first share.
        row({ url: 'https://pair.example', sharer: 'did:a', at: 800 }),
        row({ url: 'https://pair.example', sharer: 'did:b', at: 100 }),
        row({ url: 'https://solo.example/old', sharer: 'did:d', at: 500 }),
      ];
      const links = groupFollowLinks(rows, 2, true);
      expect(links.map((l: FollowLink) => [l.urlNormalized, l.sharerCount])).toEqual([
        ['https://solo.example/new', 1],
        ['https://solo.example/old', 1],
      ]);
    });

    it('borrows the card from another sharer when the freshest share was a bare link', () => {
      const [link] = groupFollowLinks([
        row({ url: 'https://a.example', sharer: 'did:a', at: 900 }),
        row({ url: 'https://a.example', sharer: 'did:b', at: 100, title: 'The title' }),
      ]);
      expect(link).toMatchObject({
        title: 'The title',
        site: 'a.example',
        firstSharedAt: 100,
        lastSharedAt: 900,
      });
    });
  });

  describe('readAllFollowLinks', () => {
    const insert = (url: string, sharer: string, at: number) =>
      seedShares(DID, [
        {
          post_uri: `at://${sharer}/p/${url}`,
          sharer_did: sharer,
          kind: 'post',
          url,
          url_normalized: url,
          shared_at: at,
        },
      ]);

    it('keeps the window the first page started from, so a link aging out of it is not skipped', async () => {
      const t0 = Date.now();
      const week = FOLLOW_LINKS_WINDOWS['7d'];
      // X's first share sits a minute inside the window; a late reshare keeps it
      // in the window after that first one ages out.
      await insert('https://x.example/', 'did:a', t0 - week + 60_000);
      await insert('https://x.example/', 'did:b', t0 - 2 * 60 * 60 * 1000);
      for (let i = 0; i < 3; i++) await insert(`https://n.example/${i}`, 'did:c', t0 - 1000 - i);

      const first = await readAllFollowLinks(env, DID, '7d', { limit: 2, now: t0 });
      expect(first.links.map((l) => l.urlNormalized)).toEqual([
        'https://n.example/0',
        'https://n.example/1',
      ]);
      const cursor = decodeAllLinksCursor(first.nextCursor!);
      expect(cursor?.since).toBe(t0 - week);

      // Ten minutes on: X's first share has left a freshly computed window.
      const second = await readAllFollowLinks(env, DID, '7d', {
        cursor,
        limit: 2,
        now: t0 + 10 * 60_000,
      });
      expect(second.links.map((l) => l.urlNormalized)).toEqual([
        'https://n.example/2',
        'https://x.example/',
      ]);
      expect(second.nextCursor).toBeNull();
    });

    it('breaks a tie in the order SQLite pages by, past U+FFFF too', async () => {
      const at = Date.now() - 1000;
      // UTF-16 units put the astral character (a surrogate pair) first; code
      // points, and so SQLite, put it after U+FF5E.
      const astral = 'https://t.example/\u{1F600}';
      const bmp = 'https://t.example/\uFF5E';
      expect(compareCodePoints(astral, bmp)).toBeGreaterThan(0);
      expect(compareCodePoints(bmp, bmp)).toBe(0);
      expect(compareCodePoints('https://a', 'https://ab')).toBeLessThan(0);
      await insert(astral, 'did:a', at);
      await insert(bmp, 'did:b', at);

      const one = await readAllFollowLinks(env, DID, '7d', { limit: 1 });
      const two = await readAllFollowLinks(env, DID, '7d', {
        cursor: decodeAllLinksCursor(one.nextCursor!),
        limit: 1,
      });
      const both = await readAllFollowLinks(env, DID, '7d', { limit: 2 });
      expect([...one.links, ...two.links].map((l) => l.urlNormalized)).toEqual([astral, bmp]);
      expect(both.links.map((l) => l.urlNormalized)).toEqual([astral, bmp]);
    });
  });

  describe('routes', () => {
    it('asks for the getTimeline scope without a 403', async () => {
      await seedSession(GRANULAR_SCOPES);
      const calls = stubTimeline({ '': { feed: [] } });
      const res = await send('/api/v2/following-links');
      // 200, not 403: a 403 would raise the app-wide re-login banner on every
      // visit; the page's own empty state is the prompt.
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ scopeRequired: true, links: [] });
      expect(calls).toHaveLength(0);
    });

    it('serves what it has, refreshes behind, then holds the gate', async () => {
      await seedSession(SCOPES);
      const now = Date.now();
      const calls = stubTimeline({
        '': {
          feed: [linkItem({ n: 1, at: now - HOUR, url: 'https://a.example/x', title: 'X' })],
        },
      });

      const first = await send('/api/v2/following-links');
      expect(first.status).toBe(200);
      const firstBody = (await first.json()) as {
        links: FollowLink[];
        sync: { complete: boolean; refreshing: boolean };
      };
      // Nothing stored yet: the refresh runs after the response.
      expect(firstBody.links).toEqual([]);
      expect(firstBody.sync).toMatchObject({ complete: false, refreshing: true });
      expect(calls).toHaveLength(1);

      const second = await send('/api/v2/following-links');
      const secondBody = (await second.json()) as typeof firstBody;
      expect(secondBody.links.map((l) => l.title)).toEqual(['X']);
      expect(secondBody.sync).toMatchObject({ complete: true, refreshing: false });
      expect(calls).toHaveLength(1);
    });

    it('asks again for aud=* when the PDS refuses the appview grant', async () => {
      await seedSession([GRANULAR_SCOPES, ...FOLLOWS_LINKS_ACCESS_SCOPES].join(' '));
      const calls = stubScopeDenied();

      // The narrow grant passes the gate, so the first visit walks and is refused.
      const first = await send('/api/v2/following-links');
      expect(await first.json()).toMatchObject({ scopeRequired: false });
      expect(calls).toHaveLength(1);
      expect((await syncRow())?.last_error).toBe(FOLLOW_LINKS_SCOPE_DENIED);

      // Then it's a permission ask, not "try again later", and it stops walking.
      const second = await send('/api/v2/following-links');
      expect(await second.json()).toMatchObject({ scopeRequired: true, links: [] });
      expect(calls).toHaveLength(1);
    });

    it('retries past the gate once the reader has granted aud=*', async () => {
      await seedSession(SCOPES);
      const now = Date.now();
      // A refusal recorded under the old grant, well inside the refresh gate.
      await env.DB.prepare(
        'INSERT INTO follow_link_sync (user_did, last_poll_at, complete, last_error) VALUES (?, ?, 0, ?)'
      )
        .bind(DID, now - 2 * 60 * 1000, FOLLOW_LINKS_SCOPE_DENIED)
        .run();
      const calls = stubTimeline({
        '': { feed: [linkItem({ n: 1, at: now - HOUR, url: 'https://a.example/x', title: 'X' })] },
      });

      const res = await send('/api/v2/following-links');
      expect(await res.json()).toMatchObject({ scopeRequired: false });
      expect(calls).toHaveLength(1);
      const sync = await syncRow();
      expect(sync?.last_error).toBeNull();
      expect(sync?.complete).toBe(1);
    });

    it('keeps the Everything choice, asked before or after the permission', async () => {
      await seedSession(GRANULAR_SCOPES);
      stubTimeline({ '': { feed: [] } });
      const read = async () =>
        ((await (await send('/api/v2/following-links')).json()) as { inEverything: unknown })
          .inEverything;

      // Never asked.
      expect(await read()).toBeNull();

      // "Yes" before granting: saved now, so it's on when the sign-in comes back.
      const set = await send('/api/v2/following-links/settings', {
        method: 'POST',
        body: { inEverything: true },
      });
      expect(set.status).toBe(200);
      expect(await read()).toBe(true);

      await env.DB.prepare('UPDATE sessions SET granted_scopes = ? WHERE session_id = ?')
        .bind(SCOPES, SESSION_ID)
        .run();
      expect(await read()).toBe(true);
      await send('/api/v2/following-links/settings', {
        method: 'POST',
        body: { inEverything: false },
      });
      expect(await read()).toBe(false);

      const bad = await send('/api/v2/following-links/settings', {
        method: 'POST',
        body: { inEverything: 'yes' },
      });
      expect(bad.status).toBe(400);
    });

    it('pages every link, newest first, while the ranked list stays most shared', async () => {
      await seedSession(SCOPES);
      stubTimeline({ '': { feed: [] } });
      // A fresh sync row, so the read serves from D1 without walking the timeline.
      await env.DB.prepare(
        'INSERT INTO follow_link_sync (user_did, last_poll_at, complete) VALUES (?, ?, 1)'
      )
        .bind(DID, Date.now())
        .run();
      const now = Date.now();
      const insert = (url: string, sharer: string, at: number) =>
        seedShares(DID, [
          {
            post_uri: `at://${sharer}/p/${url}`,
            sharer_did: sharer,
            kind: 'post',
            url,
            url_normalized: url,
            shared_at: at,
          },
        ]);
      // One link two follows shared (the second share late, which doesn't lift
      // it), then more shared once than the ranked cap holds, two at one instant.
      await insert('https://pair.example/', 'did:a', now - 5000);
      await insert('https://pair.example/', 'did:b', now - 10);
      for (let i = 0; i < SERVE_LINK_LIMIT; i++) {
        await insert(`https://solo.example/${i}`, 'did:c', now - 1000 - i);
      }
      await insert('https://tie.example/a', 'did:d', now - 1000);

      const set = await send('/api/v2/following-links/settings', {
        method: 'POST',
        body: { allLinks: true },
      });
      expect(await set.json()).toEqual({ ok: true, inEverything: null, allLinks: true });

      // The ranked list ignores the setting: most shared first, capped.
      const ranked = (await (await send('/api/v2/following-links?window=7d')).json()) as {
        allLinks: boolean;
        links: FollowLink[];
      };
      expect(ranked.allLinks).toBe(true);
      expect(ranked.links).toHaveLength(SERVE_LINK_LIMIT);
      expect(ranked.links[0].urlNormalized).toBe('https://pair.example/');

      // Walk every page; each link once, by first share, URL breaking the tie.
      const seen: FollowLink[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
        const res = await send(`/api/v2/following-links/all?window=7d&limit=25${q}`);
        const page = (await res.json()) as { links: FollowLink[]; nextCursor: string | null };
        expect(page.links.length).toBeLessThanOrEqual(25);
        seen.push(...page.links);
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen).toHaveLength(SERVE_LINK_LIMIT + 2);
      expect(new Set(seen.map((l) => l.urlNormalized)).size).toBe(seen.length);
      expect(seen.slice(0, 2).map((l) => l.urlNormalized)).toEqual([
        'https://tie.example/a',
        'https://solo.example/0',
      ]);
      const pair = seen.at(-1)!;
      expect(pair.urlNormalized).toBe('https://pair.example/');
      expect(pair.sharerCount).toBe(2);

      // Setting one leaves the other as it was.
      const other = await send('/api/v2/following-links/settings', {
        method: 'POST',
        body: { inEverything: true },
      });
      expect(await other.json()).toEqual({ ok: true, inEverything: true, allLinks: true });

      for (const body of [{ allLinks: 'yes' }, {}]) {
        const bad = await send('/api/v2/following-links/settings', { method: 'POST', body });
        expect(bad.status).toBe(400);
      }
      for (const q of ['cursor=nope', 'limit=abc', 'window=1y']) {
        expect((await send(`/api/v2/following-links/all?${q}`)).status).toBe(400);
      }
    });

    it('says which links the reader has read, on both lists', async () => {
      await seedSession(SCOPES);
      stubTimeline({ '': { feed: [] } });
      await env.DB.prepare(
        'INSERT INTO follow_link_sync (user_did, last_poll_at, complete) VALUES (?, ?, 1)'
      )
        .bind(DID, Date.now())
        .run();
      const now = Date.now();
      for (const url of [
        'https://read.example/',
        'https://unread.example/',
        'https://unmarked.example/',
      ]) {
        await seedShares(DID, [
          {
            post_uri: `at://did:a/p/${url}`,
            sharer_did: 'did:a',
            kind: 'post',
            url,
            url_normalized: url,
            shared_at: now - 1000,
          },
        ]);
      }
      // Read long ago; and read, then marked unread (a tombstone).
      await env.DB.prepare(
        `INSERT INTO item_labels_cache (user_did, item_key, item_type, label, created_at, updated_at, deleted_at)
         VALUES (?, 'https://read.example/', 'article', 'read', 1, 1, NULL),
                (?, 'https://unread.example/', 'article', 'read', 1, 2, 2)`
      )
        .bind(DID, DID)
        .run();

      const ranked = (await (await send('/api/v2/following-links?window=7d')).json()) as {
        readKeys: string[];
      };
      expect(ranked.readKeys).toEqual(['https://read.example/']);
      const all = (await (await send('/api/v2/following-links/all?window=7d')).json()) as {
        readKeys: string[];
      };
      expect(all.readKeys).toEqual(['https://read.example/']);
    });

    it('asks for the permission before paging every link', async () => {
      await seedSession(GRANULAR_SCOPES);
      const res = await send('/api/v2/following-links/all');
      expect(await res.json()).toEqual({ scopeRequired: true, links: [], nextCursor: null });
    });

    it('rejects an unknown window', async () => {
      await seedSession(SCOPES);
      stubTimeline({ '': { feed: [] } });
      expect((await send('/api/v2/following-links?window=1y')).status).toBe(400);
      // Inherited object keys are not windows either.
      for (const key of ['toString', 'constructor', '__proto__']) {
        expect((await send(`/api/v2/following-links?window=${key}`)).status).toBe(400);
      }
    });
  });

  describe('like counts', () => {
    it('keeps the count from the timeline, then re-reads stale ones where they pick a quote', async () => {
      const now = Date.now();
      const maya = 'at://did:plc:maya/app.bsky.feed.post/1';
      const ben = 'at://did:plc:ben/app.bsky.feed.post/2';
      stubTimeline({
        '': {
          feed: [
            linkItem({
              n: 1,
              at: now - HOUR,
              url: 'https://a.example/x',
              author: 'did:plc:maya',
              likes: 3,
            }),
            linkItem({
              n: 2,
              at: now - 2 * HOUR,
              url: 'https://a.example/x',
              author: 'did:plc:ben',
              likes: 1,
            }),
            // One worded share: no choice to make, so never looked up.
            linkItem({ n: 3, at: now - HOUR, url: 'https://b.example/solo', likes: 9 }),
          ],
        },
      });
      currentLikes = { [maya]: 5, [ben]: 40 };
      await refreshFollowLinks(env, SESSION, { now });

      // Fresh from the timeline: nothing to re-read yet.
      expect(likeLookups).toEqual([]);
      let [link] = (await readFollowLinks(env, DID, '24h', now)).filter(
        (l) => l.urlNormalized === 'https://a.example/x'
      );
      expect(link.sharers.map((s) => [s.did, s.likeCount])).toEqual([
        ['did:plc:maya', 3],
        ['did:plc:ben', 1],
      ]);

      // An hour on, the next refresh re-reads both, and only those.
      const later = now + LIKES_STALE_MS + 1;
      stubTimeline({ '': { feed: [] } });
      await refreshFollowLinks(env, SESSION, { now: later, force: true });
      expect(likeLookups.flat().sort()).toEqual([ben, maya].sort());
      [link] = (await readFollowLinks(env, DID, '24h', later)).filter(
        (l) => l.urlNormalized === 'https://a.example/x'
      );
      expect(link.sharers.map((s) => [s.did, s.likeCount])).toEqual([
        ['did:plc:maya', 5],
        ['did:plc:ben', 40],
      ]);

      // Checked just now, so a refresh right after asks again for nothing.
      stubTimeline({ '': { feed: [] } });
      await refreshFollowLinks(env, SESSION, { now: later + 1, force: true });
      expect(likeLookups).toEqual([]);
    });
  });

  describe('who you follow shared one URL', () => {
    it('answers for any URL form, newest sharer first', async () => {
      await seedSession(SCOPES);
      const now = Date.now();
      stubTimeline({
        '': {
          feed: [
            linkItem({ n: 1, at: now - HOUR, url: 'https://a.example/x', author: 'did:plc:maya' }),
            linkItem({
              n: 2,
              at: now - 2 * HOUR,
              url: 'https://a.example/x',
              repostBy: 'did:plc:ben',
            }),
            linkItem({ n: 3, at: now - 3 * HOUR, url: 'https://b.example/other' }),
          ],
        },
      });
      await refreshFollowLinks(env, SESSION, { now });

      const res = await send(
        `/api/v2/following-links/for?url=${encodeURIComponent('https://A.example/x/?utm_source=bsky')}`
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { sharers: { did: string; kind: string }[] };
      expect(body.sharers.map((s) => [s.did, s.kind])).toEqual([
        ['did:plc:maya', 'post'],
        ['did:plc:ben', 'repost'],
      ]);
    });

    it('answers empty without the scope, and never walks the timeline', async () => {
      await seedSession(GRANULAR_SCOPES);
      const calls = stubTimeline({ '': { feed: [] } });
      const res = await send('/api/v2/following-links/for?url=https://a.example/x');
      expect(await res.json()).toEqual({ scopeRequired: true, sharers: [] });
      expect(calls).toHaveLength(0);
    });

    it('rejects a missing url', async () => {
      await seedSession(SCOPES);
      expect((await send('/api/v2/following-links/for')).status).toBe(400);
    });
  });

  describe('retention', () => {
    it('drops shares past retention at the next refresh', async () => {
      const now = Date.now();
      stubTimeline({
        '': {
          feed: [
            linkItem({ n: 1, at: now - HOUR, url: 'https://keep.example/a' }),
            linkItem({ n: 2, at: now - 2 * HOUR, url: 'https://old.example/b' }),
          ],
        },
      });
      await refreshFollowLinks(env, SESSION, { now });
      await sharesSql(
        DID,
        'UPDATE shares SET shared_at = ? WHERE url_normalized = ?',
        now - FOLLOW_LINKS_RETENTION_MS - 1,
        'https://old.example/b'
      );
      expect(await withShares(DID, (store) => store.count())).toBe(2);

      stubTimeline({ '': { feed: [] } });
      await refreshFollowLinks(env, SESSION, { now: now + 1000, force: true });
      expect(await withShares(DID, (store) => store.count())).toBe(1);
      const links = await readFollowLinks(env, DID, '7d', now);
      expect(links.map((l) => l.urlNormalized)).toEqual(['https://keep.example/a']);
    });

    it("purges D1's old table, which nothing writes any more", async () => {
      const now = Date.now();
      for (const [post, at] of [
        ['at://did:a/p/old', now - FOLLOW_LINKS_RETENTION_MS - 1],
        ['at://did:a/p/new', now - 1000],
      ] as const) {
        await env.DB.prepare(
          `INSERT INTO follow_link_shares
             (user_did, post_uri, sharer_did, kind, url, url_normalized, shared_at)
           VALUES (?, ?, 'did:a', 'post', 'https://x.example/', 'https://x.example/', ?)`
        )
          .bind(DID, post, at)
          .run();
      }
      expect(await purgeFollowLinks(env, now)).toBe(1);
    });
  });

  describe('sweep', () => {
    it('clears expired shares a reader who stopped refreshing left behind', async () => {
      const now = Date.now();
      await seedShares(DID, [
        {
          post_uri: 'at://did:a/p/old',
          sharer_did: 'did:a',
          kind: 'post',
          url: 'https://old.example/',
          url_normalized: 'https://old.example/',
          shared_at: now - FOLLOW_LINKS_RETENTION_MS - 1,
        },
        {
          post_uri: 'at://did:a/p/new',
          sharer_did: 'did:a',
          kind: 'post',
          url: 'https://new.example/',
          url_normalized: 'https://new.example/',
          shared_at: now - HOUR,
        },
      ]);
      const stub = followLinksPollerStub(env, DID);
      await runInDurableObject(stub, (instance: FollowLinksPoller) => instance.alarm());
      expect(await withShares(DID, (store) => store.count())).toBe(1);
      // One left, so it comes back for that one.
      expect(
        await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())
      ).not.toBeNull();
    });
  });

  describe('moving shares out of D1', () => {
    it("copies a reader's shares still in the window on first use, once", async () => {
      const now = Date.now();
      const rows: [string, string, number, number | null][] = [
        ['at://did:a/p/1', 'https://one.example/', now - HOUR, now - HOUR + 5],
        ['at://did:b/p/2', 'https://one.example/', now - 2 * HOUR, now - 2 * HOUR + 5],
        ['at://did:c/p/3', 'https://gone.example/', now - FOLLOW_LINKS_RETENTION_MS - 1, null],
      ];
      for (const [post, url, at, seen] of rows) {
        await env.DB.prepare(
          `INSERT INTO follow_link_shares
             (user_did, post_uri, sharer_did, kind, url, url_normalized, post_text, shared_at,
              like_count, first_seen_at)
           VALUES (?, ?, ?, 'post', ?, ?, 'words', ?, 3, ?)`
        )
          .bind(DID, post, post.slice(5, 10), url, url, at, seen)
          .run();
      }
      await env.DB.prepare(
        `INSERT INTO follow_link_sync (user_did, last_poll_at, newest_seen_at, complete, gap_cursor)
         VALUES (?, ?, ?, 1, 'c')`
      )
        .bind(DID, now, now - HOUR)
        .run();
      // Someone else's are left where they are.
      await env.DB.prepare(
        `INSERT OR IGNORE INTO users (did, handle, pds_url, created_at)
         VALUES ('did:plc:someoneelse', 'else.test', ?, unixepoch())`
      )
        .bind(PDS)
        .run();
      await env.DB.prepare(
        `INSERT INTO follow_link_shares
           (user_did, post_uri, sharer_did, kind, url, url_normalized, shared_at)
         VALUES ('did:plc:someoneelse', 'at://did:d/p/4', 'did:d', 'post', 'https://x.example/',
                 'https://x.example/', ?)`
      )
        .bind(now - HOUR)
        .run();

      const [link] = await readFollowLinks(env, DID, '7d', now);
      expect(link).toMatchObject({ urlNormalized: 'https://one.example/', sharerCount: 2 });
      expect(link.sharers[0]).toMatchObject({ text: 'words', likeCount: 3 });
      expect(await withShares(DID, (store) => store.count())).toBe(2);
      expect(await withShares(DID, (store) => store.head())).toEqual({
        at: now - HOUR + 5,
        post: 'at://did:a/p/1',
        sharer: 'did:a',
      });

      // The window is walked again once, for anything written to D1 mid-deploy.
      expect(
        await env.DB.prepare(
          'SELECT newest_seen_at, gap_cursor, complete FROM follow_link_sync WHERE user_did = ?'
        )
          .bind(DID)
          .first()
      ).toEqual({ newest_seen_at: null, gap_cursor: null, complete: 1 });

      // Copied once: a row D1 gains later isn't brought over.
      await env.DB.prepare(
        `INSERT INTO follow_link_shares
           (user_did, post_uri, sharer_did, kind, url, url_normalized, shared_at)
         VALUES (?, 'at://did:e/p/5', 'did:e', 'post', 'https://late.example/',
                 'https://late.example/', ?)`
      )
        .bind(DID, now - HOUR)
        .run();
      expect(await readFollowLinks(env, DID, '7d', now)).toHaveLength(1);
      await env.DB.prepare('DELETE FROM follow_link_shares WHERE user_did IN (?, ?)')
        .bind(DID, 'did:plc:someoneelse')
        .run();
    });
  });
});
