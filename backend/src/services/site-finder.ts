/**
 * Finding a site to follow, by its name or its address (routes/sites.ts).
 *
 * An address is read, and answers with what can be followed there and its latest posts, so a
 * reader knows what they'd get. A look keeps nothing: the feed may be one nobody follows.
 *
 * A name only leads to a site's own page, whose address is then looked up like any other. A
 * feed's address is never given away: it can be one reader's own (a paid podcast, a signed
 * link), and nobody says which. Nor is a publication taken at its word about whose site it
 * is, which only reading that site can tell.
 */
import type { Env } from '../types';
import { rssSubscriptionPredicate } from '../routes/ingest';
import { discoverSite } from '../routes/feeds-v2';
import { decodeEntities } from '../utils/html-text';
import { FeedProxyClient, FeedProxyError } from './feed-proxy-client';
import { feedUrlKey } from './feed-url-key';
import { isLocalOnlyFeedUrl, notLocalOnlySql } from './local-only-sources';
import { privateFeedSignal } from './private-feed';
import { asText } from './sites';

/** Readers who don't keep a feed private that make its site public knowledge. */
export const KNOWN_BY = 3;
const MOST_NAMED = 20;
/** Matches read from each table, before those that can't be shown are left out. */
const MOST_READ = 100;
/** Feeds of one site: some name one for each tag. */
const MOST_FEEDS = 4;
const PREVIEW = 3;

export interface FoundSite {
  kind: 'feed' | 'document';
  /** What to follow: the feed's url, or the publication's uri. */
  source: string;
  /** A publication's writer. */
  author: string | null;
  title: string;
  siteUrl: string | null;
  icon: string | null;
  /** The subscription's, if the reader follows it. */
  rkey: string | null;
  posts: { title: string; publishedAt: number | null }[];
}

type Found = Omit<FoundSite, 'rkey'>;

/** A site known by that name. Looking up its address says what can be followed there. */
export interface NamedSite {
  title: string;
  siteUrl: string;
  icon: string | null;
}

/** "example.com/blog", but not "Dr. Smith". */
export function asAddress(query: string): string | null {
  if (/\s/.test(query)) return null;
  const url = /^https?:\/\//i.test(query) ? query : `https://${query}`;
  try {
    return /\.[^.\d][^.]*$/.test(new URL(url).hostname) ? url : null;
  } catch {
    return null;
  }
}

/** Throws a FeedProxyError when there's an address, its site can't be read and no name matches. */
export async function findSites(
  env: Env,
  did: string,
  query: string
): Promise<{ found: FoundSite[]; named: NamedSite[] }> {
  const address = asAddress(query);
  // "Node.js" may be either.
  const named = address && query.includes('/') ? [] : await byName(env, query);
  if (!address) return { found: [], named };
  let found: Found[];
  try {
    found = await atAddress(env, address);
  } catch (error) {
    if (named.length > 0) return { found: [], named };
    throw error;
  }
  const { results } = await env.DB.prepare(
    `SELECT record_uri, source_type, subject_did, feed_url FROM subscriptions_cache
      WHERE user_did = ? AND active = 1 ORDER BY id`
  )
    .bind(did)
    .all<{
      record_uri: string;
      source_type: string | null;
      subject_did: string | null;
      feed_url: string | null;
    }>();
  // All of a writer's publications can be followed at once.
  const follows = (site: Found) =>
    results.find((row) =>
      row.feed_url
        ? feedUrlKey(row.feed_url) === feedUrlKey(site.source)
        : row.source_type === 'atproto.documents' && row.subject_did === site.author
    );
  return {
    found: found.map((site) => ({
      ...site,
      rkey: follows(site)?.record_uri.split('/').pop() ?? null,
    })),
    named,
  };
}

async function atAddress(env: Env, address: string): Promise<Found[]> {
  const { feeds, standardSite } = await discoverSite(env, address).catch((error) => {
    if (error instanceof FeedProxyError) throw error;
    console.error('Site lookup error:', error);
    throw new FeedProxyError('Could not read that site');
  });
  const client = new FeedProxyClient(env);
  const reading = feeds.slice(0, MOST_FEEDS).map(async (source): Promise<Found> => {
    // One that can't be read just now can still be followed.
    const feed = await client.previewFeed(source, PREVIEW).catch(() => null);
    return {
      kind: 'feed',
      source,
      author: null,
      title: decodeEntities(asText(feed?.title)) || hostOf(source),
      siteUrl: feed?.siteUrl ?? null,
      icon: null,
      posts: preview(feed?.items ?? []),
    };
  });
  if (!standardSite) return Promise.all(reading);
  const { did, publicationUri, name, url, iconUrl } = standardSite;
  const documents = await client
    .fetchDocumentsBatch([{ did, siteUri: publicationUri }])
    .then(([entry]) => entry?.documents ?? [])
    .catch(() => []);
  const publication: Found = {
    kind: 'document',
    source: publicationUri,
    author: did,
    title: name,
    siteUrl: url ?? null,
    icon: iconUrl ?? null,
    posts: preview(documents),
  };
  return [publication, ...(await Promise.all(reading))];
}

function preview(posts: { title?: unknown; publishedAt?: string }[]): Found['posts'] {
  return posts
    .map(({ title, publishedAt }) => ({
      title: decodeEntities(asText(title)) || 'Untitled',
      publishedAt: Date.parse(publishedAt ?? '') || null,
    }))
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, PREVIEW);
}

async function byName(env: Env, name: string): Promise<NamedSite[]> {
  // Not LIKE, whose patterns D1 keeps under 50 bytes.
  const has = (column: string) => `instr(lower(replace(${column}, '&amp;', '&')), lower(?1)) > 0`;
  const [feeds, publications] = await Promise.all([
    env.DB.prepare(
      `SELECT f.feed_url, f.title, f.site_url, COUNT(DISTINCT sc.user_did) AS readers
         FROM feeds f JOIN subscriptions_cache sc ON sc.feed_url = f.feed_url
        WHERE (${has('f.title')} OR ${has('f.site_url')}) AND sc.keep_private = 0
          AND ${rssSubscriptionPredicate('sc')} AND ${notLocalOnlySql('sc')}
        GROUP BY f.feed_url HAVING readers >= ${KNOWN_BY}
        ORDER BY readers DESC, f.feed_url LIMIT ${MOST_READ}`
    )
      .bind(name)
      .all<{ feed_url: string; title: string | null; site_url: string | null; readers: number }>(),
    // One with no posts is most likely gone.
    env.DB.prepare(
      `SELECT p.name AS title, p.base_url AS site_url, p.icon,
              (SELECT COUNT(DISTINCT sc.user_did) FROM subscriptions_cache sc
                WHERE sc.feed_url = p.publication_uri) AS readers
         FROM publications_cache_v2 p
        WHERE (${has('p.name')} OR ${has('p.base_url')}) AND p.publication_uri LIKE 'at://did:%'
          AND EXISTS (SELECT 1 FROM documents_v2 d
                WHERE d.author_did = substr(p.publication_uri, 6, instr(substr(p.publication_uri, 6), '/') - 1)
                  AND d.site_uri = p.publication_uri)
        ORDER BY readers DESC, p.publication_uri LIMIT ${MOST_READ}`
    )
      .bind(name)
      .all<{
        title: string | null;
        site_url: string | null;
        icon: string | null;
        readers: number;
      }>(),
  ]);

  const open = feeds.results.filter(
    (row) => !privateFeedSignal(row.feed_url) && !isLocalOnlyFeedUrl(row.feed_url)
  );
  // Those whose name starts with it first, then the most read.
  const plain = (text: string) => text.toLowerCase().replace(/^the /, '');
  const sites = [...publications.results, ...open.map((row) => ({ ...row, icon: null }))]
    .flatMap(({ title, site_url, icon, readers }) => {
      const siteUrl = homeOf(site_url);
      if (!siteUrl) return [];
      const site = { title: decodeEntities(title || '') || hostOf(siteUrl), siteUrl, icon };
      return [{ site, readers, starts: plain(site.title).startsWith(plain(name)) }];
    })
    .sort((a, b) => Number(b.starts) - Number(a.starts) || b.readers - a.readers);
  const byHome = new Map<string, NamedSite>();
  for (const { site } of sites) {
    const key = feedUrlKey(site.siteUrl.replace(/\/$/, ''));
    if (!byHome.has(key)) byHome.set(key, site);
  }
  return [...byHome.values()].slice(0, MOST_NAMED);
}

/** A site's address, without what a query could give away. */
function homeOf(siteUrl: string | null): string | null {
  if (!siteUrl || !/^https?:\/\//i.test(siteUrl) || privateFeedSignal(siteUrl)) return null;
  try {
    const url = new URL(siteUrl);
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Untitled';
  }
}
