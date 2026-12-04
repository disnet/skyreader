import { resetSpaceSyncClock } from '../services/spaces/subscription-store';
import type { Env } from '../types';
import { getSessionFromRequest } from '../services/oauth';
import { clearBackingCopy } from '../services/backing/enable';
import { nativeRecordUris } from '../services/backing/native-uris';
import { grantsScopes } from '../services/scope-check';
import { SAVED_SPACE_SCOPE } from '../config/scopes';
import { log, serializeError } from '../utils/logger';

/**
 * Which engine backs the user's saves (external-backed saves, one per account).
 * `'skyreader'` = the default: saves live only in D1, with no PDS record.
 * Otherwise the user's Saved list IS a foreign collection, identified by its at-uri.
 * See docs/plans/EXTERNAL_BACKED_SAVES_PLAN.md.
 */
export type SaveBacking =
  | { provider: 'skyreader' }
  | { provider: 'semble'; collectionUri: string }
  | { provider: 'margin'; collectionUri: string };

/**
 * Parse the stored `backing` column ('skyreader' | 'semble:<uri>' | 'margin:<uri>')
 * into a discriminated union. NULL / unknown / malformed all fall back to the
 * default 'skyreader' backing (fail safe — never silently treat a save as backed).
 */
export function parseBacking(raw: string | null | undefined): SaveBacking {
  if (!raw || raw === 'skyreader') return { provider: 'skyreader' };
  const sep = raw.indexOf(':');
  if (sep === -1) return { provider: 'skyreader' };
  const provider = raw.slice(0, sep);
  const collectionUri = raw.slice(sep + 1);
  if ((provider === 'semble' || provider === 'margin') && collectionUri.startsWith('at://')) {
    return { provider, collectionUri };
  }
  return { provider: 'skyreader' };
}

/** Serialize a SaveBacking back to the stored column form. */
export function serializeBacking(backing: SaveBacking): string {
  return backing.provider === 'skyreader'
    ? 'skyreader'
    : `${backing.provider}:${backing.collectionUri}`;
}

/**
 * Show / Warn / Hide per content label (the writer's self-labels on a document).
 * Only the labels the client offers a setting for are kept; the client owns their
 * names and defaults (frontend/src/lib/utils/contentLabels.ts).
 */
export type ContentLabelPreferences = Record<string, 'show' | 'warn' | 'hide'>;

const CONTENT_LABEL_SETTINGS = new Set([
  'ai-generated',
  'porn',
  'sexual',
  'nudity',
  'graphic-media',
]);
const CONTENT_LABEL_VALUES = new Set(['show', 'warn', 'hide']);

/** Keep only well-formed entries; anything else (junk, unknown labels) is dropped. */
export function parseContentLabels(raw: unknown): ContentLabelPreferences {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  const out: ContentLabelPreferences = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [label, pref] of Object.entries(value as Record<string, unknown>)) {
    if (
      CONTENT_LABEL_SETTINGS.has(label) &&
      typeof pref === 'string' &&
      CONTENT_LABEL_VALUES.has(pref)
    ) {
      out[label] = pref as 'show' | 'warn' | 'hide';
    }
  }
  return out;
}

export interface UserSettings {
  /**
   * Atmospheric sync — the single opt-in for mirroring data to the user's PDS.
   * Turning it on stores the subscription/feed list on the PDS (portable and
   * publicly visible) AND keeps standard.site subscriptions reconciled (the
   * public graph edge is the same mirror, so it rides the same switch).
   */
  pdsSyncEnabled: boolean;
  lastPdsSyncSubscriptions: number | null;
  /** External-backed saves: which engine backs the Saved list (one per account). */
  backing: SaveBacking;
  /**
   * When the last backing poll last *completed* (ms), or null if none ever has.
   * Null means the local membership snapshot has never been verified against the
   * foreign collection — `GET /api/saved` won't serve it as authoritative.
   */
  lastSuccessfulBackingPoll: number | null;
  linkblogDisabled: boolean;
  /** Show / Warn / Hide per content label; labels absent here read their default. */
  contentLabels: ContentLabelPreferences;
  /**
   * Whether the reader sees unread counts (sidebar, sources, channels, tab title).
   * Off for a new account, on for every account from before the setting
   * (migration 0130). Lives on `users`, so it's there with no settings row.
   */
  unreadCounts: boolean;
  /**
   * When the reader last looked at Feeds and where the current visit's "last
   * visit" line goes (unix ms; null before any). On `users`, shared by every
   * device; a write lands only when its `lastSeen` is newer (migration 0131).
   */
  feedsVisit: FeedsVisit;
  /**
   * Whether the reader dismissed Home's welcome tour card, on any device; null
   * until a device has said (migration 0134). On `users`, like `unreadCounts`.
   */
  welcomeDismissed: boolean | null;
  createdAt: number;
  updatedAt: number;
}

interface UserSettingsRow {
  user_did: string;
  pds_sync_enabled: number;
  last_pds_sync_subscriptions: number | null;
  backing: string | null;
  last_successful_backing_poll: number | null;
  linkblog_disabled: number;
  content_labels: string | null;
  created_at: number;
  updated_at: number;
}

export interface FeedsVisit {
  marker: number | null;
  lastSeen: number | null;
}

/** What a settings row holds; the fields on `users` are added by the routes. */
type UsersSettings = 'unreadCounts' | 'feedsVisit' | 'welcomeDismissed';
type StoredSettings = Omit<UserSettings, UsersSettings>;

function rowToSettings(row: UserSettingsRow | null): StoredSettings {
  if (!row) {
    return {
      pdsSyncEnabled: false,
      lastPdsSyncSubscriptions: null,
      backing: { provider: 'skyreader' },
      lastSuccessfulBackingPoll: null,
      linkblogDisabled: false,
      contentLabels: {},
      createdAt: Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
    };
  }
  return {
    pdsSyncEnabled: row.pds_sync_enabled === 1,
    lastPdsSyncSubscriptions: row.last_pds_sync_subscriptions,
    backing: parseBacking(row.backing),
    lastSuccessfulBackingPoll: row.last_successful_backing_poll,
    linkblogDisabled: row.linkblog_disabled === 1,
    contentLabels: parseContentLabels(row.content_labels),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readUserSettings(env: Env, did: string): Promise<Pick<UserSettings, UsersSettings>> {
  const user = await env.DB.prepare(
    `SELECT unread_counts, feeds_last_seen, feeds_visit_marker, welcome_dismissed
     FROM users WHERE did = ?`
  )
    .bind(did)
    .first<{
      unread_counts: number;
      feeds_last_seen: number | null;
      feeds_visit_marker: number | null;
      welcome_dismissed: number | null;
    }>();
  return {
    unreadCounts: user?.unread_counts === 1,
    feedsVisit: {
      marker: user?.feeds_visit_marker ?? null,
      lastSeen: user?.feeds_last_seen ?? null,
    },
    welcomeDismissed:
      user?.welcome_dismissed === null || user?.welcome_dismissed === undefined
        ? null
        : user.welcome_dismissed === 1,
  };
}

/** How far ahead of the server's clock a visit may be: a device's clock drifts a little, not a year. */
const VISIT_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * A client's visit state, or null when it isn't one: a `lastSeen` no later than a
 * little past now, and a marker between 0 and it (or null).
 */
function parseFeedsVisit(
  value: unknown,
  now: number
): { marker: number | null; lastSeen: number } | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const time = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  if (!time(v.lastSeen) || v.lastSeen > now + VISIT_CLOCK_SKEW_MS) return null;
  if (v.marker !== null && v.marker !== undefined && (!time(v.marker) || v.marker > v.lastSeen)) {
    return null;
  }
  return { marker: time(v.marker) ? v.marker : null, lastSeen: v.lastSeen };
}

// GET /api/settings - Get user settings
export async function handleGetSettings(request: Request, env: Env): Promise<Response> {
  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const row = await env.DB.prepare(`SELECT * FROM user_settings WHERE user_did = ?`)
      .bind(session.did)
      .first<UserSettingsRow>();

    return new Response(
      JSON.stringify({
        ...rowToSettings(row),
        ...(await readUserSettings(env, session.did)),
      } satisfies UserSettings),
      { headers: { 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Failed to get settings:', error);
    return new Response(JSON.stringify({ error: 'Failed to get settings' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

// PUT /api/settings - Update user settings
export async function handleUpdateSettings(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'PUT') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await getSessionFromRequest(request, env);
  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body: {
    pdsSyncEnabled?: boolean;
    backing?: SaveBacking;
    contentLabels?: unknown;
    unreadCounts?: unknown;
    feedsVisit?: unknown;
    welcomeDismissed?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Validate + serialize the backing change, if present. This is the low-level
  // persistence primitive — the full enable flow (createCollection, one-time
  // export of existing native saves, backfill poll) wraps it in Phase 5. A
  // malformed value round-trips through parseBacking to 'skyreader' rather than
  // landing a junk column.
  let backingValue: string | null = null;
  if (body.backing !== undefined) {
    const parsed =
      body.backing.provider === 'skyreader'
        ? { provider: 'skyreader' as const }
        : parseBacking(serializeBacking(body.backing));
    if (body.backing.provider !== 'skyreader' && parsed.provider === 'skyreader') {
      return new Response(
        JSON.stringify({
          error: 'Invalid backing: expected { provider, collectionUri: at://... }',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    backingValue = serializeBacking(parsed);
  }

  // The whole map is replaced: the client sends every label it has a setting for.
  const contentLabelsValue =
    body.contentLabels !== undefined
      ? JSON.stringify(parseContentLabels(body.contentLabels))
      : null;

  try {
    // A backing change invalidates the local snapshot of the OLD collection: its
    // membership rows and unsave tombstones describe a collection that no longer
    // backs this account, and nothing else ever prunes them. Left in place, they
    // are what `GET /api/saved` serves the moment the next poll marks the new
    // backing verified. `disableBacking` — the other way out of a backing — does
    // the same teardown; this is the direct-API path to the same state change.
    // Compared through parse+serialize so a NULL or junk column reads as
    // 'skyreader', exactly as the rest of the code sees it.
    const before =
      backingValue !== null
        ? await env.DB.prepare(`SELECT backing FROM user_settings WHERE user_did = ?`)
            .bind(session.did)
            .first<{ backing: string | null }>()
        : null;
    const backingChanged =
      backingValue !== null && backingValue !== serializeBacking(parseBacking(before?.backing));

    // Upsert the settings. Each column is only written when present in the body
    // (COALESCE keeps the existing value for an omitted/null bind).
    const upsert = env.DB.prepare(
      `INSERT INTO user_settings (user_did, pds_sync_enabled, backing, content_labels, updated_at)
			 VALUES (?, ?, ?, ?, unixepoch())
			 ON CONFLICT(user_did) DO UPDATE SET
			   pds_sync_enabled = COALESCE(excluded.pds_sync_enabled, pds_sync_enabled),
			   content_labels = COALESCE(excluded.content_labels, content_labels),
			   last_backing_poll = CASE
			     WHEN excluded.backing IS NOT NULL AND excluded.backing IS NOT user_settings.backing
			       THEN NULL
			     ELSE user_settings.last_backing_poll
			   END,
			   last_successful_backing_poll = CASE
			     WHEN excluded.backing IS NOT NULL AND excluded.backing IS NOT user_settings.backing
			       THEN NULL
			     ELSE user_settings.last_successful_backing_poll
			   END,
			   backing = COALESCE(excluded.backing, backing),
			   updated_at = unixepoch()`
    ).bind(
      session.did,
      body.pdsSyncEnabled !== undefined ? (body.pdsSyncEnabled ? 1 : 0) : null,
      backingValue,
      contentLabelsValue
    );

    // Only a real boolean changes it; anything else leaves it as it was.
    const unreadCountsWrite: D1PreparedStatement[] =
      typeof body.unreadCounts === 'boolean'
        ? [
            env.DB.prepare(`UPDATE users SET unread_counts = ? WHERE did = ?`).bind(
              body.unreadCounts ? 1 : 0,
              session.did
            ),
          ]
        : [];
    const welcomeWrite: D1PreparedStatement[] =
      typeof body.welcomeDismissed === 'boolean'
        ? [
            env.DB.prepare(`UPDATE users SET welcome_dismissed = ? WHERE did = ?`).bind(
              body.welcomeDismissed ? 1 : 0,
              session.did
            ),
          ]
        : [];

    // Another device may have looked since: only a newer visit lands, unless the
    // stored one is from a clock that ran ahead, which would otherwise hold for good.
    const now = Date.now();
    const visit = parseFeedsVisit(body.feedsVisit, now);
    const visitWrite = visit
      ? [
          env.DB.prepare(
            `UPDATE users SET feeds_last_seen = ?, feeds_visit_marker = ?
             WHERE did = ? AND (feeds_last_seen IS NULL OR feeds_last_seen < ? OR feeds_last_seen > ?)`
          ).bind(
            visit.lastSeen,
            visit.marker,
            session.did,
            visit.lastSeen,
            now + VISIT_CLOCK_SKEW_MS
          ),
        ]
      : [];
    // A visit alone (sent every few minutes while Feeds is in use) leaves the
    // settings row as it is.
    const visitOnly = Object.keys(body).every((k) => k === 'feedsVisit');

    const statements = backingChanged
      ? [
          upsert,
          ...unreadCountsWrite,
          ...welcomeWrite,
          ...visitWrite,
          env.DB.prepare(`DELETE FROM backed_collection_members WHERE user_did = ?`).bind(
            session.did
          ),
          env.DB.prepare(`DELETE FROM backed_unsave_tombstones WHERE user_did = ?`).bind(
            session.did
          ),
          env.DB.prepare(`DELETE FROM backed_skipped_links WHERE user_did = ?`).bind(session.did),
          ...clearBackingCopy(env, session.did),
          // After the upsert: unbacked now, the saves made while backed get a
          // record uri of their own (it checks the stored backing).
          nativeRecordUris(env, session.did),
        ]
      : visitOnly
        ? visitWrite
        : [upsert, ...unreadCountsWrite, ...welcomeWrite, ...visitWrite];
    if (statements.length > 0) await env.DB.batch(statements);
    // Turning Atmospheric sync off moves the feed list's records to the private
    // space (when granted): let the next load start that sync straight away.
    if (body.pdsSyncEnabled === false) await resetSpaceSyncClock(env, session.did);
    // Unlinked here rather than through POST /api/saved/backing: the same
    // private backup pass brings the Saved list in. Loaded lazily, as the
    // backfill's imports would make a cycle through this module.
    if (
      backingChanged &&
      backingValue === 'skyreader' &&
      grantsScopes(session.grantedScopes, [SAVED_SPACE_SCOPE], session.did)
    ) {
      try {
        const { startSpacesBackfill } = await import('../services/spaces/backfill');
        await startSpacesBackfill(env, session.did, Date.now(), { restart: true });
      } catch (error) {
        log.warn('spaces.backfill_start_failed', { did: session.did, ...serializeError(error) });
      }
    }

    // Fetch the updated settings
    const row = await env.DB.prepare(`SELECT * FROM user_settings WHERE user_did = ?`)
      .bind(session.did)
      .first<UserSettingsRow>();

    return new Response(
      JSON.stringify({
        ...rowToSettings(row),
        ...(await readUserSettings(env, session.did)),
      } satisfies UserSettings),
      {
        headers: { 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Failed to update settings:', error);
    return new Response(JSON.stringify({ error: 'Failed to update settings' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * Get user settings from database (for internal use)
 */
export async function getUserSettings(env: Env, did: string): Promise<StoredSettings> {
  const row = await env.DB.prepare(`SELECT * FROM user_settings WHERE user_did = ?`)
    .bind(did)
    .first<UserSettingsRow>();

  return rowToSettings(row);
}

/**
 * Update the subscription sync timestamp.
 * Uses a prepared statement to avoid dynamic SQL interpolation.
 */
export async function updateSyncTimestamp(
  env: Env,
  did: string,
  collection: 'subscriptions'
): Promise<void> {
  if (collection === 'subscriptions') {
    await env.DB.prepare(
      `INSERT INTO user_settings (user_did, last_pds_sync_subscriptions, updated_at)
			 VALUES (?, unixepoch(), unixepoch())
			 ON CONFLICT(user_did) DO UPDATE SET
			   last_pds_sync_subscriptions = unixepoch(),
			   updated_at = unixepoch()`
    )
      .bind(did)
      .run();
  }
}
