/**
 * GET /api/unfurl?url=… → what the page says about itself (LinkMeta) as JSON.
 *
 * The browser can't read other sites' HTML (CORS), so link cards ask this
 * function. It fetches only public http(s) pages, follows a few redirects
 * (checking each hop), reads at most the first 512 KB, and parses the head.
 */

import { parseMeta, type LinkMeta } from '../../src/lib/links/meta';

const MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;

function json(body: unknown, status = 200, maxAge = 86400): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': status === 200 ? `public, max-age=${maxAge}` : 'no-store',
      // No CORS header: only the app's own pages (same origin) may read this.
    },
  });
}

/** Only public web addresses: no local names, private or reserved IP literals, or odd ports. */
export function allowedUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  // A trailing dot names the same host ("localhost." is localhost).
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal')) return null;
  // IPv6 literals, and IPv4 literals in private or reserved ranges.
  if (host.startsWith('[')) return null;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return null;
    if (a === 169 && b === 254) return null;
    if (a === 172 && b >= 16 && b <= 31) return null;
    if (a === 192 && b === 168) return null;
    if (a === 192 && b === 0 && Number(v4[3]) === 0) return null;
    if (a === 198 && (b === 18 || b === 19)) return null;
    if (a === 100 && b >= 64 && b <= 127) return null;
  }
  return u;
}

/** The page's character set, from the header or an early <meta charset>, if TextDecoder knows it. */
function charsetOf(contentType: string, head: string): string {
  const label =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]{0,200}?charset=["']?([\w-]+)/i.exec(head.slice(0, 2048))?.[1] ??
    'utf-8';
  try {
    new TextDecoder(label);
    return label;
  } catch {
    return 'utf-8';
  }
}

/** The start of the body, up to MAX_BYTES or the end of the head, decoded in the page's own charset. */
async function readHead(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  // Latin-1 keeps every byte, so ASCII markup can be found before the real charset is known.
  const peek = new TextDecoder('latin1');
  const chunks: Uint8Array[] = [];
  let size = 0;
  let tail = '';
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    const text = tail + peek.decode(value);
    // The head is all we need.
    if (/<\/head\s*>/i.test(text)) break;
    tail = text.slice(-16);
  }
  void reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, MAX_BYTES));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, all.byteLength - at);
    all.set(part, at);
    at += part.byteLength;
    if (at >= all.byteLength) break;
  }
  const charset = charsetOf(res.headers.get('content-type') ?? '', peek.decode(all.subarray(0, 2048)));
  return new TextDecoder(charset).decode(all);
}

export async function unfurl(target: string, fetcher: typeof fetch = fetch): Promise<LinkMeta | { error: string; status: number }> {
  let url = allowedUrl(target);
  if (!url) return { error: 'Not a public web address', status: 400 };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; ; hop++) {
    const res = await fetcher(url.href, {
      redirect: 'manual',
      signal,
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; SkyreaderCanvas-unfurl/1.0)',
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      void res.body?.cancel().catch(() => {});
      const next: URL | null = hop < MAX_REDIRECTS ? allowedUrl(new URL(res.headers.get('location')!, url).href) : null;
      if (!next) return { error: 'Too many or unsafe redirects', status: 502 };
      url = next;
      continue;
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return { error: `The site answered HTTP ${res.status}`, status: 502 };
    }
    const type = res.headers.get('content-type') ?? '';
    if (type.startsWith('image/')) {
      void res.body?.cancel().catch(() => {});
      return { url: url.href, image: url.href };
    }
    if (!/html|xml/i.test(type)) {
      void res.body?.cancel().catch(() => {});
      return { url: url.href };
    }
    return parseMeta(await readHead(res), url.href);
  }
}

export const onRequestGet = async ({ request }: { request: Request }): Promise<Response> => {
  const target = new URL(request.url).searchParams.get('url');
  if (!target) return json({ error: 'Missing url' }, 400);
  try {
    const out = await unfurl(target);
    return 'error' in out ? json({ error: out.error }, out.status) : json(out);
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return json({ error: timedOut ? 'The site took too long to answer' : 'Could not reach the site' }, 502);
  }
};
