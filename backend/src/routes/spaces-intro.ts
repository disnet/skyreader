/**
 * The one-time "private backups" dialog for readers who signed in before
 * sign-in asked for the space permissions.
 *
 * `GET /api/spaces/intro` says which of the three private spaces (saves, feed
 * list, highlights) this session may not use yet, and whether the reader has
 * already answered the dialog (on any device), and whether Atmospheric sync is
 * on (then the feed list stays public and isn't one of the moves). `POST`
 * records the answer.
 *
 * `POST /api/spaces/start` is what the dialog calls once the reader is back from
 * allowing it: it starts every move this session may make now, rather than
 * leaving each to its own trigger (the next save, the next feed-list load, the
 * next highlight). Each start is the one that move already has, so calling it
 * twice, or after one of those triggers, starts nothing new.
 */

import type { Env, Session } from '../types';
import { grantsScopes } from '../services/scope-check';
import { getUserSettings } from './settings';
import { getSessionIdFromRequest } from '../services/oauth';
import {
  HIGHLIGHTS_SPACE_SCOPE,
  SAVED_SPACE_SCOPE,
  SUBSCRIPTIONS_SPACE_SCOPE,
} from '../config/scopes';
import { startSpacesBackfill } from '../services/spaces/backfill';
import { resetSpaceSyncClock, subscriptionTarget } from '../services/spaces/subscription-store';
import { maybeSyncSubscriptionsSpace } from '../services/spaces/subscription-space-sync';
import {
  highlightsSyncStatus,
  requestHighlightsSync,
  sessionMayUseHighlightsSpace,
} from '../services/spaces/highlights-sync';

export type SpaceKind = 'saves' | 'subscriptions' | 'highlights';

const SCOPE_BY_KIND: Record<SpaceKind, string> = {
  saves: SAVED_SPACE_SCOPE,
  subscriptions: SUBSCRIPTIONS_SPACE_SCOPE,
  highlights: HIGHLIGHTS_SPACE_SCOPE,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The spaces this session hasn't been granted. */
export function missingSpaces(session: Pick<Session, 'did' | 'grantedScopes'>): SpaceKind[] {
  return (Object.keys(SCOPE_BY_KIND) as SpaceKind[]).filter(
    (kind) => !grantsScopes(session.grantedScopes, [SCOPE_BY_KIND[kind]], session.did)
  );
}

async function readDismissed(env: Env, did: string): Promise<boolean> {
  const row = await env.DB.prepare('SELECT spaces_intro_dismissed FROM users WHERE did = ?')
    .bind(did)
    .first<{ spaces_intro_dismissed: number | null }>();
  return row?.spaces_intro_dismissed === 1;
}

export async function handleSpacesIntro(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  if (request.method === 'POST') {
    let body: { dismissed?: unknown };
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }
    if (typeof body.dismissed !== 'boolean') {
      return json({ error: 'dismissed must be a boolean' }, 400);
    }
    await env.DB.prepare('UPDATE users SET spaces_intro_dismissed = ? WHERE did = ?')
      .bind(body.dismissed ? 1 : 0, session.did)
      .run();
  }
  const [dismissed, settings] = await Promise.all([
    readDismissed(env, session.did),
    getUserSettings(env, session.did),
  ]);
  return json({
    missing: missingSpaces(session),
    dismissed,
    // With Atmospheric sync on, the feed list is already in the public repo and
    // doesn't move to the space, so the dialog leaves it out.
    atmosphericSync: settings.pdsSyncEnabled,
  });
}

export interface SpacesStarted {
  /** The Saved list's pass: started, or already had one. False when it can't move. */
  saves: boolean;
  /** The feed list's sync into its space (only while Atmospheric sync is off). */
  subscriptions: boolean;
  /** The highlights' pass. */
  highlights: boolean;
}

export async function handleSpacesStart(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  const settings = await getUserSettings(env, session.did);
  const started: SpacesStarted = { saves: false, subscriptions: false, highlights: false };

  // Saves: the whole Saved list, by the paced pass Settings starts. Saves kept
  // in Semble or Margin aren't mirrored, so nothing moves for those readers.
  if (
    settings.backing.provider === 'skyreader' &&
    grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did)
  ) {
    await startSpacesBackfill(env, session.did, Date.now(), { firstOnly: true });
    started.saves = true;
  }

  // The feed list: only while Atmospheric sync is off (on, it goes to the public
  // repo as before). Due now rather than at the next five-minute turn.
  if (subscriptionTarget(settings, session) === 'space') {
    await resetSpaceSyncClock(env, session.did);
    ctx.waitUntil(
      maybeSyncSubscriptionsSpace(env, session, getSessionIdFromRequest(request) ?? undefined)
    );
    started.subscriptions = true;
  }

  // Highlights: the first pass, unless one has already run.
  if (sessionMayUseHighlightsSpace(session)) {
    if (!(await highlightsSyncStatus(env, session.did))) {
      await requestHighlightsSync(env, session.did);
    }
    started.highlights = true;
  }

  return json({ started, missing: missingSpaces(session) });
}
