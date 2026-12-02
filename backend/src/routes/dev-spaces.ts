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
 *
 * The routes are mounted only when `SPACES_SAVES_ENABLED === 'true'`, a var that
 * exists in `.dev.vars` and nowhere in `wrangler.toml` — so in production the
 * path doesn't resolve at all.
 */

import type { Env, Session } from '../types';
import { grantsScopes } from '../services/scope-check';
import { getUserSettings } from './settings';
import { SAVED_SPACE_SCOPE } from '../config/scopes';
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
  spacesSavesEnabled,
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
  if (!spacesSavesEnabled(env)) {
    return json({ error: 'Not found' }, 404);
  }

  // A GET only reads: probe for the space, never create it.
  const client = spacesClientForSession(session);
  const { space, status } = await resolveSavedSpace(session, client, { create: false });
  if (!space) {
    // The honest answer for every production PDS today, and the one a developer
    // pointed at bsky.social should see rather than an empty diff that looks fine.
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
  if (!spacesSavesEnabled(env)) return json({ error: 'Not found' }, 404);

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

export async function handleSpacesBackfill(
  request: Request,
  env: Env,
  session: Session
): Promise<Response> {
  if (!spacesSavesEnabled(env)) return json({ error: 'Not found' }, 404);
  // A pass writes with this scope; a reader who signed in before the spike's
  // flag was on hasn't granted it, and a pass started for them could only fail.
  const scopeGranted = grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did);
  if (scopeGranted) {
    // A GET starts the reader's first pass if none has ever run (a reader who
    // just allowed the scope from Settings has saves the live mirror never saw),
    // and is a no-op after that; a POST starts a new pass over whatever ran.
    const post = request.method === 'POST';
    // Saves backed by Semble or Margin aren't mirrored, and the row is hidden
    // for those readers, so a load doesn't start (or create) a space for them.
    const native =
      post || (await getUserSettings(env, session.did)).backing.provider === 'skyreader';
    if (native) {
      await startSpacesBackfill(env, session.did, Date.now(), { restart: post, firstOnly: !post });
    }
  }
  const [backfill, counts] = await Promise.all([
    spacesBackfillStatus(env, session.did),
    spacesBackupCounts(env, session.did),
  ]);
  return json({ backfill, ...counts, scopeGranted });
}
