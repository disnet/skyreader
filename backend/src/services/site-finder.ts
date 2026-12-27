/**
 * Finding a site to follow, by its name or its address, with its latest posts so a reader
 * knows what they'd be following (routes/sites.ts).
 *
 * By name, only what's public is found. Atmosphere publications are. A feed's address can be
 * one reader's own (a paid podcast, a signed link), and nobody says which: so one is only
 * found when several readers follow it, none of them keeps it private, and its address
 * doesn't look like it has a secret in it.
 */
import type { Env } from '../types';
import { rssSubscriptionPredicate } from '../routes/ingest';
import { discoverSite } from '../routes/feeds-v2';
import { decodeEntities } from '../utils/html-text';
import { FeedProxyClient } from './feed-proxy-client';
import { feedUrlKey } from './feed-url-key';
import { isLocalOnlyFeedUrl, notLocalOnlySql } from './local-only-sources';
import { privateFeedSignal } from './private-feed';

/** Readers that make a feed public knowledge. */
export const KNOWN_BY = 3;
const MOST_FOUND = 20;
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

/** Throws when there's an address and its site can't be read. */
export async function findSites(env: Env, did: string, query: string): Promise<FoundSite[]> {
  const address = asAddress(query);
  const found = address ? await atAddress(env, address) : await byName(env, query);
  const { results } = await env.DB.prepare(
    'SELECT record_uri, feed_url FROM subscriptions_cache WHERE user_did = ? AND active = 1'
  )
    .bind(did)
    .all<{ record_uri: string; feed_url: string | null }>();
  const followed = new Map(
    results.map((row) => [feedUrlKey(row.feed_url ?? ''), row.record_uri.split('/').pop()!])
  );
  return found.map((site) => ({ ...site, rkey: followed.get(feedUrlKey(site.source)) ?? null }));
}

async function atAddress(env: Env, address: string): Promise<Found[]> {
  const { feeds, standardSite } = await discoverSite(env, address);
  const client = new FeedProxyClient(env);
  const reading = feeds.slice(0, MOST_FEEDS).map(async (source): Promise<Found> => {
    // One that can't be read just now can still be followed.
    const feed = await client.fetchFeed(source, undefined, PREVIEW).catch(() => null);
    return {
      kind: 'feed',
      source,
      author: null,
      title: decodeEntities(feed?.title || '') || hostOf(source),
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

function preview(posts: { title?: string; publishedAt?: string }[]): Found['posts'] {
  return posts
    .map(({ title, publishedAt }) => ({
      title: decodeEntities(title || '') || 'Untitled',
      publishedAt: Date.parse(publishedAt ?? '') || null,
    }))
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, PREVIEW);
}

/** SQL: the first few of these posts, as JSON. */
const latest = (posts: string) =>
  `(SELECT json_group_array(json_object('title', i.title, 'publishedAt', i.published_at))
      FROM (${posts} LIMIT ${PREVIEW}) i)`;

async function byName(env: Env, name: string): Promise<Found[]> {
  const like = `%${name.replace(/[\\%_]/g, '\\$&')}%`;
  const [feeds, publications] = await Promise.all([
    env.DB.prepare(
      `SELECT f.*, ${latest(
        `SELECT fi.item_json ->> '$.title' AS title, fi.published_at FROM feed_items fi
          WHERE fi.feed_url = f.source AND fi.published_at IS NOT NULL
          ORDER BY fi.published_at DESC`
      )} AS posts
         FROM (SELECT f.feed_url AS source, f.title, f.site_url,
                      COUNT(DISTINCT sc.user_did) AS readers
                 FROM feeds f JOIN subscriptions_cache sc ON sc.feed_url = f.feed_url
                WHERE (f.title LIKE ?1 ESCAPE '\\' OR f.site_url LIKE ?1 ESCAPE '\\')
                  AND ${rssSubscriptionPredicate('sc')} AND ${notLocalOnlySql('sc')}
                GROUP BY f.feed_url
               HAVING readers >= ${KNOWN_BY} AND MAX(sc.keep_private) = 0
                ORDER BY readers DESC, f.feed_url LIMIT ${MOST_FOUND}) f`
    )
      .bind(like)
      .all<{ source: string; title: string | null; site_url: string | null; posts: string }>(),
    env.DB.prepare(
      `SELECT p.*, ${latest(
        `SELECT d.record_json ->> '$.title' AS title, d.published_at FROM documents_v2 d
          WHERE d.author_did = substr(p.source, 6, instr(substr(p.source, 6), '/') - 1)
            AND d.site_uri = p.source AND d.published_at IS NOT NULL
          ORDER BY d.published_at DESC`
      )} AS posts
         FROM (SELECT publication_uri AS source, name AS title, base_url AS site_url, icon
                 FROM publications_cache_v2
                WHERE (name LIKE ?1 ESCAPE '\\' OR base_url LIKE ?1 ESCAPE '\\')
                  AND publication_uri LIKE 'at://did:%'
                ORDER BY cached_at DESC LIMIT ${MOST_FOUND}) p`
    )
      .bind(like)
      .all<{
        source: string;
        title: string | null;
        site_url: string | null;
        icon: string | null;
        posts: string;
      }>(),
  ]);

  const found: Found[] = [
    ...publications.results.map((row): Found => ({
      kind: 'document',
      source: row.source,
      author: row.source.split('/')[2],
      title: row.title || hostOf(row.site_url ?? ''),
      siteUrl: row.site_url,
      icon: row.icon,
      posts: stored(row.posts),
    })),
    ...feeds.results
      .filter((row) => !privateFeedSignal(row.source) && !isLocalOnlyFeedUrl(row.source))
      .map((row): Found => ({
        kind: 'feed',
        source: row.source,
        author: null,
        title: decodeEntities(row.title || '') || hostOf(row.source),
        siteUrl: row.site_url,
        icon: null,
        posts: stored(row.posts),
      })),
    // One with nothing to show for itself is most likely gone.
  ].filter((site) => site.posts.length > 0);
  // Those whose name starts with it first.
  const start = name.toLowerCase();
  const rank = (site: Found) =>
    Number(!site.title.toLowerCase().replace(/^the /, '').startsWith(start.replace(/^the /, '')));
  return found.sort((a, b) => rank(a) - rank(b)).slice(0, MOST_FOUND);
}

function stored(json: string): Found['posts'] {
  return (JSON.parse(json) as { title: unknown; publishedAt: number | null }[]).map((post) => ({
    title: (typeof post.title === 'string' && decodeEntities(post.title)) || 'Untitled',
    publishedAt: post.publishedAt,
  }));
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Untitled';
  }
}
