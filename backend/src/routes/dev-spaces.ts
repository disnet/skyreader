/**
 * Dev-only read-back for the atproto Spaces saves spike.
 *
 * `GET /api/dev/spaces/saved-diff` lists the caller's `app.skyreader.feed.saved`
 * records out of their personal space and diffs them against D1. It is the
 * spike's truth meter: best-effort mirroring guarantees drift, and this is what
 * makes the drift visible rather than theoretical.
 *
 * `GET /api/dev/spaces/credential-read` is spike 1 of the follow-ups ("a true
 * second client"): it reads the saves back the way another app would have to —
 * a space credential plus record MACs — next to
 * `experiments/spaces-saves/second-client.mjs`, which plays the other app.
 *
 * `GET /api/dev/spaces/backfill` reports how many of the reader's saves are in
 * the space (what Settings shows), whether their session may write to it, and
 * their backfill pass (the paced job that brings their whole Saved list into
 * the space, services/spaces/backfill.ts). It starts the first pass if none has
 * run, and `POST` starts a new one: a scan of the space, then writes of
 * whatever's missing or stale. The first mirrored save also starts one.
 */

import type { Env, Session } from '../types';
import { grantsScopes } from '../services/scope-check';
import { getUserSettings } from './settings';
import { SAVED_SPACE_SCOPE } from '../config/scopes';
import {
  highlightsBackupCounts,
  highlightsSyncStatus,
  requestHighlightsSync,
  resumeHighlightsSync,
  sessionMayUseHighlightsSpace,
} from '../services/spaces/highlights-sync';
import {
  requestSnapshotSync,
  sessionMayKeepFiles,
  sessionMayKeepSnapshots,
  setSpaceFiles,
  snapshotSpaceStatus,
} from '../services/spaces/snapshots-sync';
import { diffSavedRecords } from '../services/spaces/record';
import { SAVED_COLLECTION } from '../services/spaces/refs';
import { SpacesClient } from '../services/spaces/client';
import { mintSpaceCredential } from '../services/spaces/credential';
import { credentialCall } from '../services/spaces/transport';
import { createClientAttestation } from '../services/client-auth';
import { resolveClientIdentity, type ClientIdentity } from '../services/oauth';
import { resolveAtprotoKemKey } from '../utils/did-resolver';
import {
  readSavedRowsForSpace,
  resolveSavedSpace,
  spacesClientForSession,
} from '../services/spaces/mirror';

import {
  spacesBackfillStatus,
  spacesBackupCounts,
  startSpacesBackfill,
} from '../services/spaces/backfill';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function handleSpacesSavedDiff(env: Env, session: Session): Promise<Response> {
  // A GET only reads: probe for the space, never create it.
  const client = spacesClientForSession(session);
  const { space, status } = await resolveSavedSpace(session, client, { create: false });
  if (!space) {
    // The answer a PDS without Spaces gets, rather than an empty diff that looks fine.
    // A failed probe says nothing about the space, so it isn't reported as absent.
    const message: Record<Exclude<typeof status, 'available'>, string> = {
      missing: 'No Skyreader saved-space exists yet — save an article first.',
      unsupported: "This session's PDS does not support atproto Spaces.",
      denied: "This session isn't authorized for the saved-space (missing space scope?).",
      rejected: 'The PDS rejected the space probe (a Spaces alpha wire-format change?).',
      failed: 'The space probe failed (network or PDS error); try again.',
    };
    return json(
      {
        error: status === 'failed' ? 'space_probe_failed' : 'spaces_unavailable',
        status,
        message: message[status as Exclude<typeof status, 'available'>],
      },
      status === 'failed' ? 502 : 503
    );
  }

  const rows = await readSavedRowsForSpace(env, session.did);

  let listing;
  try {
    listing = await client.listAllRecords({
      space,
      repo: session.did,
      collection: SAVED_COLLECTION,
    });
  } catch (error) {
    return json(
      {
        error: 'space_read_failed',
        message: error instanceof Error ? error.message : String(error),
        space,
      },
      502
    );
  }

  const diff = diffSavedRecords(
    rows,
    listing.records.map((r) => ({ rkey: r.rkey, value: r.value ?? {} }))
  );

  return json({
    space,
    collection: SAVED_COLLECTION,
    counts: { d1: rows.length, space: listing.records.length },
    truncated: listing.truncated,
    ...diff,
    inSync:
      !listing.truncated &&
      diff.onlyInD1.length === 0 &&
      diff.onlyInSpace.length === 0 &&
      diff.mismatched.length === 0,
  });
}

/**
 * Whether the alpha could verify an attestation from this deployment: it needs a
 * confidential client (a signing key whose JWKS the client metadata publishes)
 * at a client_id the authority can fetch, which rules out loopback hosts.
 */
function canAttest(env: Env, identity: ClientIdentity): boolean {
  if (identity.isPublicClient || !(env as { CLIENT_SIGNING_KEY?: string }).CLIENT_SIGNING_KEY) {
    return false;
  }
  const host = new URL(identity.clientId).hostname;
  return host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]';
}

/** The response for a space that isn't there, keeping a failed probe distinct. */
function unavailable(status: string): Response {
  return status === 'failed'
    ? json({ error: 'space_probe_failed', status }, 502)
    : json({ error: 'spaces_unavailable', status }, 503);
}

function errorReport(step: string, error: unknown): Record<string, unknown> {
  const e = error as { code?: unknown; status?: unknown; message?: unknown };
  return {
    ok: false,
    step,
    code: typeof e?.code === 'string' ? e.code : undefined,
    status: typeof e?.status === 'number' ? e.status : undefined,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * `GET /api/dev/spaces/credential-read`: Skyreader reading its own saves back
 * the way any other app has to — delegation token, a credential (attested as
 * Skyreader when this is a confidential client), the reader's `#atproto_kem` key
 * out of their DID doc, then listRecords and a MAC-verified getRecord.
 */
export async function handleSpacesCredentialRead(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  const client = spacesClientForSession(session);
  const { space, status } = await resolveSavedSpace(session, client, { create: false });
  if (!space) return unavailable(status);

  const identity = resolveClientIdentity(env, new URL(request.url));
  const attested = canAttest(env, identity);
  const report: Record<string, unknown> = { space, clientId: identity.clientId, attested };

  // Before minting: a doc with no KEM key can't be read, so don't spend a
  // delegation token finding that out.
  const kemKey = await resolveAtprotoKemKey(session.did);
  report.kemKey = kemKey;
  if (!kemKey) {
    return json({ ...report, ok: false, step: 'kemKey', message: 'DID doc has no #atproto_kem' });
  }

  let credential;
  try {
    credential = await mintSpaceCredential({
      space,
      authorityPdsUrl: session.pdsUrl,
      getDelegationToken: async (target) => (await client.getDelegationToken(target)).token,
      getClientAttestation: attested
        ? () => createClientAttestation(env, session.did, identity.clientId)
        : undefined,
    });
  } catch (error) {
    return json({ ...report, ...errorReport('credential', error) });
  }

  const reader = new SpacesClient(
    credentialCall(session.pdsUrl, credential, session.did, { authorKemKey: kemKey })
  );
  try {
    const listing = await reader.listAllRecords({
      space,
      repo: session.did,
      collection: SAVED_COLLECTION,
    });
    report.listed = listing.records.length;
    report.truncated = listing.truncated;
    const first = listing.records[0];
    if (first) {
      const record = await reader.getRecord({
        space,
        repo: session.did,
        collection: SAVED_COLLECTION,
        rkey: first.rkey,
      });
      report.verifiedRecord = { rkey: first.rkey, url: record.value?.url };
    }
  } catch (error) {
    return json({ ...report, ...errorReport('read', error) });
  }
  return json({ ...report, ok: true });
}

/** How long a running pass is left alone before a POST may start it over. */
const RESTART_COOLDOWN_MS = 10 * 60_000;

export async function handleSpacesBackfill(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  // A pass writes with this scope; a reader who signed in before sign-in asked
  // for it hasn't granted it, and a pass started for them could only fail.
  const scopeGranted = grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did);
  if (scopeGranted) {
    // A GET starts the reader's first pass if none has ever run (a reader who
    // just allowed the scope from Settings has saves the live mirror never saw),
    // and is a no-op after that; a POST starts a new pass over whatever ran.
    // Saves backed by Semble or Margin aren't mirrored, and the row is hidden
    // for those readers, so neither starts (or creates) a space for them.
    const native = (await getUserSettings(env, session.did)).backing.provider === 'skyreader';
    let restart = request.method === 'POST';
    if (native && restart) {
      // A restart throws away the running pass's progress, so one started in
      // the last few minutes is left to run rather than started over.
      const current = await spacesBackfillStatus(env, session.did);
      if (current && current.finishedAt === null && !current.stalled) {
        restart = Date.now() - current.startedAt >= RESTART_COOLDOWN_MS;
      }
    }
    if (native) {
      await startSpacesBackfill(env, session.did, Date.now(), { restart, firstOnly: !restart });
    }
  }
  // Article text kept beside the saves: the same GET starts its first pass (a
  // reader who just allowed it has captures nothing has sent yet). Its own
  // POST is /api/spaces/snapshots.
  if (request.method === 'GET' && sessionMayKeepSnapshots(session)) {
    const current = await env.DB.prepare('SELECT 1 FROM spaces_snapshot_runs WHERE user_did = ?')
      .bind(session.did)
      .first();
    if (!current) await requestSnapshotSync(env, session.did, { checked: true });
  }
  const [backfill, counts, firstSnapshots] = await Promise.all([
    spacesBackfillStatus(env, session.did),
    spacesBackupCounts(env, session.did),
    snapshotSpaceStatus(env, session),
  ]);
  let snapshots = firstSnapshots;
  // Back from allowing files after turning them on: the pass that turn started
  // ended without them, so start one that sends them.
  const files = snapshots.files;
  if (
    request.method === 'GET' &&
    files.enabled &&
    sessionMayKeepFiles(session) &&
    files.total > 0 &&
    files.stored + files.refused === 0 &&
    snapshots.run?.finishedAt != null
  ) {
    await requestSnapshotSync(env, session.did, { checked: true });
    snapshots = await snapshotSpaceStatus(env, session);
  }
  return json({ backfill, ...counts, scopeGranted, snapshots });
}

/**
 * GET/POST /api/spaces/highlights: the private highlights space, for Settings.
 * GET reports it, and starts the reader's first pass if none has run (a reader
 * who just allowed the scope has highlights nothing has sent yet); POST asks
 * for a pass now (or, while one runs, for another after it).
 */
export async function handleHighlightsSpace(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  const scopeGranted = sessionMayUseHighlightsSpace(session);
  if (scopeGranted) {
    const current = await highlightsSyncStatus(env, session.did);
    if (request.method === 'POST' || !current) {
      await requestHighlightsSync(env, session.did);
    } else {
      // A pass parked while the reader was signed out carries on.
      await resumeHighlightsSync(env, session.did);
    }
  }
  const [sync, counts] = await Promise.all([
    highlightsSyncStatus(env, session.did),
    highlightsBackupCounts(env, session.did),
  ]);
  return json({ sync, ...counts, scopeGranted });
}

/**
 * POST /api/spaces/snapshots: Settings' "Copy the rest" / "Try again" for the
 * article text. A pass now (or after the one under way), sending again what the
 * reader's PDS turned down before. Answers the text's status, as the saves' GET
 * reports it under `snapshots`.
 */
export async function handleSnapshotsSpace(env: Env, session: Session): Promise<Response> {
  if (sessionMayKeepSnapshots(session)) {
    await requestSnapshotSync(env, session.did, { checked: true, retryRefused: true });
  }
  return json(await snapshotSpaceStatus(env, session));
}

/**
 * POST /api/spaces/files `{ enabled }`: Settings' switch for keeping the
 * reader's PDFs and EPUBs in the saved-space beside the article text. Either way
 * a pass follows: turning it on sends the files, turning it off deletes them.
 * Answers the same status as /api/spaces/snapshots.
 */
export async function handleSpaceFiles(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  const enabled = (body as { enabled?: unknown } | null)?.enabled;
  if (typeof enabled !== 'boolean') return json({ error: 'enabled must be a boolean' }, 400);
  await setSpaceFiles(env, session.did, enabled);
  // Whichever of the reader's sessions may write them: not necessarily this one.
  await requestSnapshotSync(env, session.did);
  return json(await snapshotSpaceStatus(env, session));
}
