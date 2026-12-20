/**
 * Semble connections whose end is a Semble card rather than the page's
 * address. A connection record can name either (`source`/`target` are a URL
 * or a card's at:// address), and Semble's own app has written both, but
 * Semble's getForUrl only finds the URL kind: a connection drawn between two
 * cards never shows up when you ask about the page those cards are of.
 *
 * So these are found the long way, from the network's backlink index
 * (Constellation): every card of the page, then every connection that points
 * at one of those cards, each read through Slingshot (a public record cache,
 * so no PDS has to be looked up per author), and the authors' names from the
 * Bluesky appview.
 */

import { PUBLIC_APPVIEW } from '../atproto/identity';
import { parseAtUri } from '../atproto/uri';
import { SEMBLE_CARD, SEMBLE_CONNECTION } from '../nsid';
import { urlKey, webUrl, type PageConnection } from './sembleConnections';

export const CONSTELLATION = 'https://constellation.microcosm.blue';
export const SLINGSHOT = 'https://slingshot.microcosm.blue';

/** Bounds on how far one lookup reaches: a much-saved page can have hundreds of cards. */
const MAX_CARDS = 20;
const MAX_CONNECTIONS = 100;
/** Requests in flight at once, so a much-saved page doesn't set off a burst these services would refuse. */
const PARALLEL = 8;
/** The whole lookup gives up after this long, so a slow service can't hold back Semble's own answer. */
export const CARD_LOOKUP_MS = 8_000;

interface Backlink {
  did: string;
  collection: string;
  rkey: string;
}

interface CardRecord {
  type?: string;
  url?: string;
  content?: { url?: string; metadata?: { title?: string; description?: string; siteName?: string; imageUrl?: string } };
}

interface ConnectionRecord {
  source?: string;
  target?: string;
  connectionType?: string;
  note?: string;
  createdAt?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** `fetcher` with at most `n` requests running at once, all cut off by `signal`. */
export function limited(fetcher: typeof fetch, n: number, signal: AbortSignal): typeof fetch {
  let active = 0;
  const waiting: (() => void)[] = [];
  return (async (input: RequestInfo | URL) => {
    if (active >= n) await new Promise<void>((go) => waiting.push(go));
    active++;
    try {
      signal.throwIfAborted();
      return await fetcher(input, { signal });
    } finally {
      active--;
      waiting.shift()?.();
    }
  }) as typeof fetch;
}

/**
 * The addresses the index might hold the page under: as given, and with or
 * without a trailing slash, a site's front page included (Constellation
 * matches exactly; Semble treats `https://x.com` and `https://x.com/` alike).
 */
export function cardSpellings(url: string): string[] {
  const out = new Set([url]);
  try {
    const u = new URL(url);
    if (!u.search && !u.hash) out.add(url.endsWith('/') ? url.replace(/\/+$/, '') : `${url}/`);
  } catch {
    // Not an address: just the one spelling.
  }
  return [...out];
}

export async function json<T>(fetcher: typeof fetch, url: string): Promise<T> {
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function backlinks(fetcher: typeof fetch, subject: string, source: string, limit: number): Promise<string[]> {
  const q = new URLSearchParams({ subject, source, limit: String(limit) });
  const body = await json<{ records?: Backlink[] }>(fetcher, `${CONSTELLATION}/xrpc/blue.microcosm.links.getBacklinks?${q}`);
  return (Array.isArray(body.records) ? body.records : [])
    .filter((r) => r && typeof r.did === 'string' && typeof r.rkey === 'string')
    .map((r) => `at://${r.did}/${r.collection}/${r.rkey}`);
}

export async function getRecord<T>(fetcher: typeof fetch, uri: string): Promise<T> {
  const at = parseAtUri(uri);
  if (!at) throw new Error(`Not an at:// address: ${uri}`);
  const q = new URLSearchParams({ repo: at.repo, collection: at.collection, rkey: at.rkey });
  const body = await json<{ value?: T }>(fetcher, `${SLINGSHOT}/xrpc/com.atproto.repo.getRecord?${q}`);
  if (!body.value || typeof body.value !== 'object') throw new Error('Record not found');
  return body.value;
}

function cardUrl(card: CardRecord): string | undefined {
  return webUrl(card.content?.url) ?? webUrl(card.url);
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

function isCardUri(v: string | undefined): v is string {
  return !!v && parseAtUri(v)?.collection === SEMBLE_CARD;
}

/** Up to 25 authors' handles, names and avatars at once. Missing ones just go without. */
export async function profiles(fetcher: typeof fetch, dids: string[]): Promise<Map<string, { handle?: string; name?: string; avatar?: string }>> {
  const out = new Map<string, { handle?: string; name?: string; avatar?: string }>();
  for (let i = 0; i < dids.length; i += 25) {
    const q = new URLSearchParams();
    for (const d of dids.slice(i, i + 25)) q.append('actors', d);
    try {
      const body = await json<{ profiles?: { did: string; handle?: string; displayName?: string; avatar?: string }[] }>(
        fetcher,
        `${PUBLIC_APPVIEW}/xrpc/app.bsky.actor.getProfiles?${q}`,
      );
      for (const p of body.profiles ?? []) {
        out.set(p.did, { handle: str(p.handle), name: str(p.displayName), avatar: webUrl(p.avatar) });
      }
    } catch {
      // Names are a nicety; the connections stand without them.
    }
  }
  return out;
}

/**
 * Connections from `url` to other pages that name one of the page's Semble
 * cards (anyone's) as an end. Best effort: what fails or runs out of time is
 * left out.
 */
export async function fetchCardConnections(url: string, fetch_: typeof fetch = fetch, ms = CARD_LOOKUP_MS): Promise<PageConnection[]> {
  const fetcher = limited(fetch_, PARALLEL, AbortSignal.timeout(ms));
  const ours = urlKey(url);
  const cardLists = await Promise.all(cardSpellings(url).map((s) => backlinks(fetcher, s, `${SEMBLE_CARD}:content.url`, 100).catch(() => [] as string[])));
  const cards = [...new Set(cardLists.flat())].slice(0, MAX_CARDS);
  if (!cards.length) return [];

  const linkLists = await Promise.all(
    cards.flatMap((card) => [
      backlinks(fetcher, card, `${SEMBLE_CONNECTION}:source`, 50).catch(() => [] as string[]),
      backlinks(fetcher, card, `${SEMBLE_CONNECTION}:target`, 50).catch(() => [] as string[]),
    ]),
  );
  const connUris = [...new Set(linkLists.flat())].slice(0, MAX_CONNECTIONS);
  const records = await Promise.all(
    connUris.map(async (uri) => {
      try {
        return { uri, value: await getRecord<ConnectionRecord>(fetcher, uri) };
      } catch {
        return null;
      }
    }),
  );

  // Each end that is a card is read once, for its address and what the page is called.
  const ends = new Map<string, Promise<CardRecord | null>>();
  const readCard = (uri: string) => {
    let p = ends.get(uri);
    if (!p) {
      p = getRecord<CardRecord>(fetcher, uri).catch(() => null);
      ends.set(uri, p);
    }
    return p;
  };
  const resolveEnd = async (end: string | undefined): Promise<{ url: string; card?: CardRecord } | null> => {
    if (isCardUri(end)) {
      const card = await readCard(end);
      // Only page cards: Semble's own answer already has connections on other kinds (annotations).
      const u = card && (card.type === undefined || card.type === 'URL') ? cardUrl(card) : undefined;
      return u ? { url: u, card: card! } : null;
    }
    const u = webUrl(end);
    return u ? { url: u } : null;
  };

  const found = await Promise.all(
    records.map(async (rec) => {
      if (!rec) return null;
      const v = rec.value;
      // Only what getForUrl can't see: at least one end must be a card.
      if (!isCardUri(v.source) && !isCardUri(v.target)) return null;
      const [src, tgt] = await Promise.all([resolveEnd(v.source), resolveEnd(v.target)]);
      if (!src || !tgt) return null;
      const srcOurs = urlKey(src.url) === ours;
      const tgtOurs = urlKey(tgt.url) === ours;
      if (srcOurs === tgtOurs) return null;
      const did = parseAtUri(rec.uri)?.repo;
      if (!did) return null;
      const other = srcOurs ? tgt : src;
      const meta = other.card?.content?.metadata;
      const c: PageConnection = {
        id: rec.uri,
        type: str(v.connectionType),
        note: str(v.note),
        createdAt: str(v.createdAt),
        curator: { did },
        direction: srcOurs ? 'out' : 'in',
        other: {
          url: other.url,
          title: str(meta?.title),
          description: str(meta?.description),
          site: str(meta?.siteName) ?? hostOf(other.url),
          image: webUrl(meta?.imageUrl),
        },
      };
      return c;
    }),
  );
  const out = found.filter((c): c is PageConnection => c !== null);
  if (!out.length) return out;

  const names = await profiles(fetcher, [...new Set(out.map((c) => c.curator.did))]);
  for (const c of out) Object.assign(c.curator, names.get(c.curator.did));
  return out;
}
