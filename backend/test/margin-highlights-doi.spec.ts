import { env } from 'cloudflare:test';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleV2MarginHighlights } from '../src/routes/feeds-v2';

/**
 * POST /api/v2/margin-highlights asks the proxy for Margin's public notes on a
 * page. When the reader saved that page with a DOI, the DOI rides along so the
 * paper's other addresses are asked about too.
 */

const URL_UNDER_READ = 'https://example.com/an-article';

describe('community highlights for a saved paper', () => {
  let originalFetch: typeof fetch;
  let bodies: unknown[];

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    bodies = [];
    (env as Env).FEED_PROXY_URL = 'https://proxy.example';
    (env as Env).FEED_PROXY_SECRET = 'test-secret';
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ notes: [], capped: false }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function request(url: string): Request {
    return new Request('https://api.example/api/v2/margin-highlights', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  }

  it("passes the DOI the reader's save of the page declared, and the URL alone otherwise", async () => {
    const did = `did:plc:doi${Math.random().toString(36).slice(2, 8)}`;
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, url_normalized, title, saved_at, source, doi)
       VALUES (?, '3mwhuiodre91s', ?, ?, 'Paper', 1000, 'url', '10.5555/abc')`
    )
      .bind(did, `${URL_UNDER_READ}?utm_source=x`, URL_UNDER_READ)
      .run();

    expect(
      (await handleV2MarginHighlights(request(`${URL_UNDER_READ}?utm_source=y`), env, did)).status
    ).toBe(200);
    // A page this reader didn't save sends the URL alone.
    expect(
      (await handleV2MarginHighlights(request('https://example.com/other'), env, did)).status
    ).toBe(200);

    expect(bodies).toEqual([
      { url: `${URL_UNDER_READ}?utm_source=y`, doi: '10.5555/abc' },
      { url: 'https://example.com/other' },
    ]);
  });
});
