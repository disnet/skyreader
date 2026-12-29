// The trash (services/saved-trash.ts): list it, put saves back, or delete them
// for good.
//   GET  /api/saved/trash          → { saves: TrashedSave[], total }
//   POST /api/saved/trash/restore  { rkeys } → { restored, alreadySaved, missing }
//   POST /api/saved/trash/delete   { rkeys } → { success }
import type { Env, Session } from '../types';
import {
  deleteFromTrash,
  listSavedTrash,
  MAX_RESTORE_PER_REQUEST,
  restoreSavedTrash,
  TRASH_LIST_LIMIT,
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
  const forGood = path === '/api/saved/trash/delete';
  if ((forGood || path === '/api/saved/trash/restore') && request.method === 'POST') {
    if (backed) return json({ error: 'saves_backed' }, 409);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    const raw = body && typeof body === 'object' ? (body as { rkeys?: unknown }).rkeys : null;
    const rkeys = Array.isArray(raw) ? raw : null;
    const most = forGood ? TRASH_LIST_LIMIT : MAX_RESTORE_PER_REQUEST;
    if (
      !rkeys ||
      rkeys.length === 0 ||
      rkeys.length > most ||
      !rkeys.every((k): k is string => typeof k === 'string' && isValidRkey(k))
    ) {
      return json({ error: `rkeys must be 1 to ${most} record keys` }, 400);
    }
    if (forGood) {
      await deleteFromTrash(env, session.did, rkeys, Date.now() + 1);
      return json({ success: true });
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
