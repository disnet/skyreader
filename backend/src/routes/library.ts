import type { Env, Session } from '../types';
import { extractMissingBackedContent, pollBackedMembership } from '../services/backing/sync';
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
    return Response.json(page);
  } catch (error) {
    console.error('Failed to sync the library:', error);
    return Response.json({ error: 'Failed to sync the library' }, { status: 500 });
  }
}
