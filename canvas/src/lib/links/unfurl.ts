/** The browser side of /api/unfurl: a page's metadata, through epsilon's own function (pages don't send CORS headers). */

import type { LinkMeta } from './meta';

export async function fetchLinkMeta(url: string): Promise<LinkMeta> {
  const res = await fetch(`/api/unfurl?url=${encodeURIComponent(url)}`);
  const body = (await res.json().catch(() => null)) as (LinkMeta & { error?: string }) | null;
  if (!res.ok || !body || body.error) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body;
}
