import { describe, expect, it } from 'vitest';
import { allowedUrl, unfurl } from '../../../functions/api/unfurl';

describe('allowedUrl', () => {
  it('lets public web addresses through', () => {
    expect(allowedUrl('https://example.com/a')?.href).toBe('https://example.com/a');
    expect(allowedUrl('http://93.184.216.34/')).not.toBeNull();
  });
  it('refuses local, private and odd addresses', () => {
    for (const u of [
      'file:///etc/passwd',
      'http://localhost/',
      'http://localhost./',
      'http://foo.localhost./',
      'http://metadata.google.internal./',
      'http://198.18.0.1/',
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://172.20.0.1/',
      'http://169.254.169.254/latest',
      'http://[::1]/',
      'http://printer.local/',
      'https://example.com:8443/',
      'https://user:pw@example.com/',
      'not a url',
    ])
      expect(allowedUrl(u), u).toBeNull();
  });
});

const html = (body: string, init: ResponseInit = {}) =>
  new Response(body, { ...init, headers: { 'content-type': 'text/html; charset=utf-8', ...(init.headers ?? {}) } });

describe('unfurl', () => {
  it('follows a safe redirect and parses the page it lands on', async () => {
    const seen: string[] = [];
    const fetcher = (async (url: string) => {
      seen.push(url);
      if (url === 'https://short.test/x') return new Response(null, { status: 301, headers: { location: 'https://example.com/post' } });
      return html('<head><title>Landed</title></head>');
    }) as typeof fetch;
    const out = await unfurl('https://short.test/x', fetcher);
    expect(seen).toEqual(['https://short.test/x', 'https://example.com/post']);
    expect(out).toMatchObject({ url: 'https://example.com/post', title: 'Landed' });
  });

  it('refuses a redirect to a private address', async () => {
    const fetcher = (async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } })) as unknown as typeof fetch;
    expect(await unfurl('https://evil.test/', fetcher)).toMatchObject({ status: 502 });
  });

  it('shows an image link as its own picture', async () => {
    const fetcher = (async () => new Response('x', { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    expect(await unfurl('https://example.com/cat.png', fetcher)).toEqual({ url: 'https://example.com/cat.png', image: 'https://example.com/cat.png' });
  });

  it('decodes the page in its own charset', async () => {
    const bytes = new Uint8Array([...new TextEncoder().encode('<head><title>caf'), 0xe9, ...new TextEncoder().encode('</title></head>')]);
    const fetcher = (async () => new Response(bytes, { headers: { 'content-type': 'text/html; charset=windows-1252' } })) as unknown as typeof fetch;
    expect(await unfurl('https://example.com/', fetcher)).toMatchObject({ title: 'café' });
  });

  it('reports a site error', async () => {
    const fetcher = (async () => html('nope', { status: 403 })) as unknown as typeof fetch;
    expect(await unfurl('https://example.com/', fetcher)).toEqual({ error: 'The site answered HTTP 403', status: 502 });
  });
});
