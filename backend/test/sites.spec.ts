import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { capItemContent } from '../src/routes/ingest';
import { countWords } from '../src/utils/html-text';
import { PAGE, type SitePost } from '../src/services/sites';
import { label, setUp } from './library-helpers';

type SiteWithPosts = {
  rkey: string;
  title: string;
  folder: string | null;
  room: number;
  rules: unknown[];
  posts: SitePost[];
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const AUTHOR = 'did:plc:author';

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

let n = 0;

/** Follows a site, new to everyone, and gives back its rkey and address. */
async function follow(did: string, more: Record<string, unknown> = {}) {
  const rkey = `3lk${String(++n).padStart(10, '0')}`;
  const url = `https://site${n}.example/feed`;
  const row = {
    user_did: did,
    record_uri: `at://${did}/app.skyreader.feed.subscription/${rkey}`,
    feed_url: url,
    title: `Site ${n}`,
    active: 1,
    ...more,
  };
  const columns = Object.keys(row);
  await run(
    `INSERT INTO subscriptions_cache (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row)
  );
  return { rkey, url: row.feed_url as string };
}

async function post(
  feedUrl: string,
  guid: string,
  publishedAt: number | null,
  item: Record<string, unknown> = {}
) {
  await run(
    `INSERT INTO feed_items (feed_url, guid, item_json, published_at, first_seen_at, content_hash)
     VALUES (?, ?, ?, ?, ?, 'h')`,
    feedUrl,
    guid,
    JSON.stringify({ guid, url: `https://example.com/${guid}`, title: guid, ...item }),
    publishedAt,
    NOW - DAY
  );
}

async function publish(rkey: string, publishedAt: number, record: object, site = '') {
  const uri = `at://${AUTHOR}/site.standard.document/${rkey}`;
  await run(
    `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, record_json, indexed_at)
     VALUES (?, ?, ?, 'cid', ?, ?, ?, ?)`,
    uri,
    AUTHOR,
    rkey,
    site,
    publishedAt,
    JSON.stringify({ site, title: rkey, path: `/${rkey}`, ...record }),
    NOW
  );
  return uri;
}

const sitesOf = async (reader: Awaited<ReturnType<typeof setUp>>) =>
  (await reader.call('GET', '/api/sites')).body.sites as SiteWithPosts[];
const ids = (posts: SitePost[]) => posts.map((p) => p.id);

describe('GET /api/sites', () => {
  it('has every site, with its latest posts newest first', async () => {
    const reader = await setUp();
    const busy = await follow(reader.did, { category: 'News', custom_title: 'Mine' });
    const quiet = await follow(reader.did);
    await follow(reader.did, { active: 0 });
    await follow(reader.did, { feed_url: busy.url });
    for (let i = 0; i < 12; i++) await post(busy.url, `busy-${i}`, NOW - i * DAY);
    await post(quiet.url, 'old', NOW - 900 * DAY, {
      author: 'Ann',
      content: '<p>One &amp; two <b>three</b></p>',
      imageUrl: 'https://example.com/a.png',
    });

    const sites = await sitesOf(reader);
    expect(sites.map((s) => s.rkey)).toEqual([busy.rkey, quiet.rkey]);
    expect(sites[0]).toMatchObject({ title: 'Mine', folder: 'News', room: 2, rules: [] });
    expect(ids(sites[0].posts)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => `busy-${i}`));
    expect(sites[1].posts).toEqual([
      {
        id: 'old',
        url: 'https://example.com/old',
        title: 'old',
        author: 'Ann',
        excerpt: 'One & two three',
        image: 'https://example.com/a.png',
        publishedAt: NOW - 900 * DAY,
        words: null,
        read: false,
        hidden: false,
        warning: null,
      },
    ]);
  });

  it('says which posts were opened and which are hidden, and reaches past the hidden', async () => {
    const reader = await setUp();
    const site = await follow(reader.did);
    for (let i = 0; i < 10; i++) await post(site.url, `p-${reader.did}-${i}`, NOW - i * DAY);
    await label(reader.did, `p-${reader.did}-0`, 'read', {});
    await label(reader.did, `p-${reader.did}-1`, 'hidden', {});
    await label(reader.did, `p-${reader.did}-2`, 'read', { skipped: 1 });

    const [{ posts }] = await sitesOf(reader);
    expect(posts).toHaveLength(10);
    expect(posts.map((p) => [p.read, p.hidden]).slice(0, 3)).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
  });

  it('dates a post with no date, or one still to come, by when it was first seen', async () => {
    const reader = await setUp();
    const site = await follow(reader.did);
    await post(site.url, 'undated', null);
    await post(site.url, 'ahead', NOW + 30 * DAY);
    for (let i = 0; i < 10; i++) await post(site.url, `later-${i}`, NOW + (40 + i) * DAY);
    await post(site.url, 'today', NOW - 1);
    await post(site.url, 'last-week', NOW - 7 * DAY);
    const [{ posts }] = await sitesOf(reader);
    expect(posts).toHaveLength(8);
    expect(posts[0].id).toBe('today');
    expect(posts.slice(1).every((p) => p.publishedAt === NOW - DAY)).toBe(true);

    const all = (await reader.call('GET', `/api/sites/${site.rkey}/posts`)).body;
    expect(all.posts).toHaveLength(14);
    expect(ids(all.posts).at(-1)).toBe('last-week');
    expect(all.next).toBeNull();
  });

  it('has publications, by the writer’s own labels', async () => {
    const reader = await setUp();
    const uri = `at://${AUTHOR}/site.standard.publication/one`;
    await run(
      `INSERT INTO publications_cache_v2 (publication_uri, base_url, icon, name, cached_at)
       VALUES (?, 'https://pub.example', 'https://pub.example/i.png', 'Pub', 1)`,
      uri
    );
    const only = await follow(reader.did, {
      title: null,
      feed_url: uri,
      source_type: 'atproto.documents',
      subject_did: AUTHOR,
    });
    const all = await follow(reader.did, {
      feed_url: '',
      source_type: 'atproto.documents',
      subject_did: AUTHOR,
    });
    const labels = (val: string) => ({
      labels: { $type: 'com.atproto.label.defs#selfLabels', values: [{ val }] },
    });
    const text = await publish('text', NOW - 3, { textContent: 'Four words of text' }, uri);
    const leaflet = {
      content: {
        $type: 'pub.leaflet.content',
        pages: [
          {
            $type: 'pub.leaflet.pages.linearDocument',
            blocks: [{ block: { $type: 'pub.leaflet.blocks.text', plaintext: 'In a block' } }],
          },
        ],
      },
    };
    const block = await publish('block', NOW - 4, leaflet, uri);
    const loose = await publish('loose', NOW - 5, { description: 'Only this', ...labels('gore') });
    await publish('adult', NOW - 6, labels('porn'));
    await run(
      `INSERT INTO user_settings (user_did, content_labels) VALUES (?1, ?2)
       ON CONFLICT(user_did) DO UPDATE SET content_labels = ?2`,
      reader.did,
      JSON.stringify({ porn: 'hide' })
    );

    const [one, every] = await sitesOf(reader);
    expect(one).toMatchObject({
      rkey: only.rkey,
      kind: 'document',
      title: 'Pub',
      siteUrl: 'https://pub.example',
      icon: 'https://pub.example/i.png',
    });
    expect(one.posts).toMatchObject([
      { id: text, url: 'https://pub.example/text', excerpt: 'Four words of text' },
      { id: block, excerpt: 'In a block' },
    ]);
    expect(every.rkey).toBe(all.rkey);
    expect(ids(every.posts)).toEqual([text, block, loose]);
    expect(every.posts[2]).toMatchObject({ excerpt: 'Only this', warning: 'Graphic media' });

    const { posts } = (await reader.call('GET', `/api/sites/${all.rkey}/posts`)).body;
    expect(posts.map((p: SitePost) => p.words)).toEqual([4, 3, null]);

    const read = (rkey: string, id: string) =>
      reader.call('GET', `/api/sites/${rkey}/text?id=${encodeURIComponent(id)}`);
    expect((await read(only.rkey, text)).body).toMatchObject({ whole: true });
    expect((await read(only.rkey, text)).body.html).toContain('Four words of text');
    expect((await read(all.rkey, loose)).body.whole).toBe(false);
    // Not one of that publication's.
    expect((await read(only.rkey, loose)).status).toBe(404);
  });
});

describe('what feeds and records can hold', () => {
  it('has the rest of the page when a post is malformed', async () => {
    const reader = await setUp();
    const feed = await follow(reader.did);
    await post(feed.url, 'number', NOW, { title: 1984, url: 5, content: 7 });
    await post(feed.url, 'less', NOW - 1, {
      title: '<em>How</em> to use &lt;div&gt; or <p>',
      summary: 'We <3 this and the rest',
    });
    const doc = await follow(reader.did, {
      feed_url: 'https://odd.example',
      source_type: 'atproto.documents',
      subject_did: AUTHOR,
    });
    const odd = (rkey: string, record: object) =>
      publish(`odd-${rkey}`, NOW - 1, record, 'https://odd.example');
    const bad = await odd('title', { title: true, path: 5, textContent: 7 });
    await odd('blocks', {
      content: {
        $type: 'pub.leaflet.content',
        pages: [{ blocks: [{ block: { $type: 'pub.leaflet.blocks.text', plaintext: 4 } }] }],
      },
    });
    await odd('tag', { title: 'The <template> tag', textContent: 'Use <b> here' });

    const [one, two] = await sitesOf(reader);
    expect(one.posts).toMatchObject([
      { title: '1984', url: '5' },
      { title: 'How to use <div> or <p>', excerpt: 'We <3 this and the rest' },
    ]);
    expect(two.posts).toHaveLength(3);
    expect(two.posts).toContainEqual(
      expect.objectContaining({ title: 'The <template> tag', excerpt: 'Use <b> here' })
    );
    for (const path of ['posts', `${feed.rkey}/posts`, `${doc.rkey}/posts`]) {
      expect((await reader.call('GET', `/api/sites/${path}`)).status).toBe(200);
    }
    const text = `/api/sites/${doc.rkey}/text?id=${encodeURIComponent(bad)}`;
    expect((await reader.call('GET', text)).body.whole).toBe(false);
  });

  it('counts words in any script, and in broken markup without going over it again and again', () => {
    expect(countWords('<p>One <b>t</b>wo</p><p>three&nbsp;four</p>')).toBe(4);
    expect(countWords('One<!-- <p>no</p> --><script>var a = 1 > 0;</script><br>two')).toBe(2);
    expect(countWords('<p>x < y and more</p><p>z</p>')).toBe(6);
    expect(countWords('<p>日本語の文章です。</p>')).toBeGreaterThanOrEqual(4);
    const before = Date.now();
    for (const junk of ['<', '<p ', '<!--', '<script>']) countWords(junk.repeat(30_000));
    expect(Date.now() - before).toBeLessThan(1000);
  });
});

describe('a document that isn’t all here', () => {
  it('says so, and its length isn’t known', async () => {
    const reader = await setUp();
    const site = 'https://partly.example';
    const { rkey } = await follow(reader.did, {
      feed_url: site,
      source_type: 'atproto.documents',
      subject_did: AUTHOR,
    });
    const block = { block: { $type: 'pub.leaflet.blocks.text', plaintext: 'The free part' } };
    const leaflet = { $type: 'pub.leaflet.content', pages: [{ blocks: [block] }] };
    const members = { block: { $type: 'pub.leaflet.blocks.membersOnlyDelimiter' } };
    const uris = [
      await publish('foreign', NOW - 1, { content: { $type: 'x.y' }, description: 'Short' }, site),
      await publish('cut', NOW - 2, { content: { ...leaflet, truncated: true } }, site),
      await publish(
        'members',
        NOW - 3,
        { content: { ...leaflet, pages: [{ blocks: [block, members, block] }] } },
        site
      ),
    ];
    const { posts } = (await reader.call('GET', `/api/sites/${rkey}/posts`)).body;
    expect(posts.map((p: SitePost) => p.words)).toEqual([null, null, null]);
    for (const uri of uris) {
      const path = `/api/sites/${rkey}/text?id=${encodeURIComponent(uri)}`;
      const { body } = await reader.call('GET', path);
      expect(body.whole).toBe(false);
      expect(body.html).toMatch(/Short|free part/);
    }
  });
});

describe('PATCH /api/sites/:rkey', () => {
  it('sets the room and the rules, each without the other', async () => {
    const reader = await setUp();
    const { rkey, url } = await follow(reader.did);
    for (let i = 0; i < 40; i++) {
      await post(url, `r-${i}`, NOW - i * DAY, { content: '<p>Just three words</p>' });
    }
    expect((await reader.call('PATCH', `/api/sites/${rkey}`, { room: 0 })).status).toBe(200);
    const rules = [{ title: 'Open thread' }, { under: 100 }];
    const { body } = await reader.call('PATCH', `/api/sites/${rkey}`, { rules });
    expect(body.site).toMatchObject({ rkey, room: 0, rules });

    const [site] = await sitesOf(reader);
    expect(site).toMatchObject({ room: 0, rules });
    // Enough of them that some are left, and with what the rules go by.
    expect(site.posts).toHaveLength(30);
    expect(site.posts[0].words).toBe(3);

    await reader.call('PATCH', `/api/sites/${rkey}`, { rules: [] });
    expect((await sitesOf(reader))[0]).toMatchObject({ room: 0, rules: [] });
  });

  it('refuses what isn’t a room or a rule, and a site of someone else’s', async () => {
    const reader = await setUp();
    const { rkey } = await follow(reader.did);
    const patch = async (body: unknown, as = reader) =>
      (await as.call('PATCH', `/api/sites/${rkey}`, body)).status;
    for (const body of [
      {},
      { room: 4 },
      { room: '1' },
      { room: null },
      { rules: 'x' },
      { rules: [{ title: ' ' }] },
      { rules: [{ under: 0 }] },
      { rules: [null] },
    ]) {
      expect(await patch(body)).toBe(400);
    }
    expect(await patch({ room: 1 }, await setUp())).toBe(404);
  });
});

describe('GET /api/sites/:rkey/posts', () => {
  it('pages through all of them', async () => {
    const reader = await setUp();
    const { rkey, url } = await follow(reader.did);
    for (let i = 0; i < PAGE + 5; i++) await post(url, `a-${i}`, NOW - i * DAY);
    const first = (await reader.call('GET', `/api/sites/${rkey}/posts`)).body;
    expect(first.posts).toHaveLength(PAGE);
    const second = (await reader.call('GET', `/api/sites/${rkey}/posts?after=${first.next}`)).body;
    expect(ids(second.posts)).toEqual([0, 1, 2, 3, 4].map((i) => `a-${PAGE + i}`));
    expect(second.next).toBeNull();
  });

  it('knows how long a post is when its text was too big to keep with it', async () => {
    const reader = await setUp();
    const { rkey, url } = await follow(reader.did);
    const content = `<p>${'word '.repeat(2500)}</p>`;
    const capped = capItemContent({ guid: 'big', title: 'Big', url: '', content } as never);
    expect(capped.content).toBeUndefined();
    await post(url, 'big', NOW, { ...capped });
    await post(url, 'teaser', NOW - 1, { summary: 'Only a line', content: 'Only a line' });
    const { posts } = (await reader.call('GET', `/api/sites/${rkey}/posts`)).body;
    expect(posts.map((p: SitePost) => p.words)).toEqual([2500, null]);
  });
});

describe('GET /api/sites/:rkey/text', () => {
  it('has the text, or the summary when that’s all there is', async () => {
    const reader = await setUp();
    const { rkey, url } = await follow(reader.did);
    await post(url, 'full', NOW, { content: '<p>All of it</p>' });
    // As the crawler has an item with nothing but a <description>.
    await post(url, 'teaser', NOW, { summary: 'Only a line', content: 'Only a line' });
    const read = (id: string) => reader.call('GET', `/api/sites/${rkey}/text?id=${id}`);
    expect((await read('full')).body).toEqual({ html: '<p>All of it</p>', whole: true });
    expect((await read('teaser')).body).toEqual({ html: 'Only a line', whole: false });
    expect((await read('other')).status).toBe(404);
  });
});

describe('GET /api/sites/posts', () => {
  it('has the last month of every site with room, by time, without losing any at a page’s end', async () => {
    const reader = await setUp();
    const feed = await follow(reader.did, { category: 'News' });
    const off = await follow(reader.did);
    const author = `did:plc:river`;
    const doc = await follow(reader.did, {
      feed_url: '',
      source_type: 'atproto.documents',
      subject_did: author,
    });
    // One of theirs as well: its posts are still in the list once.
    await follow(reader.did, {
      feed_url: 'https://river.example',
      source_type: 'atproto.documents',
      subject_did: author,
    });
    await reader.call('PATCH', `/api/sites/${off.rkey}`, { room: 0 });
    await post(off.url, 'off', NOW - 1);
    await post(feed.url, 'too-old', NOW - 31 * DAY);
    await post(feed.url, 'undated', null);
    // Many at one time, as when a whole feed carries the same date.
    const expected: string[] = [];
    for (let i = 0; i < PAGE + 10; i++) {
      await post(feed.url, `f-${i}`, NOW - DAY);
      expected.push(`f-${i}`);
    }
    for (let i = 0; i < PAGE; i++) {
      const uri = `at://${author}/site.standard.document/d${i}`;
      await run(
        `INSERT INTO documents_v2 (record_uri, author_did, rkey, record_cid, site_uri, published_at, record_json, indexed_at)
         VALUES (?, ?, ?, 'cid', 'https://river.example', ?, '{"title":"d"}', 1)`,
        uri,
        author,
        `d${i}`,
        NOW - DAY - (i % 2)
      );
      expected.push(uri);
    }

    const got: (SitePost & { site: string })[] = [];
    let cursor: string | null = '';
    for (let page = 0; cursor !== null && page < 5; page++) {
      const { body } = await reader.call('GET', `/api/sites/posts${cursor && `?cursor=${cursor}`}`);
      got.push(...body.posts);
      cursor = body.next;
    }
    expect(cursor).toBeNull();
    expect(got).toHaveLength(expected.length);
    expect(new Set(ids(got))).toEqual(new Set(expected));
    expect(got.map((p) => p.publishedAt)).toEqual(
      got.map((p) => p.publishedAt).sort((a, b) => b - a)
    );
    expect(new Set(got.map((p) => p.site))).toEqual(new Set([feed.rkey, doc.rkey]));

    const news = (await reader.call('GET', '/api/sites/posts?folder=News')).body.posts;
    expect(news.every((p: { site: string }) => p.site === feed.rkey)).toBe(true);
    expect((await reader.call('GET', '/api/sites/posts?cursor=x')).status).toBe(400);
  });
});
