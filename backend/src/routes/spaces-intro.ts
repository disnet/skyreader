/**
 * The private backups' permission ribbon, for readers who signed in before
 * sign-in asked for the space permissions (an earlier build asked in a dialog).
 *
 * `GET /api/spaces/intro` says which of the three private spaces (saves, feed
 * list, highlights) this session may not use yet, whether the reader has
 * already dismissed the ask (on any device), and the two choices that keep
 * things public today (Atmospheric sync, a Semble/Margin-backed Saved list),
 * which the earlier dialog offered to switch. `POST` records the answer. The sign-in callback answers it for a new account and for one whose
 * PDS refused the spaces (`markSpacesIntroAnswered`), so neither is asked.
 *
 * `POST /api/spaces/start` is what the app calls once the reader is back from
 * allowing it: it starts every move this session may make now, rather than
 * leaving each to its own trigger (the next save, the next feed-list load, the
 * next highlight). Each start is the one that move already has, so calling it
 * twice, or after one of those triggers, starts nothing new; `started` says
 * which moves are actually under way.
 */

import type { Env, Session } from '../types';
import { markSpacesIntroAnswered } from '../services/spaces/intro-state';

export { markSpacesIntroAnswered };
import { grantsScopes } from '../services/scope-check';
import { getUserSettings } from './settings';
import { getSessionIdFromRequest } from '../services/oauth';
import {
  HIGHLIGHTS_SPACE_SCOPE,
  SAVED_SPACE_SCOPE,
  SUBSCRIPTIONS_SPACE_SCOPE,
} from '../config/scopes';
import {
  spacesBackfillStatus,
  spacesBackupCounts,
  startSpacesBackfill,
} from '../services/spaces/backfill';
import {
  readSpaceSyncStatus,
  resetSpaceSyncClock,
  subscriptionTarget,
} from '../services/spaces/subscription-store';
import { maybeSyncSubscriptionsSpace } from '../services/spaces/subscription-space-sync';
import {
  highlightsSyncStatus,
  requestHighlightsSync,
  SIGNED_OUT_ERROR,
  sessionMayUseHighlightsSpace,
} from '../services/spaces/highlights-sync';
import { requestSnapshotSync, sessionMayKeepSnapshots } from '../services/spaces/snapshots-sync';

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

/**
 * The missing spaces a grant would actually move something into: saves only
 * while they're Skyreader's own (Semble/Margin-backed saves are a public
 * collection and aren't mirrored), the feed list only while Atmospheric sync is
 * off (on, it's in the public repo already).
 */
export function offerableSpaces(
  session: Pick<Session, 'did' | 'grantedScopes'>,
  settings: { pdsSyncEnabled: boolean; backing: { provider: string } }
): SpaceKind[] {
  return missingSpaces(session).filter(
    (kind) =>
      (kind !== 'saves' || settings.backing.provider === 'skyreader') &&
      (kind !== 'subscriptions' || !settings.pdsSyncEnabled)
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
    // The spaces a grant would fill as things stand (what a client from before
    // the choices below reads), and every space the session lacks (what the
    // ribbon asks for).
    missing: offerableSpaces(session, settings),
    lacking: missingSpaces(session),
    dismissed,
    // The two public choices, which the earlier dialog offered to switch.
    atmosphericSync: settings.pdsSyncEnabled,
    backingProvider: settings.backing.provider,
  });
}

export interface SpacesStarted {
  /** The Saved list's pass is under way (just started, or already running). */
  saves: boolean;
  /** The feed list's sync into its space was started (only while Atmospheric sync is off). */
  subscriptions: boolean;
  /** The highlights' pass is under way. */
  highlights: boolean;
}

function underWay(run: { finishedAt: number | null; stalled: boolean } | null): boolean {
  return !!run && run.finishedAt === null && !run.stalled;
}

export async function handleSpacesStart(
  request: Request,
  env: Env,
  session: Session,
  ctx: ExecutionContext
): Promise<Response> {
  const settings = await getUserSettings(env, session.did);
  const started: SpacesStarted = { saves: false, subscriptions: false, highlights: false };
  const now = Date.now();

  // Saves: the whole Saved list, by the paced pass Settings starts. Saves kept
  // in Semble or Margin aren't mirrored, so nothing moves for those readers. A
  // pass that stalled (likely for want of this very grant) starts over; one
  // that finished is left to the live mirror unless it left saves out.
  if (
    settings.backing.provider === 'skyreader' &&
    grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did)
  ) {
    const current = await spacesBackfillStatus(env, session.did);
    // A pass that finished short (saves it never saw, like ones that were in a
    // Semble/Margin collection then) is run again too.
    let short = false;
    if (current && current.finishedAt !== null && !current.stalled) {
      const counts = await spacesBackupCounts(env, session.did);
      short = counts.backedUp < counts.total;
    }
    if (!current || current.stalled || short) {
      await startSpacesBackfill(env, session.did, now, {
        firstOnly: !current,
        restart: !!current,
      });
    }
    started.saves = underWay(await spacesBackfillStatus(env, session.did));
  }

  // The feed list: only while Atmospheric sync is off (on, it goes to the public
  // repo as before). Made due now only when it has never gone through, so a
  // repeated call can't skip the five-minute pacing.
  if (subscriptionTarget(settings, session) === 'space') {
    const run = await readSpaceSyncStatus(env, session.did);
    if (run.lastSuccessAt === null) await resetSpaceSyncClock(env, session.did);
    ctx.waitUntil(
      maybeSyncSubscriptionsSpace(env, session, getSessionIdFromRequest(request) ?? undefined)
    );
    started.subscriptions = run.lastSuccessAt === null;
  }

  // Article text beside the saves: a pass now, after any under way.
  if (settings.backing.provider === 'skyreader' && sessionMayKeepSnapshots(session)) {
    await requestSnapshotSync(env, session.did, { now, checked: true });
  }

  // Highlights: the first pass, one that stalled, or one parked while signed out.
  if (sessionMayUseHighlightsSpace(session)) {
    const current = await highlightsSyncStatus(env, session.did);
    if (!current || current.stalled || current.lastError === SIGNED_OUT_ERROR) {
      await requestHighlightsSync(env, session.did, { now });
    }
    started.highlights = underWay(await highlightsSyncStatus(env, session.did));
  }

  return json({ started, missing: offerableSpaces(session, settings) });
}
