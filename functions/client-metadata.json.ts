/**
 * Cloudflare Pages Function serving /client-metadata.json, the OAuth client_id.
 * Built from the request's own origin, so production, a custom domain and every
 * preview deploy each get metadata naming themselves, with nothing to configure.
 */

import { clientMetadata } from '../src/lib/atproto/client-metadata';

export const onRequestGet = ({ request }: { request: Request }): Response =>
  new Response(JSON.stringify(clientMetadata(new URL(request.url).origin), null, 2), {
    headers: {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
    },
  });
