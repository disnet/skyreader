import type { Env } from '../types';
import { getSessionFromRequest, getSessionIdFromRequest } from '../services/oauth';
import { maybeSyncSubscriptionsSpace } from '../services/spaces/subscription-space-sync';

const ALLOWED_COLLECTIONS = ['app.skyreader.feed.subscription'];

interface SubscriptionRow {
  record_uri: string;
  feed_url: string;
  title: string | null;
  site_url: string | null;
  created_at: number;
  source_type: string | null;
  subject_did: string | null;
  custom_title: string | null;
  custom_icon_url: string | null;
  category: string | null;
  keep_private: number;
}

export async function handleRecordsList(
  request: Request,
  env: Env,
  ctx?: ExecutionContext
): Promise<Response> {
  const url = new URL(request.url);
  const collection = url.searchParams.get('collection');

  if (!collection || !ALLOWED_COLLECTIONS.includes(collection)) {
    return new Response(JSON.stringify({ error: 'Invalid collection' }), {
      status: 400,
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

  try {
    let records: Array<{
      uri: string;
      cid: string;
      value: Record<string, unknown>;
    }> = [];

    if (collection === 'app.skyreader.feed.subscription') {
      // A reader whose list lives in their private subscriptions space: bring
      // in what other apps changed there, in the background (at most every few
      // minutes), so the next load has it.
      ctx?.waitUntil(
        maybeSyncSubscriptionsSpace(env, session, getSessionIdFromRequest(request) ?? undefined)
      );
      // Active subs only — parked feeds (over the plan's active capacity) are not
      // serviced or shown in the reader. The manage UI lists them separately via
      // /api/subscriptions/parked.
      const result = await env.DB.prepare(
        'SELECT record_uri, feed_url, title, site_url, created_at, source_type, subject_did, custom_title, custom_icon_url, category, keep_private FROM subscriptions_cache WHERE user_did = ? AND active = 1'
      )
        .bind(session.did)
        .all<SubscriptionRow>();

      records = result.results.map((row) => {
        // created_at should be unix seconds, but a previous bug stored milliseconds
        // via Jetstream. Detect and handle both: values > 10_000_000_000 are likely ms.
        const createdAtMs =
          row.created_at > 10_000_000_000 ? row.created_at : row.created_at * 1000;
        return {
          uri: row.record_uri,
          cid: '',
          value: {
            $type: collection,
            feedUrl: row.feed_url,
            title: row.title,
            // Carries the "this publication is a linkblog" tell for a follower on
            // a device that didn't create the subscription (see sourceDisplay).
            siteUrl: row.site_url || undefined,
            createdAt: new Date(createdAtMs).toISOString(),
            sourceType: row.source_type || undefined,
            subjectDid: row.subject_did || undefined,
            customTitle: row.custom_title || undefined,
            customIconUrl: row.custom_icon_url || undefined,
            category: row.category || undefined,
            // Skyreader-only: this feed is kept off the reader's PDS.
            keepPrivate: row.keep_private === 1 || undefined,
          },
        };
      });
    }

    return new Response(JSON.stringify({ records }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Record list error:', error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : 'Failed to list records',
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}
