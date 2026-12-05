// The trash for saves another app took away from the reader's private space
// (services/saved-trash.ts): list it, and put saves back.
//   GET  /api/saved/trash          → { saves: TrashedSave[], total }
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
  // Saves backed by Semble or Margin live in that collection, not here: a row
  // put back would hide behind it. The trash waits until they come back.
  const backed = (await getUserSettings(env, session.did)).backing.provider !== 'skyreader';
  if (path === '/api/saved/trash' && request.method === 'GET') {
    return json(backed ? { saves: [], total: 0 } : await listSavedTrash(env, session.did));
  }
  if (path === '/api/saved/trash/restore' && request.method === 'POST') {
    if (backed) return json({ error: 'saves_backed' }, 409);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    const raw = body && typeof body === 'object' ? (body as { rkeys?: unknown }).rkeys : null;
    const rkeys = Array.isArray(raw) ? raw : null;
    if (
      !rkeys ||
      rkeys.length === 0 ||
      rkeys.length > MAX_RESTORE_PER_REQUEST ||
      !rkeys.every((k): k is string => typeof k === 'string' && isValidRkey(k))
    ) {
      return json({ error: `rkeys must be 1 to ${MAX_RESTORE_PER_REQUEST} record keys` }, 400);
    }
    const result = await restoreSavedTrash(env, session.did, rkeys);
    // Back into the private space too, now rather than at the next pass.
    if (result.restored.length > 0) {
      ctx.waitUntil(
        (async () => {
          for (const rkey of result.restored) await mirrorSaveToSpace(env, session, rkey);
        })()
      );
    }
    return json(result);
  }
  return json({ error: 'Not found' }, 404);
}
