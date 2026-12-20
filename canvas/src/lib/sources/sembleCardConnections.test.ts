import { describe, expect, it } from 'vitest';
import { CONSTELLATION, SLINGSHOT, cardSpellings, fetchCardConnections } from './sembleCardConnections';
import { fetchPageConnections } from './sembleConnections';

const ME = 'did:plc:me';
const card = (rkey: string) => `at://${ME}/network.cosmik.card/${rkey}`;

/** A fake network: Constellation backlinks, Slingshot records, the appview, and an empty Semble. */
function network(records: Record<string, unknown>, links: Record<string, string[]>) {
  const asked: string[] = [];
  const fetcher = (async (input: string) => {
    asked.push(input);
    const u = new URL(input);
    if (input.startsWith(CONSTELLATION)) {
      const key = `${u.searchParams.get('subject')} ${u.searchParams.get('source')}`;
      const recs = (links[key] ?? []).map((uri) => {
        const [, , did, collection, rkey] = uri.split('/');
        return { did, collection, rkey };
      });
      return new Response(JSON.stringify({ total: recs.length, records: recs }));
    }
    if (input.startsWith(SLINGSHOT)) {
      const uri = `at://${u.searchParams.get('repo')}/${u.searchParams.get('collection')}/${u.searchParams.get('rkey')}`;
      return uri in records ? new Response(JSON.stringify({ uri, value: records[uri] })) : new Response('', { status: 404 });
    }
    if (u.pathname.endsWith('getProfiles')) return new Response(JSON.stringify({ profiles: [{ did: ME, handle: 'me.test', displayName: 'Me' }] }));
    return new Response(JSON.stringify({ connections: [], pagination: { hasMore: false } }));
  }) as typeof fetch;
  return { fetcher, asked };
}

const page = 'https://a.test/p';
const records = {
  [card('ours')]: { type: 'URL', content: { url: page } },
  [card('theirs')]: { type: 'URL', content: { url: 'https://b.test/q', metadata: { title: 'Q', siteName: 'B' } } },
  [`at://${ME}/network.cosmik.connection/c1`]: { source: card('ours'), target: card('theirs'), connectionType: 'OPPOSES', createdAt: '2026-04-10T00:00:00Z' },
  [`at://${ME}/network.cosmik.connection/c2`]: { source: 'https://c.test/r', target: card('ours'), connectionType: 'RELATED' },
  // Both ends plain addresses: Semble's own answer has it already.
  [`at://${ME}/network.cosmik.connection/c3`]: { source: page, target: 'https://d.test/s' },
};
const links = {
  [`${page} network.cosmik.card:content.url`]: [card('ours')],
  [`${card('ours')} network.cosmik.connection:source`]: [`at://${ME}/network.cosmik.connection/c1`, `at://${ME}/network.cosmik.connection/c3`],
  [`${card('ours')} network.cosmik.connection:target`]: [`at://${ME}/network.cosmik.connection/c2`],
};

describe('cardSpellings', () => {
  it('tries a front page with and without its slash, and leaves queries alone', () => {
    expect(cardSpellings('https://x.test')).toEqual(['https://x.test', 'https://x.test/']);
    expect(cardSpellings('https://x.test/a/')).toEqual(['https://x.test/a/', 'https://x.test/a']);
    expect(cardSpellings('https://x.test/?p=1')).toEqual(['https://x.test/?p=1']);
  });
});

describe('fetchCardConnections', () => {
  it('gives up in time and keeps nothing it half read', async () => {
    const hang = ((_: string, init?: RequestInit) =>
      new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch;
    await expect(fetchCardConnections(page, hang, 20)).resolves.toEqual([]);
  });

  it('finds connections drawn between the page’s cards and other pages', async () => {
    const { fetcher } = network(records, links);
    const out = await fetchCardConnections(page, fetcher);
    expect(out).toEqual([
      expect.objectContaining({
        id: `at://${ME}/network.cosmik.connection/c1`,
        type: 'OPPOSES',
        direction: 'out',
        curator: { did: ME, handle: 'me.test', name: 'Me', avatar: undefined },
        other: expect.objectContaining({ url: 'https://b.test/q', title: 'Q', site: 'B' }),
      }),
      expect.objectContaining({ id: `at://${ME}/network.cosmik.connection/c2`, direction: 'in', other: expect.objectContaining({ url: 'https://c.test/r', site: 'c.test' }) }),
    ]);
  });

  it('asks nothing more when the page has no cards', async () => {
    const { fetcher, asked } = network({}, {});
    expect(await fetchCardConnections(page, fetcher)).toEqual([]);
    expect(asked).toHaveLength(2);
  });

  it('is part of what a page’s connections are, and failing it changes nothing', async () => {
    const { fetcher } = network(records, links);
    expect((await fetchPageConnections(page, fetcher)).connections.map((c) => c.id)).toEqual([
      `at://${ME}/network.cosmik.connection/c1`,
      `at://${ME}/network.cosmik.connection/c2`,
    ]);
    const semble = (async (input: string) =>
      input.startsWith(CONSTELLATION) ? new Response('', { status: 500 }) : new Response(JSON.stringify({ connections: [] }))) as typeof fetch;
    expect((await fetchPageConnections(page, semble)).connections).toEqual([]);
  });
});
