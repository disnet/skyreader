import { describe, expect, it } from 'vitest';
import { classify, fetchBacklinks } from './backlinks';
import { CONSTELLATION, SLINGSHOT } from './sembleCardConnections';

describe('classify', () => {
  it('keeps the post fields that make a backlink and drops the rest', () => {
    expect(classify('app.bsky.feed.post', '.reply.parent.uri')).toEqual({ group: 'post', relation: 'reply' });
    expect(classify('app.bsky.feed.post', '.reply.root.uri')).toBeNull();
    expect(classify('app.bsky.feed.post', '.embed.record.uri')?.relation).toBe('quote');
    expect(classify('app.bsky.feed.post', '.embed.record.record.uri')?.relation).toBe('quote');
    expect(classify('app.bsky.feed.post', '.embed.external.uri')?.relation).toBe('link');
    expect(classify('app.bsky.feed.post', '.facets[app.bsky.richtext.facet].features[app.bsky.richtext.facet#link].uri')?.relation).toBe('link');
    expect(classify('app.bsky.feed.post', '.facets[].features[app.bsky.richtext.facet#mention].did')?.relation).toBe('mention');
    expect(classify('app.bsky.feed.post', '.reply.root.author.verification.verifications[].issuer')).toBeNull();
  });

  it('knows the other kinds epsilon shows, and nothing else', () => {
    expect(classify('network.cosmik.card', '.content.url')).toEqual({ group: 'card', relation: 'card' });
    expect(classify('network.cosmik.card', '.parentCard.uri')).toEqual({ group: 'card', relation: 'note' });
    expect(classify('network.cosmik.collectionLink', '.card.uri')?.group).toBe('collection');
    expect(classify('at.margin.note', '.target.source')?.group).toBe('highlight');
    expect(classify('site.standard.document', '.content.pages[].blocks[].facets[].features[#link].uri')?.group).toBe('article');
    expect(classify('sh.tangled.repo.issue', '.repo')).toEqual({ group: 'tangled', relation: 'issue' });
    expect(classify('site.standard.document', '.site')).toBeNull();
    expect(classify('site.standard.document', '.tags[]')).toBeNull();
    expect(classify('app.bsky.feed.like', '.subject.uri')).toBeNull();
    expect(classify('network.cosmik.connection', '.source')).toBeNull();
    expect(classify('app.bsky.graph.follow', '.subject')).toBeNull();
  });
});

/** A fake index: link counts by target, backlinks by `subject source`, and Slingshot records. */
function network(all: Record<string, Record<string, Record<string, number>>>, links: Record<string, { uris: string[]; total?: number }>, records: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const fetcher = (async (input: string) => {
    asked.push(input);
    const u = new URL(input);
    if (input.startsWith(`${CONSTELLATION}/links/all`)) {
      const t = all[u.searchParams.get('target') ?? ''];
      if (!t) return new Response('', { status: 500 });
      const out: Record<string, Record<string, { records: number }>> = {};
      for (const [c, paths] of Object.entries(t)) out[c] = Object.fromEntries(Object.entries(paths).map(([p, n]) => [p, { records: n }]));
      return new Response(JSON.stringify({ links: out }));
    }
    if (input.startsWith(CONSTELLATION)) {
      const hit = links[`${u.searchParams.get('subject')} ${u.searchParams.get('source')}`] ?? { uris: [] };
      const recs = hit.uris.map((uri) => {
        const [, , did, collection, rkey] = uri.split('/');
        return { did, collection, rkey };
      });
      return new Response(JSON.stringify({ total: hit.total ?? recs.length, records: recs }));
    }
    if (input.startsWith(SLINGSHOT)) {
      const uri = `at://${u.searchParams.get('repo')}/${u.searchParams.get('collection')}/${u.searchParams.get('rkey')}`;
      return uri in records ? new Response(JSON.stringify({ uri, value: records[uri] })) : new Response('', { status: 404 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return { fetcher, asked };
}

const PAGE = 'https://a.test/p';
const CARD = 'at://did:plc:me/network.cosmik.card/3mcard0000000';
const post = (rkey: string) => `at://did:plc:x/app.bsky.feed.post/${rkey}`;

describe('fetchBacklinks', () => {
  it('reads each supported field, merges a record found twice, and leaves out the card itself', async () => {
    const { fetcher, asked } = network(
      {
        [PAGE]: {
          'app.bsky.feed.post': { '.embed.external.uri': 2, '.facets[].features[app.bsky.richtext.facet#link].uri': 1, '.reply.root.uri': 5 },
          'network.cosmik.card': { '.content.url': 2 },
          'app.bsky.feed.like': { '.subject.uri': 9 },
        },
        [CARD]: { 'network.cosmik.collectionLink': { '.card.uri': 1 } },
      },
      {
        [`${PAGE} app.bsky.feed.post:embed.external.uri`]: { uris: [post('3maaaaaaaaaaa'), post('3mbbbbbbbbbbb')] },
        [`${PAGE} app.bsky.feed.post:facets[].features[app.bsky.richtext.facet#link].uri`]: { uris: [post('3maaaaaaaaaaa')] },
        [`${PAGE} network.cosmik.card:content.url`]: { uris: [CARD, 'at://did:plc:y/network.cosmik.card/3mother000000'], total: 40 },
        [`${CARD} network.cosmik.collectionLink:card.uri`]: { uris: ['at://did:plc:me/network.cosmik.collectionLink/l1'] },
      },
      { 'at://did:plc:me/network.cosmik.collectionLink/l1': { collection: { uri: 'at://did:plc:me/network.cosmik.collection/c1' }, card: { uri: CARD } } },
    );
    const r = await fetchBacklinks([PAGE, CARD], [CARD], fetcher);
    expect(r.items.map(({ author: _, ...b }) => b)).toEqual([
      { uri: post('3mbbbbbbbbbbb'), group: 'post', relations: ['link'] },
      { uri: post('3maaaaaaaaaaa'), group: 'post', relations: ['link'] },
      { uri: 'at://did:plc:y/network.cosmik.card/3mother000000', group: 'card', relations: ['card'] },
      { uri: 'at://did:plc:me/network.cosmik.collection/c1', group: 'collection', relations: ['collection'] },
    ]);
    expect(r.more).toEqual(['card']);
    expect(r.items[2].author).toEqual({ did: 'did:plc:y' });
    // Fields that aren't backlinks worth a card aren't read.
    expect(asked.some((a) => a.includes('reply.root') || a.includes('feed.like'))).toBe(false);
  });

  it('fails when links were counted but none could be read, and drops collection links to anything but a collection', async () => {
    const counted = { [PAGE]: { 'app.bsky.feed.post': { '.embed.external.uri': 2 } } };
    const broken = network(counted, {});
    const fetcher = (async (input: string) => (input.includes('getBacklinks') ? new Response('', { status: 429 }) : broken.fetcher(input))) as typeof fetch;
    await expect(fetchBacklinks([PAGE], [], fetcher)).rejects.toThrow();

    const spoof = network(
      { [CARD]: { 'network.cosmik.collectionLink': { '.card.uri': 1 } } },
      { [`${CARD} network.cosmik.collectionLink:card.uri`]: { uris: ['at://did:plc:z/network.cosmik.collectionLink/l2'] } },
      { 'at://did:plc:z/network.cosmik.collectionLink/l2': { collection: { uri: post('3mspam0000000') }, card: { uri: CARD } } },
    );
    expect((await fetchBacklinks([CARD], [CARD], spoof.fetcher)).items).toEqual([]);
  });

  it('fails when the index can’t be reached at all, rather than saying nothing links here', async () => {
    const { fetcher } = network({}, {});
    await expect(fetchBacklinks([PAGE], [], fetcher)).rejects.toThrow();
  });
});
