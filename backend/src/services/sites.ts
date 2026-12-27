/**
 * What a reader follows, as the phone app's Feeds page has it: by site, each with its
 * latest few posts however old they are, and how it stands on the page (its room, and the
 * rules that keep posts off it).
 *
 * Whether a rule hides a post is the app's to work out, so that one on titles takes effect
 * at once and without a connection. One on length needs `words`, which the sites have only
 * once they have such a rule, and a site's own list of posts always has. Here a site with rules, or with posts hidden by hand, is only
 * sent further back, so that enough is left to show. A post hidden by hand has a `hidden`
 * label, and an opened one the `read` label the web app sets too.
 *
 * A site is a feed (`feed_items`), newsletters and the other private sources among them, or
 * an Atmosphere publication (`documents_v2`, whatever `documents_v2_enabled` says, as in
 * routes/greader.ts).
 */
import type { Env } from '../types';
import { rssSubscriptionPredicate } from '../routes/ingest';
import { getUserSettings, type ContentLabelPreferences } from '../routes/settings';
import { countWords, decodeEntities, escapeHtml, publicExcerpt } from '../utils/html-text';
import { documentBlobUrl, documentHtml } from './document-html';
import { needsBlobInflation } from './document-store';
import {
  buildCanonicalUrl,
  looseSiteMeta,
  readSelfLabels,
  type DocumentRecord,
} from './standard-site';

/** Posts sent for a site: three are shown, and hiding one brings up the next. */
export const LATEST = 8;
/** For a site whose posts may be hidden. */
export const LATEST_WITH_HIDDEN = 30;
/** Sites read in one query. Fewer when the posts come with their text, to count its words. */
const SITES_PER_QUERY = 50;
const SITES_PER_QUERY_WITH_WORDS = 5;
/** Posts on one page of a site's own list, or of the one long list. */
export const PAGE = 50;
/** How far back the one long list goes. */
export const RIVER_MS = 30 * 24 * 60 * 60 * 1000;
/** How much of a text is read to find its first lines, past any markup it opens with. */
const OPENING_CHARS = 6000;
/** A document's record over this is a long read, and isn't loaded to count its words. */
const MAX_COUNTED_RECORD = 60_000;

export const DEFAULT_ROOM = 2;
const MAX_RULES = 20;
const MAX_RULE_TITLE = 100;
const MAX_RULE_WORDS = 1000;

/** Hides posts with this in the title, in any case, or shorter than this many words. */
export type SiteRule = { title: string } | { under: number };

export interface SitePost {
  /** What its labels go under: a feed item's guid, or a document's record uri. */
  id: string;
  url: string | null;
  title: string;
  author: string | null;
  /** Its first lines, as text. */
  excerpt: string;
  image: string | null;
  /** Epoch ms. */
  publishedAt: number;
  /** Null when not known: only its summary came with the feed, or it's a long one. */
  words: number | null;
  read: boolean;
  hidden: boolean;
  /** What the writer says is in it, when the reader asked to be warned of that. */
  warning: string | null;
}

export interface Site {
  /** The subscription's. */
  rkey: string;
  kind: 'feed' | 'document';
  title: string;
  siteUrl: string | null;
  icon: string | null;
  folder: string | null;
  room: number;
  rules: SiteRule[];
}

interface Followed extends Site {
  /** The feed's url, or the publication's uri; none for all an author writes. */
  source: string;
  author: string | null;
}

interface SiteRow {
  record_uri: string;
  feed_url: string | null;
  source_type: string | null;
  subject_did: string | null;
  category: string | null;
  title: string | null;
  site_url: string | null;
  icon: string | null;
  room: number | null;
  rules: string | null;
}

/** The reader's active subscriptions that have posts, or the one with this rkey. */
export async function followedSites(env: Env, did: string, rkey?: string): Promise<Followed[]> {
  const { results } = await env.DB.prepare(
    `SELECT sc.record_uri, sc.feed_url, sc.source_type, sc.subject_did,
            NULLIF(sc.category, '') AS category,
            COALESCE(NULLIF(sc.custom_title, ''), NULLIF(sc.title, ''), NULLIF(f.title, ''),
                     NULLIF(p.name, '')) AS title,
            COALESCE(NULLIF(sc.site_url, ''), NULLIF(f.site_url, ''), p.base_url) AS site_url,
            COALESCE(NULLIF(sc.custom_icon_url, ''), p.icon) AS icon,
            l.room, l.rules
       FROM subscriptions_cache sc
       LEFT JOIN feeds f ON f.feed_url = sc.feed_url
       LEFT JOIN publications_cache_v2 p ON p.publication_uri = sc.feed_url
       LEFT JOIN site_layouts l
         ON l.user_did = sc.user_did
        AND l.rkey = replace(sc.record_uri, rtrim(sc.record_uri, replace(sc.record_uri, '/', '')), '')
      WHERE sc.user_did = ? AND sc.active = 1
        AND ((${rssSubscriptionPredicate('sc')} AND sc.feed_url <> '')
          OR (sc.source_type = 'atproto.documents' AND sc.subject_did IS NOT NULL))
      ORDER BY sc.id`
  )
    .bind(did)
    .all<SiteRow>();

  // Old rows can hold one feed twice (routes/subscriptions.ts).
  const seen = new Set<string>();
  const sites: Followed[] = [];
  for (const row of results) {
    const kind = row.source_type === 'atproto.documents' ? 'document' : 'feed';
    const source = row.feed_url ?? '';
    const author = kind === 'document' ? row.subject_did : null;
    const key = `${author ?? ''}\n${source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sites.push({
      rkey: row.record_uri.split('/').pop()!,
      kind,
      title: row.title ?? hostOf(row.site_url ?? source) ?? 'Untitled',
      siteUrl: row.site_url,
      icon: row.icon,
      folder: row.category,
      room: row.room ?? DEFAULT_ROOM,
      rules: storedRules(row.rules),
      source,
      author,
    });
  }
  return rkey === undefined ? sites : sites.filter((site) => site.rkey === rkey);
}

/** What the app is told of a site. */
export function siteView({ source: _source, author: _author, ...site }: Followed): Site {
  return site;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function storedRules(raw: string | null): SiteRule[] {
  try {
    return parseRules(raw ? JSON.parse(raw) : []) ?? [];
  } catch {
    return [];
  }
}

/** Rules as an app sends them, or null if they aren't. */
export function parseRules(raw: unknown): SiteRule[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_RULES) return null;
  const rules: SiteRule[] = [];
  for (const rule of raw as Record<string, unknown>[]) {
    if (typeof rule?.title === 'string') {
      const title = rule.title.trim();
      if (!title || title.length > MAX_RULE_TITLE) return null;
      rules.push({ title });
    } else if (
      Number.isInteger(rule?.under) &&
      (rule.under as number) > 0 &&
      (rule.under as number) <= MAX_RULE_WORDS
    ) {
      rules.push({ under: rule.under as number });
    } else {
      return null;
    }
  }
  return rules;
}

/** Changes how a site stands on the page. What's left out stays. */
export async function layOut(
  env: Env,
  did: string,
  rkey: string,
  { room, rules }: { room?: number; rules?: SiteRule[] }
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO site_layouts (user_did, rkey, room, rules) VALUES (?1, ?2, COALESCE(?3, ?5), ?4)
     ON CONFLICT(user_did, rkey) DO UPDATE SET
       room = COALESCE(?3, room), rules = COALESCE(?4, rules), updated_at = unixepoch()`
  )
    .bind(did, rkey, room ?? null, rules ? JSON.stringify(rules) : null, DEFAULT_ROOM)
    .run();
}

// --- posts -----------------------------------------------------------------------

interface PostRow {
  /** Its site's place in the list that was asked for. */
  site: number;
  id: string;
  n: number;
  published_at: number | null;
  first_seen_at: number;
  /** False when its date is only when it was first seen. */
  wasDated?: false;
  /** From here to `body`, whatever the feed or the record had there, text or not. */
  url: unknown;
  title: unknown;
  author: unknown;
  image: unknown;
  opening: string | null;
  /** A feed item's text, or a document's record. */
  body: unknown;
  words: number | null;
  read: number;
  hidden: number;
  labels: string | null;
  author_did: string | null;
  site_uri: string | null;
  path: unknown;
  base_url: string | null;
}

/** ?1 is the reader. Posts skipped because they came before a new subscription weren't opened. */
const labelSql = (label: 'read' | 'hidden', key: string) => `EXISTS (
    SELECT 1 FROM item_labels_cache il
     WHERE il.user_did = ?1 AND il.item_key = ${key} AND il.label = '${label}'
       AND il.deleted_at IS NULL AND il.props ->> '$.skipped' IS NOT 1)`;

/**
 * Whether a feed item's text may be the whole post. One with nothing but a summary has that
 * as its text too (feed-proxy's parser), and there's no telling which it is.
 */
export const hasWholeItem = (fi: string) =>
  `(${fi}.item_json ->> '$.content') IS NOT (${fi}.item_json ->> '$.summary')`;

/** `s` is a site, `fi` its post. */
const feedColumns = (withWords: boolean) => `s.key AS site, fi.guid AS id, fi.seq AS n,
    fi.published_at, fi.first_seen_at,
    fi.item_json ->> '$.url' AS url, fi.item_json ->> '$.title' AS title,
    fi.item_json ->> '$.author' AS author, fi.item_json ->> '$.imageUrl' AS image,
    substr(COALESCE(NULLIF(fi.item_json ->> '$.summary', ''), fi.item_json ->> '$.content',
                    fi.item_json ->> '$.contentLead'), 1, ${OPENING_CHARS}) AS opening,
    ${withWords ? `CASE WHEN ${hasWholeItem('fi')} THEN fi.item_json ->> '$.content' END` : 'NULL'} AS body, fi.item_json ->> '$.words' AS words,
    ${labelSql('read', 'fi.guid')} AS read, ${labelSql('hidden', 'fi.guid')} AS hidden,
    NULL AS labels, NULL AS author_did, NULL AS site_uri, NULL AS path, NULL AS base_url`;

/** The first blocks of a Leaflet post, which may have no other text of its own. */
const leafletOpening = [0, 1, 2]
  .map((i) => `COALESCE(d.record_json ->> '$.content.pages[0].blocks[${i}].block.plaintext', '')`)
  .join(` || ' ' || `);

const documentColumns = (withWords: boolean) => `s.key AS site, d.record_uri AS id, d.rowid AS n,
    d.published_at, d.indexed_at AS first_seen_at,
    d.canonical_url AS url, d.record_json ->> '$.title' AS title,
    NULL AS author, d.record_json ->> '$.coverImage.ref."$link"' AS image,
    substr(COALESCE(NULLIF(d.record_json ->> '$.description', ''),
                    NULLIF(d.record_json ->> '$.textContent', ''),
                    ${leafletOpening}), 1, ${OPENING_CHARS}) AS opening,
    ${withWords ? `CASE WHEN length(d.record_json) <= ${MAX_COUNTED_RECORD} THEN d.record_json END` : 'NULL'} AS body,
    NULL AS words,
    ${labelSql('read', 'd.record_uri')} AS read, ${labelSql('hidden', 'd.record_uri')} AS hidden,
    d.record_json -> '$.labels' AS labels, d.author_did, d.site_uri,
    d.record_json ->> '$.path' AS path,
    (SELECT p.base_url FROM publications_cache_v2 p WHERE p.publication_uri = d.site_uri) AS base_url`;

const inScope = (d: string) => `${d}.author_did = s.value ->> '$.author'
    AND (s.value ->> '$.source' = '' OR ${d}.site_uri = s.value ->> '$.source')`;

/** Sites as a query has them, each found again by its place in `all`. */
const listed = (all: Followed[], sites: Followed[]) =>
  JSON.stringify(
    Object.fromEntries(
      sites.map((site) => [all.indexOf(site), { source: site.source, author: site.author }])
    )
  );

/**
 * Each site's newest posts, newest first, after its first `skip`. A post with no date, or
 * one still to come, counts as from when it was first seen (`dated`); there's no index on
 * that, so the latest of them come along with the first of the rest.
 */
async function newestPosts(
  env: Env,
  did: string,
  sites: Followed[],
  limit: number,
  { withWords, skip = 0 }: { withWords: boolean; skip?: number }
): Promise<Map<Followed, PostRow[]>> {
  const now = Date.now();
  const size = withWords ? SITES_PER_QUERY_WITH_WORDS : SITES_PER_QUERY;
  const statements: D1PreparedStatement[] = [];
  for (const kind of ['feed', 'document'] as const) {
    const [table, n, p, scope, columns] =
      kind === 'feed'
        ? ['feed_items', 'seq', 'fi', `o.feed_url = s.value ->> '$.source'`, feedColumns(withWords)]
        : ['documents_v2', 'rowid', 'd', inScope('o'), documentColumns(withWords)];
    const newest = (when: string, page: string) =>
      `SELECT * FROM (SELECT o.${n} FROM ${table} o WHERE ${scope} AND o.published_at ${when}
                       ORDER BY o.published_at DESC, o.${n} DESC LIMIT ${page})`;
    const sql = `SELECT ${columns} FROM json_each(?2) s CROSS JOIN ${table} ${p}
       WHERE ${p}.${n} IN (${newest('<= ?5', '?3 OFFSET ?4')}
             UNION ALL ${newest('> ?5', '(CASE ?4 WHEN 0 THEN ?3 ELSE 0 END)')}
             UNION ALL ${newest('IS NULL', '(CASE ?4 WHEN 0 THEN ?3 ELSE 0 END)')})
       ORDER BY s.key, ${p}.published_at DESC, ${p}.${n} DESC`;
    const ofKind = sites.filter((site) => site.kind === kind);
    for (let i = 0; i < ofKind.length; i += size) {
      statements.push(
        env.DB.prepare(sql).bind(did, listed(sites, ofKind.slice(i, i + size)), limit, skip, now)
      );
    }
  }
  const pages = await Promise.all(statements.map((statement) => statement.all<PostRow>()));
  const found = new Map<Followed, PostRow[]>(sites.map((site) => [site, []]));
  for (const row of pages.flatMap((page) => page.results)) {
    found.get(sites[row.site])!.push(dated(row, now));
  }
  for (const rows of found.values()) rows.sort((a, b) => b.published_at! - a.published_at!);
  return found;
}

function dated(row: PostRow, now: number): PostRow {
  if (row.published_at !== null && row.published_at <= now) return row;
  return { ...row, published_at: Math.min(row.first_seen_at, now), wasDated: false };
}

/** Every site, with its latest posts. */
export async function latestBySite(
  env: Env,
  did: string
): Promise<(Site & { posts: SitePost[] })[]> {
  const [sites, { contentLabels }] = await Promise.all([
    followedSites(env, did),
    getUserSettings(env, did),
  ]);
  const byLength = sites.filter((site) => site.rules.some((rule) => 'under' in rule));
  const byTitle = sites.filter((site) => site.rules.length > 0 && !byLength.includes(site));
  const plain = sites.filter((site) => site.rules.length === 0);
  const sent = (site: Followed) => (site.rules.length ? LATEST_WITH_HIDDEN : LATEST);
  const [first, titled, counted] = await Promise.all([
    newestPosts(env, did, plain, LATEST, { withWords: false }),
    newestPosts(env, did, byTitle, LATEST_WITH_HIDDEN, { withWords: false }),
    newestPosts(env, did, byLength, LATEST_WITH_HIDDEN, { withWords: true }),
  ]);
  const found = new Map([...first, ...titled, ...counted]);
  for (const [site, rows] of found) found.set(site, rows.slice(0, sent(site)));
  const posts = (site: Followed) => shownPosts(site, found.get(site)!, contentLabels);
  // Some of these were hidden, by hand or for what's in them.
  const short = plain.filter(
    (site) =>
      found.get(site)!.length === LATEST &&
      posts(site).filter((post) => !post.hidden).length < LATEST
  );
  const more = await newestPosts(env, did, short, LATEST_WITH_HIDDEN, { withWords: false });
  for (const [site, rows] of more) found.set(site, rows.slice(0, LATEST_WITH_HIDDEN));
  return sites.map((site) => ({ ...siteView(site), posts: posts(site) }));
}

/** A page of all that one site has posted, newest first. `next` is null at the end. */
export async function sitePosts(
  env: Env,
  did: string,
  site: Followed,
  skip: number
): Promise<{ posts: SitePost[]; next: number | null }> {
  const { contentLabels } = await getUserSettings(env, did);
  const rows = (await newestPosts(env, did, [site], PAGE, { withWords: true, skip })).get(site)!;
  return {
    posts: shownPosts(site, rows, contentLabels),
    next: rows.filter((row) => row.wasDated !== false).length === PAGE ? skip + PAGE : null,
  };
}

/** Where a page of the long list ended. Of posts of one time, a feed's come before documents. */
interface Place {
  at: number;
  kind: 'feed' | 'document';
  n: number;
}

function parsePlace(raw: string): Place | null {
  const m = /^(\d{1,15})\.([fd])\.(\d{1,15})$/.exec(raw);
  return m && { at: Number(m[1]), kind: m[2] === 'f' ? 'feed' : 'document', n: Number(m[3]) };
}

/**
 * The one long list: the last month's posts of every site that has room on the page, or of
 * those in `folder`, newest first. Null for a cursor that isn't one. A post with no date
 * isn't in it.
 */
export async function latestPosts(
  env: Env,
  did: string,
  { cursor, folder }: { cursor: string | null; folder: string | null }
): Promise<{ posts: (SitePost & { site: string })[]; next: string | null } | null> {
  const now = Date.now();
  const from =
    cursor === null ? { at: now, kind: 'feed' as const, n: Infinity } : parsePlace(cursor);
  if (!from) return null;
  const [all, { contentLabels }] = await Promise.all([
    followedSites(env, did),
    getUserSettings(env, did),
  ]);
  const sites = all.filter((site) => site.room > 0 && (folder === null || site.folder === folder));

  const read = async (kind: Place['kind']): Promise<PostRow[]> => {
    const ofKind = sites.filter((site) => site.kind === kind);
    if (ofKind.length === 0) return [];
    const [table, n] = kind === 'feed' ? ['feed_items', 'seq'] : ['documents_v2', 'rowid'];
    const scope = kind === 'feed' ? `p.feed_url = s.value ->> '$.source'` : inScope('p');
    // Of those at the very time the last page ended, only what comes after it.
    const lastAt = kind === from.kind ? from.n : kind === 'document' ? Infinity : 0;
    const alias = kind === 'feed' ? 'fi' : 'd';
    const columns = kind === 'feed' ? feedColumns(true) : documentColumns(true);
    const { results } = await env.DB.prepare(
      `SELECT ${columns}
         FROM (SELECT MIN(s.key) AS key, p.${n} AS n
                 FROM json_each(?2) s CROSS JOIN ${table} p
                WHERE ${scope} AND p.published_at <= ?3 AND p.published_at > ?4
                  AND (p.published_at < ?3 OR p.${n} < ?5)
                -- Once, though a writer and one of their publications are both followed.
                GROUP BY p.${n}
                ORDER BY p.published_at DESC, p.${n} DESC LIMIT ?6) s
         JOIN ${table} ${alias} ON ${alias}.${n} = s.n
        ORDER BY ${alias}.published_at DESC, ${alias}.${n} DESC`
    )
      .bind(
        did,
        listed(sites, ofKind),
        from.at,
        now - RIVER_MS,
        Number.isFinite(lastAt) ? lastAt : Number.MAX_SAFE_INTEGER,
        PAGE + 1
      )
      .all<PostRow>();
    return results;
  };
  const [feeds, documents] = await Promise.all([read('feed'), read('document')]);
  // Sorting keeps the order of those that are equal, so feeds stay first.
  const rows = [...feeds, ...documents].sort((a, b) => b.published_at! - a.published_at!);
  const page = rows.slice(0, PAGE);
  const last = page.at(-1);
  return {
    posts: page.flatMap((row) => {
      const site = sites[row.site];
      return shownPosts(site, [row], contentLabels).map((post) => ({ ...post, site: site.rkey }));
    }),
    next:
      last && rows.length > PAGE
        ? `${last.published_at}.${sites[last.site].kind === 'feed' ? 'f' : 'd'}.${last.n}`
        : null,
  };
}

function shownPosts(
  site: Followed,
  rows: PostRow[],
  preferences: ContentLabelPreferences
): SitePost[] {
  return rows.flatMap((row) => {
    const label = contentLabel(row.labels, preferences);
    if (label.hide) return [];
    const isFeed = site.kind === 'feed';
    // A feed's summaries are HTML, a document's plain text.
    const line = (value: unknown) =>
      publicExcerpt(isFeed ? asText(value) : escapeHtml(asText(value)));
    // Cut short, it may end with half a tag.
    const start = asText(row.opening);
    const excerpt = line(
      isFeed && start.length >= OPENING_CHARS ? start.replace(/<[^<>]*$/, '') : start
    );
    return {
      id: row.id,
      url: isFeed ? asText(row.url) || null : documentUrl(row),
      title:
        publicExcerpt(escapeHtml(isFeed ? titleText(asText(row.title)) : asText(row.title))) ||
        excerpt.slice(0, 100) ||
        'Untitled',
      author: asText(row.author) || null,
      excerpt,
      image: isFeed ? webUrl(asText(row.image)) : coverUrl(row),
      publishedAt: row.published_at!,
      words: row.words ?? wordsIn(site, row.body),
      read: row.read === 1,
      hidden: row.hidden === 1,
      warning: label.warning,
    };
  });
}

/** A feed's title, with nothing but formatting taken for markup: it may be about `<div>`. */
const titleText = (title: string) =>
  decodeEntities(title.replace(/<\/?(?:a|b|code|em|i|span|strong|sub|sup)(?:\s[^<>]*)?>/gi, ''));

/** Feeds and records are anyone's: a title may be a number. */
export function asText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function webUrl(url: string): string | null {
  return /^https?:\/\//i.test(url) ? url : null;
}

function coverUrl(row: PostRow): string | null {
  const image = asText(row.image);
  return row.author_did && /^[a-z0-9]+$/i.test(image)
    ? documentBlobUrl(row.author_did, image)
    : null;
}

/** As the web app builds it (recordToDocument). */
function documentUrl(row: PostRow): string | null {
  const base = looseSiteMeta(row.site_uri ?? '')?.baseUrl ?? row.base_url;
  return webUrl(base ? buildCanonicalUrl(base, asText(row.path)) : asText(row.url));
}

function wordsIn(site: Followed, body: unknown): number | null {
  if (typeof body !== 'string' || !body) return null;
  if (site.kind === 'feed') return countWords(body);
  const text = recordText(body, '');
  return text?.whole ? countWords(text.html) : null;
}

/** A record's text, or null when it makes no sense. */
function recordText(raw: string, author: string): { html: string; whole: boolean } | null {
  try {
    const record = JSON.parse(raw) as DocumentRecord;
    return { html: documentHtml(record, author), whole: hasWholeText(record) };
  } catch {
    return null;
  }
}

/** Not only its description or a beginning, or a body kept elsewhere or that we can't draw. */
function hasWholeText(record: DocumentRecord): boolean {
  const content = record.content as
    { truncated?: boolean; pages?: { blocks?: { block?: { $type?: string } }[] }[] } | undefined;
  return (
    !needsBlobInflation(record) &&
    !content?.truncated &&
    !content?.pages?.[0]?.blocks?.some(
      (b) => b?.block?.$type === 'pub.leaflet.blocks.membersOnlyDelimiter'
    ) &&
    documentHtml({ ...record, description: undefined }, '') !== ''
  );
}

/** What to warn of, by label. The web app has the same, in utils/contentLabels.ts. */
const WARNINGS: Record<string, { setting: string; name: string }> = {
  'ai-generated': { setting: 'ai-generated', name: 'Made with AI' },
  porn: { setting: 'porn', name: 'Adult content' },
  sexual: { setting: 'sexual', name: 'Sexually suggestive' },
  nudity: { setting: 'nudity', name: 'Nudity' },
  'graphic-media': { setting: 'graphic-media', name: 'Graphic media' },
  gore: { setting: 'graphic-media', name: 'Graphic media' },
};

function contentLabel(
  raw: string | null,
  preferences: ContentLabelPreferences
): { hide: boolean; warning: string | null } {
  let warning: string | null = null;
  for (const label of (raw && readSelfLabels(JSON.parse(raw))) || []) {
    if (!Object.hasOwn(WARNINGS, label)) continue;
    const { setting, name } = WARNINGS[label];
    const choice = preferences[setting] ?? (setting === 'ai-generated' ? 'show' : 'warn');
    if (choice === 'hide') return { hide: true, warning: null };
    if (choice === 'warn') warning ??= name;
  }
  return { hide: false, warning };
}

/** A document's text, or null when it isn't one of this site's. */
export async function documentText(
  env: Env,
  site: Followed,
  uri: string
): Promise<{ html: string; whole: boolean } | null> {
  const row = await env.DB.prepare(
    `SELECT record_json FROM documents_v2
      WHERE record_uri = ?1 AND author_did = ?2 AND (?3 = '' OR site_uri = ?3)`
  )
    .bind(uri, site.author, site.source)
    .first<{ record_json: string }>();
  return row && (recordText(row.record_json, site.author!) ?? { html: '', whole: false });
}
