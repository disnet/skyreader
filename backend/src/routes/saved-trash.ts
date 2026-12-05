// The trash for saves another app took away from the reader's private space
// (services/saved-trash.ts): list it, and put saves back.
//   GET  /api/saved/trash          → { saves: TrashedSave[] }
//   POST /api/saved/trash/restore  { rkeys } → { restored, alreadySaved, missing }
import type { Env, Session } from '../types';
import {
  listSavedTrash,
  MAX_RESTORE_PER_REQUEST,
  restoreSavedTrash,
} from '../services/saved-trash';
import { mirrorSaveToSpace } from '../services/spaces/mirror';
import { getUserSettings } from './settings';
import { isValidRkey } from '../utils/validation';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleSavedTrash(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/api/saved/trash' && request.method === 'GET') {
    return json({ saves: await listSavedTrash(env, session.did) });
  }
  if (path === '/api/saved/trash/restore' && request.method === 'POST') {
    let body: { rkeys?: unknown };
    try {
      body = (await request.json()) as { rkeys?: unknown };
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    const rkeys = Array.isArray(body.rkeys) ? body.rkeys : null;
    if (
      !rkeys ||
      rkeys.length === 0 ||
      rkeys.length > MAX_RESTORE_PER_REQUEST ||
      !rkeys.every((k): k is string => typeof k === 'string' && isValidRkey(k))
    ) {
      return json({ error: `rkeys must be 1 to ${MAX_RESTORE_PER_REQUEST} record keys` }, 400);
    }
    const result = await restoreSavedTrash(env, session.did, rkeys);
    // Back into the private space too, now rather than at the next pass. Not for
    // a reader whose saves have since moved to Semble or Margin.
    if (result.restored.length > 0) {
      const settings = await getUserSettings(env, session.did);
      if (settings.backing.provider === 'skyreader') {
        ctx.waitUntil(
          (async () => {
            for (const rkey of result.restored) await mirrorSaveToSpace(env, session, rkey);
          })()
        );
      }
    }
    return json(result);
  }
  return json({ error: 'Not found' }, 404);
}
