/**
 * Everyone's public Semble connections that touch a web page, read from
 * Semble's own index (network.cosmik.connection.getForUrl on api.semble.so,
 * which is public and sends open CORS headers). Semble indexes connections
 * from every account, between URLs and between passages (annotation cards) on
 * URLs. It doesn't match connections drawn between two Semble cards (whose
 * ends are the cards' at:// addresses), so those are added from the backlink
 * index (sembleCardConnections.ts).
 */

import { fetchCardConnections } from './sembleCardConnections';

export const SEMBLE_API = 'https://api.semble.so/xrpc';

/** How many connections to read for one page at most. */
const PAGE_SIZE = 100;
const MAX_PAGES = 3;

/** One end of a connection, as Semble sends it. */
type RawEnd =
  | { type: 'URL'; url: string; metadata?: RawMeta }
  | { type: 'CARD'; card: { url: string; uri?: string; note?: string; selectors?: { exact?: string }[]; author?: RawUser } }
  | { type?: string; url?: string };

interface RawMeta {
  url?: string;
  title?: string;
  description?: string;
  siteName?: string;
  imageUrl?: string;
  author?: string;
}

interface RawUser {
  id: string;
  name?: string;
  handle?: string;
  avatarUrl?: string;
}

interface RawConnection {
  connection: { id: string; type?: string; note?: string; createdAt?: string; curator?: RawUser };
  source: RawEnd;
  target: RawEnd;
}

interface RawResponse {
  connections?: RawConnection[];
  pagination?: { hasMore?: boolean; totalCount?: number };
}

/** A connection from the page we asked about to another page. */
export interface PageConnection {
  id: string;
  /** SUPPORTS, OPPOSES, … (see connectionTypes.ts), when it has one. */
  type?: string;
  note?: string;
  createdAt?: string;
  /** Who made it. */
  curator: { did: string; handle?: string; name?: string; avatar?: string };
  /** Whether our page is the source (out) or the target (in). */
  direction: 'out' | 'in';
  /** The page at the other end. */
  other: {
    url: string;
    title?: string;
    description?: string;
    site?: string;
    image?: string;
    /** When that end is a passage on the page rather than the page itself. */
    quote?: string;
  };
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Only web addresses: anyone can write a connection, and its ends end up in links. */
export function webUrl(v: unknown): string | undefined {
  const s = str(v);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A loose key for comparing addresses: Semble keeps them as they were saved,
 * so the same page can come back with or without `www.`, a trailing slash or
 * a fragment.
 */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim().replace(/\/+$/, '');
  }
}

function endUrl(end: RawEnd | undefined): string | undefined {
  if (!end) return undefined;
  if (end.type === 'CARD' && 'card' in end) return webUrl(end.card?.url);
  return 'url' in end ? webUrl(end.url) : undefined;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function describeEnd(end: RawEnd, url: string): PageConnection['other'] {
  if (end.type === 'CARD' && 'card' in end) {
    const selectors = Array.isArray(end.card.selectors) ? end.card.selectors : [];
    const exact = selectors.map((s) => str(s?.exact)).find(Boolean);
    return { url, site: hostOf(url), quote: exact };
  }
  const meta = 'metadata' in end ? end.metadata : undefined;
  return {
    url,
    title: str(meta?.title),
    description: str(meta?.description),
    site: str(meta?.siteName) ?? hostOf(url),
    image: webUrl(meta?.imageUrl),
  };
}

/**
 * Semble's answer as connections from `url` to other pages. A connection
 * whose two ends are both this page (passages on it, say) has no other page
 * to show and is left out.
 */
export function summarizeConnections(url: string, raw: RawConnection[]): PageConnection[] {
  const ours = urlKey(url);
  const out: PageConnection[] = [];
  for (const c of raw) {
    if (!c || typeof c !== 'object' || !c.connection) continue;
    const id = str(c.connection?.id);
    const did = str(c.connection?.curator?.id);
    const src = endUrl(c.source);
    const tgt = endUrl(c.target);
    if (!id || !did || !src || !tgt) continue;
    const srcOurs = urlKey(src) === ours;
    const tgtOurs = urlKey(tgt) === ours;
    if (srcOurs === tgtOurs) continue;
    const direction = srcOurs ? 'out' : 'in';
    const [end, otherUrl] = srcOurs ? [c.target, tgt] : [c.source, src];
    const curator = c.connection.curator!;
    out.push({
      id,
      type: str(c.connection.type),
      note: str(c.connection.note),
      createdAt: str(c.connection.createdAt),
      curator: { did, handle: str(curator.handle), name: str(curator.name), avatar: webUrl(curator.avatarUrl) },
      direction,
      other: describeEnd(end, otherUrl),
    });
  }
  return out;
}

/**
 * The same page with and without a trailing slash on its path: Semble matches
 * the address exactly, and people save either.
 */
export function urlVariants(url: string): string[] {
  try {
    const u = new URL(url);
    if (u.pathname === '/' && !u.search) return [url];
    const alt = new URL(url);
    alt.pathname = u.pathname.endsWith('/') ? u.pathname.replace(/\/+$/, '') : `${u.pathname}/`;
    return [url, alt.toString()];
  } catch {
    return [url];
  }
}

async function fetchOne(url: string, fetcher: typeof fetch): Promise<{ raw: RawConnection[]; more: boolean }> {
  const raw: RawConnection[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const q = new URLSearchParams({ url, page: String(page), limit: String(PAGE_SIZE) });
    const res = await fetcher(`${SEMBLE_API}/network.cosmik.connection.getForUrl?${q}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Semble answered ${res.status}`);
    const body = (await res.json()) as RawResponse;
    if (Array.isArray(body.connections)) raw.push(...body.connections);
    if (!body.pagination?.hasMore) return { raw, more: false };
  }
  return { raw, more: true };
}

export interface ConnectionsResult {
  connections: PageConnection[];
  /** There were more than we read. */
  truncated: boolean;
}

/** Everyone's public connections from this page to others, newest first. */
export async function fetchPageConnections(url: string, fetcher: typeof fetch = fetch): Promise<ConnectionsResult> {
  // One spelling failing shouldn't hide what the other found; only all failing is an error.
  const spellings = urlVariants(url);
  // Connections drawn between Semble cards aren't in Semble's answer; they come from the backlink index, best effort.
  const [settled, viaCards] = await Promise.all([
    Promise.allSettled(spellings.map((u) => fetchOne(u, fetcher))),
    fetchCardConnections(url, fetcher).catch(() => [] as PageConnection[]),
  ]);
  const results = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
  if (!results.length && !viaCards.length) throw (settled[0] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  const connections: PageConnection[] = [];
  for (const c of [...summarizeConnections(url, results.flatMap((r) => r.raw)), ...viaCards]) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    connections.push(c);
  }
  connections.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return { connections, truncated: results.some((r) => r.more) };
}

/** Yours first, then everyone else's. */
export function groupByCurator(connections: PageConnection[], me: string | undefined): { yours: PageConnection[]; others: PageConnection[] } {
  const yours = connections.filter((c) => !!me && c.curator.did === me);
  const others = connections.filter((c) => !me || c.curator.did !== me);
  return { yours, others };
}
