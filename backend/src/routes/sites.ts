import type { Env, Session } from '../types';
import {
  documentText,
  followedSites,
  hasWholeItem,
  latestBySite,
  latestPosts,
  layOut,
  parseRules,
  sitePosts,
  siteView,
} from '../services/sites';
import { findSites } from '../services/site-finder';
import { invalidRkeyResponse, isValidRkey } from '../utils/validation';
import { FeedProxyError } from '../services/feed-proxy-client';
import { handleItemBody } from './item-bodies';

const refuse = (error: string, status = 400) => Response.json({ error }, { status });

/**
 * What the reader follows, by site, for the phone app's Feeds page (services/sites.ts):
 *
 *   GET   /api/sites                     every site, with its latest posts
 *   GET   /api/sites/posts               one long list of them: ?cursor=, ?folder=
 *   GET   /api/sites/find?q=             sites to follow, by name or address
 *   PATCH /api/sites/:rkey               {room?, rules?}
 *   GET   /api/sites/:rkey/posts         all of one site's: ?after= how many
 *   GET   /api/sites/:rkey/text?id=      one post's text, {html, whole}
 *
 * `whole` is false when there's only a summary: POST /api/extract may have the rest.
 * Following and unfollowing are /api/subscriptions; opening and hiding a post, /api/labels.
 */
export async function handleSites(request: Request, env: Env, session: Session): Promise<Response> {
  const { did } = session;
  const { pathname, searchParams } = new URL(request.url);
  const [rkey, part, ...rest] = pathname.split('/').slice(3);
  if (rest.length > 0) return refuse('Not found', 404);
  const isChange = rkey !== undefined && !['posts', 'find'].includes(rkey) && part === undefined;
  if (request.method !== (isChange ? 'PATCH' : 'GET')) return refuse('Method not allowed', 405);

  if (rkey === undefined) return Response.json({ sites: await latestBySite(env, did) });
  if (rkey === 'posts' && part === undefined) {
    const page = await latestPosts(env, did, {
      cursor: searchParams.get('cursor'),
      folder: searchParams.get('folder'),
    });
    return page ? Response.json(page) : refuse('Invalid cursor');
  }

  if (rkey === 'find' && part === undefined) {
    const query = searchParams.get('q')?.trim() ?? '';
    if (query.length < 2 || query.length > 2000) return refuse('q must be a name or an address');
    try {
      return Response.json({ found: await findSites(env, did, query) });
    } catch (error) {
      if (!(error instanceof FeedProxyError)) throw error;
      return refuse(error.message, 502);
    }
  }

  if (!isValidRkey(rkey)) return invalidRkeyResponse();
  const [site] = await followedSites(env, did, rkey);
  if (!site) return refuse('No such site', 404);

  if (isChange) {
    const body = (await request.json().catch(() => null)) as {
      room?: unknown;
      rules?: unknown;
    } | null;
    if (body?.room === undefined && body?.rules === undefined) {
      return refuse('room or rules is required');
    }
    const room = body.room as number | undefined;
    if (room !== undefined && ![0, 1, 2, 3].includes(room)) return refuse('room must be 0 to 3');
    const rules = body.rules === undefined ? undefined : parseRules(body.rules);
    if (rules === null) return refuse('Invalid rules');
    await layOut(env, did, rkey, { room, rules });
    return Response.json({
      site: siteView({ ...site, room: room ?? site.room, rules: rules ?? site.rules }),
    });
  }
  if (part === 'posts') {
    const after = Number(searchParams.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) return refuse('after must be a count');
    return Response.json(await sitePosts(env, did, site, after));
  }
  if (part === 'text') {
    const id = searchParams.get('id');
    if (!id) return refuse('id is required');
    const text =
      site.kind === 'document'
        ? await documentText(env, site, id)
        : await feedText(request, env, did, site.source, id);
    return text ? Response.json(text) : refuse('No such post', 404);
  }
  return refuse('Not found', 404);
}

async function feedText(request: Request, env: Env, did: string, feedUrl: string, guid: string) {
  const url = new URL('/api/v2/items/body', request.url);
  url.searchParams.set('feed_url', feedUrl);
  url.searchParams.set('guid', guid);
  const [body, row] = await Promise.all([
    handleItemBody(new Request(url), env, did),
    env.DB.prepare(
      `SELECT ${hasWholeItem('fi')} AS whole,
              COALESCE(fi.item_json ->> '$.contentLead', fi.item_json ->> '$.summary', '') AS html
         FROM feed_items fi WHERE fi.feed_url = ? AND fi.guid = ?`
    )
      .bind(feedUrl, guid)
      .first<{ whole: number; html: string }>(),
  ]);
  if (!row) return null;
  if (!body.ok) return { html: row.html, whole: false };
  const { content } = (await body.json()) as { content: string };
  return { html: content, whole: row.whole === 1 };
}
