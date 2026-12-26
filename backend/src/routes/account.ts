import type { Env, Session } from '../types';
import { beginAccountDeletion } from '../services/account-deletion';
import { getSession } from '../services/oauth';
import { endSubscriptions } from '../services/polar';
import { reportError } from '../observability/sentry';
import { log, serializeError } from '../utils/logger';
import { revokeSessionTokens, signedOutHeaders } from './auth';

/**
 * POST /api/account/delete { confirm: 'DELETE' } → { success: true }
 *
 * Deletes the reader's Skyreader account. A paid plan ends first, and if it can't be
 * ended nothing is deleted (502 `billing_failed`): nobody should be charged for an account
 * they no longer have. Then they're signed out everywhere, and a queued job deletes the
 * rest (services/account-deletion.ts). Their Atmosphere account is left alone.
 */
export async function handleDeleteAccount(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }
  const body = (await request.json().catch(() => null)) as { confirm?: unknown } | null;
  if (body?.confirm !== 'DELETE') {
    return Response.json({ error: 'Confirmation required' }, { status: 400 });
  }
  const { did } = session;

  if (env.POLAR_ACCESS_TOKEN) {
    try {
      const ended = await endSubscriptions(env, did);
      if (ended > 0) log.info('account_deletion_subscriptions_ended', { ended });
    } catch (error) {
      log.error('account_deletion_billing_failed', serializeError(error));
      reportError(error, { tags: { route: 'account/delete' } });
      // Someone Polar has never sold anything to has nothing to end.
      const user = await env.DB.prepare('SELECT polar_customer_id FROM users WHERE did = ?')
        .bind(did)
        .first<{ polar_customer_id: string | null }>();
      if (user?.polar_customer_id) {
        return Response.json({ error: 'billing_failed' }, { status: 502 });
      }
    }
  }

  // Read before they're deleted, so their tokens can be revoked after.
  const rows = await env.DB.prepare('SELECT session_id FROM sessions WHERE did = ?')
    .bind(did)
    .all<{ session_id: string }>();
  const sessions = await Promise.all(rows.results.map((row) => getSession(env, row.session_id)));

  await beginAccountDeletion(env, did);
  log.info('account_deletion_requested');

  ctx.waitUntil(
    Promise.all(sessions.map((s) => (s ? revokeSessionTokens(request, env, s) : undefined)))
  );
  return new Response(JSON.stringify({ success: true }), {
    headers: signedOutHeaders(request, env),
  });
}
