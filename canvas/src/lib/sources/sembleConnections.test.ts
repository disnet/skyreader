import { describe, expect, it } from 'vitest';
import { SEMBLE_API, fetchPageConnections, groupByCurator, summarizeConnections, urlKey, urlVariants } from './sembleConnections';

const user = (id: string, handle = 'someone.test') => ({ id, handle, name: handle });

describe('summarizeConnections', () => {
  it('turns each connection into one from our page to the other', () => {
    const out = summarizeConnections('https://example.com', [
      {
        connection: { id: 'a', type: 'RELATED', createdAt: '2026-04-04T00:00:00Z', curator: user('did:plc:p') },
        source: { type: 'URL', url: 'https://example.com/km', metadata: { title: 'KM', siteName: 'Example' } },
        target: { type: 'URL', url: 'https://example.com/' },
      },
      {
        connection: { id: 'b', type: 'SUPPORTS', note: 'yes', curator: user('did:plc:q') },
        source: { type: 'URL', url: 'https://www.example.com' },
        target: { type: 'URL', url: 'https://other.test/x', metadata: { imageUrl: 'https://img.test/1.png' } },
      },
    ]);
    expect(out).toEqual([
      expect.objectContaining({ id: 'a', type: 'RELATED', direction: 'in', other: expect.objectContaining({ url: 'https://example.com/km', title: 'KM', site: 'Example' }) }),
      expect.objectContaining({ id: 'b', note: 'yes', direction: 'out', other: expect.objectContaining({ url: 'https://other.test/x', site: 'other.test', image: 'https://img.test/1.png' }) }),
    ]);
  });

  it('shows a passage end by its quote, and skips connections with no other page', () => {
    const out = summarizeConnections('https://a.test/p', [
      {
        connection: { id: 'c', curator: user('did:plc:p') },
        source: { type: 'CARD', card: { url: 'https://a.test/p', selectors: [{ exact: 'here' }] } },
        target: { type: 'CARD', card: { url: 'https://b.test/q', selectors: [{ exact: 'there' }] } },
      },
      {
        connection: { id: 'd', curator: user('did:plc:p') },
        source: { type: 'CARD', card: { url: 'https://a.test/p' } },
        target: { type: 'URL', url: 'https://a.test/p/' },
      },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'c', direction: 'out', other: { url: 'https://b.test/q', quote: 'there' } });
  });
});

describe('urls', () => {
  it('compares loosely', () => {
    expect(urlKey('https://www.Example.com/a/')).toBe(urlKey('http://example.com/a#x'));
    expect(urlKey('https://example.com/a?b=1')).not.toBe(urlKey('https://example.com/a'));
  });
  it('asks with and without a trailing slash', () => {
    expect(urlVariants('https://a.test/p')).toEqual(['https://a.test/p', 'https://a.test/p/']);
    expect(urlVariants('https://a.test/p/')).toEqual(['https://a.test/p/', 'https://a.test/p']);
    expect(urlVariants('https://a.test/')).toEqual(['https://a.test/']);
  });
});

describe('fetchPageConnections', () => {
  it('reads both spellings, drops repeats and puts the newest first', async () => {
    const conn = (id: string, createdAt: string) => ({
      connection: { id, createdAt, curator: user('did:plc:p') },
      source: { type: 'URL', url: 'https://a.test/p' },
      target: { type: 'URL', url: `https://b.test/${id}` },
    });
    const calls: string[] = [];
    const fetcher = (async (input: string) => {
      if (!input.startsWith(SEMBLE_API)) return new Response('{}');
      calls.push(input);
      const asked = new URL(input).searchParams.get('url');
      const connections = asked === 'https://a.test/p' ? [conn('x', '2026-01-01'), conn('y', '2026-03-01')] : [conn('y', '2026-03-01'), conn('z', '2026-02-01')];
      return new Response(JSON.stringify({ connections, pagination: { hasMore: false } }));
    }) as typeof fetch;
    const r = await fetchPageConnections('https://a.test/p', fetcher);
    expect(calls).toHaveLength(2);
    expect(r.connections.map((c) => c.id)).toEqual(['y', 'z', 'x']);
    expect(r.truncated).toBe(false);
  });
});

describe('groupByCurator', () => {
  it('puts yours first', () => {
    const c = (id: string, did: string) => ({ id, curator: { did }, direction: 'out' as const, other: { url: 'https://x.test' } });
    const g = groupByCurator([c('1', 'did:me'), c('2', 'did:you'), c('3', 'did:me')], 'did:me');
    expect(g.yours.map((x) => x.id)).toEqual(['1', '3']);
    expect(g.others.map((x) => x.id)).toEqual(['2']);
    expect(groupByCurator([c('1', 'did:me')], undefined).others).toHaveLength(1);
  });
});

describe('untrusted ends', () => {
  it('drops ends that are not web addresses, and junk items', () => {
    const out = summarizeConnections('https://a.test/p', [
      null as never,
      {
        connection: { id: 'x', curator: { id: 'did:plc:p', avatarUrl: 'javascript:alert(1)' } },
        source: { type: 'URL', url: 'https://a.test/p' },
        target: { type: 'URL', url: 'javascript:alert(1)' },
      },
      {
        connection: { id: 'y', curator: { id: 'did:plc:p', avatarUrl: 'javascript:alert(1)' } },
        source: { type: 'URL', url: 'https://a.test/p' },
        target: { type: 'CARD', card: { url: 'https://b.test', selectors: 'nope' as never } },
      },
    ]);
    expect(out.map((c) => c.id)).toEqual(['y']);
    expect(out[0].curator.avatar).toBeUndefined();
  });

  it('keeps what one spelling found when the other fails', async () => {
    const fetcher = (async (input: string) => {
      if (new URL(input).searchParams.get('url')!.endsWith('/')) return new Response('', { status: 500 });
      return new Response(JSON.stringify({ connections: [{ connection: { id: 'k', curator: { id: 'did:x' } }, source: { type: 'URL', url: 'https://a.test/p' }, target: { type: 'URL', url: 'https://b.test/' } }] }));
    }) as typeof fetch;
    expect((await fetchPageConnections('https://a.test/p', fetcher)).connections).toHaveLength(1);
  });
});
