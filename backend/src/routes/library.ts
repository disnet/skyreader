import type { Env, Session } from '../types';
import { extractMissingBackedContent, pollBackedMembership } from '../services/backing/sync';
import { applyLibraryActions, MAX_ACTIONS } from '../services/library-actions';
import { libraryPage } from '../services/library-sync';
import { getUserSettings } from './settings';

// GET /api/library/sync?cursor= — the reader's library for an app that keeps a copy:
// all of it without a cursor, then what changed (services/library-sync.ts). Article
// text comes from POST /api/saved/bodies, for saves whose `updatedAt` is new.
export async function handleLibrarySync(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  const cursor = new URL(request.url).searchParams.get('cursor');
  try {
    const { backing } = await getUserSettings(env, session.did);
    const page = await libraryPage(env, session.did, backing, cursor);
    // Backed by a Semble or Margin collection: see what changed there, for next time.
    if (backing.provider !== 'skyreader' && !page.more) {
      ctx.waitUntil(
        pollBackedMembership(env, session.did, backing)
          .then(() => extractMissingBackedContent(env, session.did))
          .catch((error) => console.error('Backed poll after a library sync failed:', error))
      );
    }
    // A highlight's context is cut to a length, which can halve an emoji, and a phone's
    // JSON parser turns down the whole page over that.
    const json = JSON.stringify(page, (_, value) =>
      typeof value === 'string' ? value.toWellFormed() : value
    );
    return new Response(json, { headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('Failed to sync the library:', error);
    return Response.json({ error: 'Failed to sync the library' }, { status: 500 });
  }
}

// POST /api/library/actions {actions, now} — what the reader did in such an app, oldest
// first (services/library-actions.ts). Answers {results}, one for each: done, or refused
// for good. Any other answer means none is settled: send them all again.
export async function handleLibraryActions(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    actions?: unknown;
    now?: unknown;
  } | null;
  const actions = body?.actions;
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > MAX_ACTIONS) {
    return Response.json(
      { error: `actions must be an array of up to ${MAX_ACTIONS}` },
      { status: 400 }
    );
  }
  try {
    const { backing } = await getUserSettings(env, session.did);
    const results = await applyLibraryActions(
      request,
      env,
      session,
      ctx,
      backing,
      actions,
      body?.now
    );
    return Response.json({ results });
  } catch (error) {
    console.error('Failed to apply library actions:', error);
    return Response.json({ error: 'Failed to apply library actions' }, { status: 500 });
  }
}
