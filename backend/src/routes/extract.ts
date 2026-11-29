import type { Env } from '../types';
import { getSessionFromRequest } from '../services/oauth';
import { FeedProxyClient, FeedProxyError } from '../services/feed-proxy-client';
import { unwrapLink } from '../utils/saved-cleanup';

// POST /api/extract — fetch a URL and return extracted article content via the
// feed proxy (which runs Defuddle and caches the result).
export async function handleExtract(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: { url: string };
  try {
    body = (await request.json()) as { url: string };
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.url || typeof body.url !== 'string') {
    return new Response(JSON.stringify({ error: 'Missing url field' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    new URL(body.url);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid url' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const proxyClient = new FeedProxyClient(env);
    // A mail client's wrapper (Gmail's google.com/url?q=) answers with a page of
    // its own, not a redirect: fetch what it wraps.
    const extracted = await proxyClient.extract(unwrapLink(body.url), { userDid: session.did });
    return new Response(JSON.stringify(extracted), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    // Forward `blocked`: "the site refused our fetcher" and "our proxy broke"
    // are the same 502 to HTTP but not to the reader — only the first has a way
    // forward (the browser extension, which reads the page they can already
    // see). Dropping the flag here is what left that save a dead end.
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Failed to extract article',
        blocked: error instanceof FeedProxyError && error.blocked === true,
        // A PDF the proxy couldn't read: the extension would hit the same wall.
        pdf: error instanceof FeedProxyError && error.pdf === true,
        // ...and one this reader's plan doesn't include: the way through is upgrading.
        ...(error instanceof FeedProxyError && error.upgradeRequired
          ? { code: 'upgrade_required' }
          : {}),
        // ...and which kind of file it was, for the reader's note.
        ...(error instanceof FeedProxyError && error.format ? { format: error.format } : {}),
      }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}
