import type { Env } from '../types';
import { log, serializeError } from '../utils/logger';
import { reportError, reportMessage } from './sentry';
import { withTimeout } from '../utils/with-timeout';
import { ALARM_ACTIVE_WINDOW_MS, type SocketOutcome } from '../durable-objects/jetstream-poller';

// The cron's second job: leave behind what it learned.
//
// Every minute the cron already talks to the JetstreamPoller DO. That call knows
// the firehose lag, the last poll's error counts and whether the alarm is armed —
// and until now it threw all of it away. Here it lands in D1, where the admin
// (already a read-only reader of this database) can render it without a new API,
// a new token, or an integration that only works against production.
//
// Two shapes, deliberately different:
//   - `system_status` — the current board. One row per key, overwritten each run.
//     Reading it answers "is it healthy *now*".
//   - `metrics_snapshots` — one row per hour, pruned at 90 days. Reading it
//     answers "which way is it trending", the question point-in-time counts can't.
//
// Nothing here may fail the cron. A recording failure is a loss of visibility,
// not of service; callers log it and move on (see the note at the cron site).

/**
 * How long the cron waits on the JetstreamPoller DO. Both endpoints answer in
 * milliseconds, even mid-cycle. When the object itself wedges (2026-10-22: an hour
 * of alarms killed at the 15-minute limit), a stub fetch hangs until the object
 * resets, and every cron run hung behind it for up to 11 minutes. Past this, call
 * it failed and finish the run.
 */
export const POLLER_PING_TIMEOUT_MS = 10_000;

export type SystemStatusKey = 'cron_last_run' | 'poller_status' | 'proxy_stats';

/** Lag past this and the firehose is not "catching up", it's stuck. */
export const FIREHOSE_LAG_ALERT_MS = 15 * 60 * 1000;

/**
 * The cron re-checks lag every minute; without this, a stuck firehose would send
 * an event a minute for as long as it stayed stuck. One event, then a reminder
 * every half hour while the condition persists.
 */
export const FIREHOSE_LAG_REALERT_MS = 30 * 60 * 1000;

/** The proxy is a different host on a different cloud; fail fast, don't hang. */
const PROXY_STATS_TIMEOUT_MS = 3000;

/**
 * How many actively-read authors must be past the re-list floor before that is
 * worth an alert.
 *
 * `> 0` was a single-row tripwire: one stuck author out of ~300 re-announced
 * itself every half hour for days, which is how a real signal becomes furniture.
 * One frozen author is a bounded gap in one publication's list, and the
 * per-request floor re-list now heals it on the next poll (feed-proxy's
 * `listStale` check) — the admin's Document Sync tile still shows the count for
 * anyone looking. What no single row can tell you is whether *re-listing itself*
 * has stopped working, and that is what this alert is for.
 */
export const DOCUMENT_FROZEN_MIN_AUTHORS = 3;

/**
 * …unless the frozen authors are a large share of the active ones. The floor
 * above assumes a population big enough for three rows to mean something; in a
 * small environment (staging, a quiet week) two frozen out of four is already
 * systemic. Whichever condition trips first wins.
 */
export const DOCUMENT_FROZEN_RATIO = 0.25;

/**
 * Frozen authors are a slow condition measured against a 24-hour floor, not an
 * outage. Borrowing the firehose's 30-minute reminder cadence is what turned a
 * persistent one into 93 events; a stuck re-list is still stuck tomorrow, and
 * saying so once a day is enough to keep it from being forgotten.
 */
export const DOCUMENT_FROZEN_REALERT_MS = 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
export const SNAPSHOT_RETENTION_MS = 90 * 24 * HOUR_MS;

/**
 * How stale a `system_status` row may be before a snapshot records null instead
 * of its value. Poller status is written every minute and proxy stats every five,
 * so anything older than this is a value nobody refreshed — carrying it into an
 * hourly point would draw a flat line through an outage.
 */
const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;
/** How often the hourly snapshot counts feed_items rather than carrying the last count. */
const ITEM_COUNT_INTERVAL_MS = 24 * HOUR_MS;

export interface StatusRow<T> {
  value: T;
  updatedAt: number;
}

export interface PollerStatusValue {
  /** How far behind the firehose is — see `streamLagMs` in the poller. */
  lagMs: number | null;
  lastPollAt: number | null;
  lastPollDurationMs: number | null;
  processed: number;
  errors: number;
  alarmScheduled: boolean;
  /** When the lag alert last fired. Dedupe state, not a display value. */
  lagAlertAt: number | null;
  // --- The document stream (site.standard.document + reader collections) ---
  /** Its own lag: the two streams fail independently, so they're measured apart. */
  documentsLagMs: number | null;
  documentsProcessed: number;
  documentsErrors: number;
  /**
   * Consecutive cycles that stopped on the per-cycle apply cap. One or two is a
   * burst draining as designed; a climbing streak is a flood, and the number an
   * operator reads before flipping `documents_ingest_enabled`.
   */
  documentsCapStreak: number;
  /** Authors in the connect-time DID filter — how much of the stream we ask for. */
  documentsAuthors: number;
  /** Ingest is paused by the kill switch. Not an alert; a deliberate state. */
  documentsIngestPaused: boolean;
  /** Cap-saturation alert dedupe stamp; not displayed. */
  documentsCapAlertAt: number | null;
  /** Document-lag alert dedupe stamp, separate from the subscriptions one. */
  documentsLagAlertAt: number | null;
}

export interface CronLastRunValue {
  at: number;
  cron: string;
  healthy: boolean;
  durationMs: number;
  version: string;
}

export interface ProxyStatsValue {
  total: number;
  fresh: number;
  stale: number;
  freshPct: number | null;
  inFlight: number;
  feedsInError: number;
  feedsInBackoff: number;
  /** Feeds the crawler retries at most daily: gone, blocked, or long-failing. */
  feedsPermanentlyFailed: number;
  cacheTtlSeconds: number | null;
  /**
   * How long a full pass over the healthy crawl set is taking, and the cycle the
   * proxy is configured to accept. Since reads moved to D1 this, not `freshPct`,
   * bounds how late a new item reaches a reader. Null from a proxy that
   * doesn't report it.
   */
  crawlCycleSeconds: number | null;
  crawlTargetCycleSeconds: number | null;
  documentFirehoseHealthy: boolean | null;
  documentFirehoseConnected: boolean | null;
  documentAuthorsActive: number;
  documentAuthorsFrozen: number;
  documentAuthorsInBackoff: number;
  /** Alert dedupe state; not displayed. */
  documentFrozenAlertAt: number | null;
}

export async function writeSystemStatus(
  env: Env,
  key: SystemStatusKey,
  value: unknown,
  now = Date.now()
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO system_status (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
    .bind(key, JSON.stringify(value), now)
    .run();
}

export async function readSystemStatus<T>(
  env: Env,
  key: SystemStatusKey
): Promise<StatusRow<T> | null> {
  const row = await env.DB.prepare('SELECT value, updated_at FROM system_status WHERE key = ?')
    .bind(key)
    .first<{ value: string; updated_at: number }>();
  if (!row) return null;
  try {
    return { value: JSON.parse(row.value) as T, updatedAt: row.updated_at };
  } catch {
    // A row we can't parse is a row we can't trust; treat it as absent rather
    // than throwing inside a cron phase.
    return null;
  }
}

interface PollerStatusResponse {
  lag?: { subscriptionsMs?: number | null; documentsMs?: number | null };
  lastStats?: {
    subscriptions?: SocketOutcome & { processed?: number; errors?: number; emptyDrain?: boolean };
    documents?: SocketOutcome & {
      processed?: number;
      errors?: number;
      capped?: boolean;
      capStreak?: number;
      authors?: number;
      skipped?: boolean;
      received?: number;
      handled?: number;
      advancedMs?: number | null;
      slowestHandleMs?: number;
      emptyDrain?: boolean;
      unfiltered?: boolean;
      current?: boolean;
    };
    duration?: number;
    lastPollAt?: number;
  };
  nextPoll?: number | null;
  isRunning?: boolean;
}

/**
 * Consecutive capped document cycles that mean a sustained flood rather than a
 * burst draining as designed. Mirrors `CAP_SATURATION_ALERT_STREAK` in the poller;
 * ~10 minutes of every cycle hitting the cap is not a spike any more.
 */
export const DOCUMENT_CAP_SATURATION_ALERT_STREAK = 10;

/**
 * What the last cycle's socket says about a lagging stream, attached to the lag
 * alert so it answers "us or Jetstream?" on its own.
 *
 *   - `stalled`: the last finished cycle is older than two alarm intervals, so its
 *     socket says nothing about now. The poller itself has stopped cycling.
 *   - `unreachable`: the socket never opened (within the ~2s idle window). Usually
 *     Jetstream or the network to it; 2026-10-22 21:29–22:19 was this, on prod and
 *     staging at once. A handshake Jetstream rejects lands here too.
 *   - `dropped`: it opened, then closed or errored before draining.
 *   - `behind`: it read until the poll window or the apply cap ran out, so it is
 *     working through a backlog. Also a document drain that went quiet without
 *     proving the stream current (filtered, or its cursor still far from now).
 *   - `silent`: it drained, or read its whole window, with nothing past the cursor:
 *     on the document stream an unfiltered cycle with no commit past it, on the
 *     subscriptions stream not even an identity frame. Either socket carries the
 *     whole network's frames, so that is Jetstream not delivering. The lag clock runs.
 *   - `caught-up`: it drained, which marks the stream current, so this should not
 *     sit next to a lag alert; if it does, the caught-up write itself failed.
 *   - `unknown`: no socket ran last cycle (it threw first, or there's no stats yet).
 */
export type StreamDiagnosis =
  'stalled' | 'unreachable' | 'dropped' | 'behind' | 'silent' | 'caught-up' | 'unknown';

export function diagnoseStream(
  outcome:
    | (SocketOutcome & {
        received?: number;
        handled?: number;
        emptyDrain?: boolean;
        current?: boolean;
      })
    | undefined,
  lastPollAt: number | undefined,
  now: number
): StreamDiagnosis {
  if (typeof lastPollAt === 'number' && now - lastPollAt > ALARM_ACTIVE_WINDOW_MS) {
    return 'stalled';
  }
  const { exit, opened, received, handled, emptyDrain, current } = outcome ?? {};
  if (!exit) return 'unknown';
  if (!opened) return 'unreachable';
  // A socket that went quiet while the drain still had delivered work queued is
  // behind, not current: the poller doesn't count that cycle as caught up either.
  if (exit === 'idle') {
    if (typeof received === 'number' && typeof handled === 'number' && handled < received) {
      return 'behind';
    }
    if (emptyDrain) return 'silent';
    // A document drain that went quiet without proving the stream current: a
    // filtered one, or an unfiltered one whose cursor is still well behind now.
    return current === false ? 'behind' : 'caught-up';
  }
  // A cycle far from now (unfiltered documents, or subscriptions) reads on to the
  // poll timeout rather than stop on a quiet socket; nothing past its cursor in
  // that window is still Jetstream not delivering.
  if (exit === 'poll-timeout' && emptyDrain) return 'silent';
  if (exit === 'poll-timeout' || exit === 'apply-cap') return 'behind';
  return 'dropped';
}

export interface LagAlertDecision {
  /** Send an event now. */
  alert: boolean;
  /** Lag was high last time we looked and no longer is. */
  recovered: boolean;
  /** The dedupe stamp to persist. */
  lagAlertAt: number | null;
}

/**
 * Pure so the "alerts once, reminds at the re-alert interval, resets on recovery"
 * behaviour can be tested without a clock or a database.
 */
export function decideLagAlert(
  lagMs: number | null,
  previousAlertAt: number | null,
  now: number
): LagAlertDecision {
  // Unknown lag (no cursor yet) is not high lag. A DO that has never polled
  // should not page; the cron heartbeat and deep health cover "poller is dead".
  if (lagMs === null || lagMs <= FIREHOSE_LAG_ALERT_MS) {
    return { alert: false, recovered: previousAlertAt !== null, lagAlertAt: null };
  }
  if (previousAlertAt === null || now - previousAlertAt >= FIREHOSE_LAG_REALERT_MS) {
    return { alert: true, recovered: false, lagAlertAt: now };
  }
  return { alert: false, recovered: false, lagAlertAt: previousAlertAt };
}

export interface FrozenAlertDecision {
  /** Send an event now. */
  alert: boolean;
  /** The dedupe stamp to persist. */
  frozenAlertAt: number | null;
}

/** One five-minute reading of the proxy's document-author counts. */
export interface FrozenSample {
  frozen: number;
  active: number;
}

/** Does this one sample look like re-listing has stopped working? */
function overFrozenThreshold({ frozen, active }: FrozenSample): boolean {
  return (
    frozen >= DOCUMENT_FROZEN_MIN_AUTHORS ||
    (active > 0 && frozen / active >= DOCUMENT_FROZEN_RATIO)
  );
}

/**
 * Is the document cache's frozen count worth saying out loud?
 *
 * Pure, for the same reason `decideLagAlert` is: the interesting behaviour is
 * "trips at the threshold, reminds daily, resets on recovery", and none of that
 * needs a clock or a database to test.
 *
 * Two samples still have to agree before anything fires. A frozen row is only
 * frozen relative to a floor, so a single sample taken while a legitimate
 * re-list is in flight can read high; requiring the previous sample to agree
 * costs five minutes of delay and drops that whole class of false positive.
 * Both samples are judged against the same threshold — asking only whether the
 * previous count was non-zero would concede the guard entirely, since the
 * steady state this floor was raised to tolerate is one or two frozen rows.
 */
export function decideFrozenAlert(
  sample: FrozenSample,
  previous: FrozenSample,
  previousAlertAt: number | null,
  now: number
): FrozenAlertDecision {
  if (sample.frozen === 0) return { alert: false, frozenAlertAt: null };

  // Below the threshold the count is still real and still displayed; it just
  // isn't news. Keep any existing stamp so a condition that dips under the line
  // and back over it doesn't re-announce itself early.
  if (!overFrozenThreshold(sample) || !overFrozenThreshold(previous)) {
    return { alert: false, frozenAlertAt: previousAlertAt };
  }
  if (previousAlertAt === null || now - previousAlertAt >= DOCUMENT_FROZEN_REALERT_MS) {
    return { alert: true, frozenAlertAt: now };
  }
  return { alert: false, frozenAlertAt: previousAlertAt };
}

/**
 * Read the poller's own status, store it, and push an alert when the firehose has
 * fallen far enough behind that waiting for someone to open the admin isn't good
 * enough.
 */
export async function recordPollerStatus(env: Env, now = Date.now()): Promise<PollerStatusValue> {
  const pollerId = env.JETSTREAM_POLLER.idFromName('main-v2');
  const poller = env.JETSTREAM_POLLER.get(pollerId);
  const response = await withTimeout<Response>(
    poller.fetch('http://internal/status'),
    POLLER_PING_TIMEOUT_MS,
    'JetstreamPoller /status'
  );
  if (!response.ok) {
    throw new Error(`JetstreamPoller /status returned ${response.status}`);
  }
  const status = (await response.json()) as PollerStatusResponse;

  const lagMs = status.lag?.subscriptionsMs ?? null;
  const documentsLagMs = status.lag?.documentsMs ?? null;
  const documents = status.lastStats?.documents;
  const capStreak = documents?.capStreak ?? 0;

  const previous = await readSystemStatus<PollerStatusValue>(env, 'poller_status');
  const decision = decideLagAlert(lagMs, previous?.value.lagAlertAt ?? null, now);
  // The document stream gets the same threshold and the same "alert once, remind
  // at the re-alert interval" behaviour, decided independently: one stream stuck
  // while the other is healthy is exactly the case a shared number would hide.
  const documentsDecision = decideLagAlert(
    // A paused ingest is a deliberate state, not a stalled stream. Its lag climbs
    // by construction while the switch is off, so don't page on it.
    documents?.skipped ? null : documentsLagMs,
    previous?.value.documentsLagAlertAt ?? null,
    now
  );

  const capSaturated = capStreak >= DOCUMENT_CAP_SATURATION_ALERT_STREAK;
  const previousCapAlertAt = previous?.value.documentsCapAlertAt ?? null;
  const capAlert =
    capSaturated && (!previousCapAlertAt || now - previousCapAlertAt >= FIREHOSE_LAG_REALERT_MS);

  const value: PollerStatusValue = {
    lagMs,
    lastPollAt: status.lastStats?.lastPollAt ?? null,
    lastPollDurationMs: status.lastStats?.duration ?? null,
    processed: status.lastStats?.subscriptions?.processed ?? 0,
    errors: status.lastStats?.subscriptions?.errors ?? 0,
    alarmScheduled: Boolean(status.isRunning),
    lagAlertAt: decision.lagAlertAt,
    documentsLagMs,
    documentsProcessed: documents?.processed ?? 0,
    documentsErrors: documents?.errors ?? 0,
    documentsCapStreak: capStreak,
    documentsAuthors: documents?.authors ?? 0,
    documentsIngestPaused: Boolean(documents?.skipped),
    documentsCapAlertAt: capSaturated ? (capAlert ? now : previousCapAlertAt) : null,
    documentsLagAlertAt: documentsDecision.lagAlertAt,
  };

  await writeSystemStatus(env, 'poller_status', value, now);

  if (documentsDecision.alert) {
    const diagnosis = diagnoseStream(documents, status.lastStats?.lastPollAt, now);
    log.error('documents_stream_lag_high', {
      lagMs: documentsLagMs,
      thresholdMs: FIREHOSE_LAG_ALERT_MS,
      diagnosis,
      exit: documents?.exit ?? null,
      unfiltered: documents?.unfiltered ?? null,
      received: documents?.received ?? null,
      handled: documents?.handled ?? null,
      advancedMs: documents?.advancedMs ?? null,
      slowestHandleMs: documents?.slowestHandleMs ?? null,
    });
    reportMessage(`Document stream lag above ${Math.round(FIREHOSE_LAG_ALERT_MS / 60000)}m`, {
      level: 'error',
      fingerprint: ['documents-stream-lag-high'],
      tags: { source: 'cron', check: 'documents-lag', diagnosis },
      extra: {
        lagMs: documentsLagMs,
        authors: value.documentsAuthors,
        exit: documents?.exit ?? null,
        // The last cycle's progress, which is what tells a drain stuck on one slow
        // event from one reading a backlog it can't finish in the poll window.
        processed: value.documentsProcessed,
        received: documents?.received ?? null,
        handled: documents?.handled ?? null,
        advancedMs: documents?.advancedMs ?? null,
        slowestHandleMs: documents?.slowestHandleMs ?? null,
        // Whether the last cycle ran without the author filter to move a stuck cursor.
        unfiltered: documents?.unfiltered ?? null,
        // The whole alarm cycle (both sockets and any backfill), not the drain's window.
        cycleMs: value.lastPollDurationMs,
      },
    });
  } else if (documentsDecision.recovered) {
    log.info('documents_stream_lag_recovered', {
      lagMs: documentsLagMs,
      thresholdMs: FIREHOSE_LAG_ALERT_MS,
    });
  }

  if (capAlert) {
    log.error('documents_cap_saturated', { capStreak, processed: value.documentsProcessed });
    reportMessage('Document ingest has hit its per-cycle apply cap for 10 cycles', {
      level: 'error',
      fingerprint: ['documents-cap-saturated'],
      tags: { source: 'cron', check: 'documents-cap' },
      extra: { capStreak, processed: value.documentsProcessed, authors: value.documentsAuthors },
    });
  }

  if (decision.alert) {
    const subscriptions = status.lastStats?.subscriptions;
    const diagnosis = diagnoseStream(subscriptions, status.lastStats?.lastPollAt, now);
    log.error('firehose_lag_high', {
      lagMs,
      thresholdMs: FIREHOSE_LAG_ALERT_MS,
      lastPollAt: value.lastPollAt,
      diagnosis,
      exit: subscriptions?.exit ?? null,
    });
    reportMessage(`Firehose lag above ${Math.round(FIREHOSE_LAG_ALERT_MS / 60000)}m`, {
      level: 'error',
      // One issue for the condition, not one per occurrence.
      fingerprint: ['firehose-lag-high'],
      tags: { source: 'cron', check: 'firehose-lag', diagnosis },
      extra: { lagMs, lastPollAt: value.lastPollAt, exit: subscriptions?.exit ?? null },
    });
  } else if (decision.recovered) {
    log.info('firehose_lag_recovered', { lagMs, thresholdMs: FIREHOSE_LAG_ALERT_MS });
  }

  return value;
}

interface ProxyStatsResponse {
  total?: number;
  fresh?: number;
  stale?: number;
  inFlight?: number;
  cacheTtlSeconds?: number;
  errors?: { total?: number; inBackoff?: number; permanent?: number };
  warm?: { cycleSeconds?: number; targetCycleSeconds?: number };
  firehose?: { healthy?: boolean; connected?: boolean };
  documents?: { active?: number; frozen?: number; inBackoff?: number };
}

/**
 * Pull the proxy's cache stats across. Runs on its own cadence rather than every
 * minute — it's a cross-cloud fetch, and the cron's minute is not infinite (see
 * the cron-budget risk in the plan).
 */
export async function recordProxyStats(env: Env, now = Date.now()): Promise<ProxyStatsValue> {
  if (!env.FEED_PROXY_URL) {
    throw new Error('FEED_PROXY_URL is not set');
  }
  const headers: Record<string, string> = {};
  if (env.FEED_PROXY_SECRET) headers['X-Proxy-Secret'] = env.FEED_PROXY_SECRET;

  const response = await fetch(`${env.FEED_PROXY_URL}/stats`, {
    headers,
    signal: AbortSignal.timeout(PROXY_STATS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`feed proxy /stats returned ${response.status}`);
  }
  const stats = (await response.json()) as ProxyStatsResponse;

  const total = stats.total ?? 0;
  const fresh = stats.fresh ?? 0;
  const previous = await readSystemStatus<ProxyStatsValue>(env, 'proxy_stats');
  const value: ProxyStatsValue = {
    total,
    fresh,
    stale: stats.stale ?? 0,
    // Percentage of a zero-feed cache is undefined, not 0% and not 100%.
    freshPct: total > 0 ? Math.round((fresh / total) * 1000) / 10 : null,
    inFlight: stats.inFlight ?? 0,
    feedsInError: stats.errors?.total ?? 0,
    feedsInBackoff: stats.errors?.inBackoff ?? 0,
    feedsPermanentlyFailed: stats.errors?.permanent ?? 0,
    cacheTtlSeconds: stats.cacheTtlSeconds ?? null,
    crawlCycleSeconds: stats.warm?.cycleSeconds ?? null,
    crawlTargetCycleSeconds: stats.warm?.targetCycleSeconds ?? null,
    documentFirehoseHealthy: stats.firehose?.healthy ?? null,
    documentFirehoseConnected: stats.firehose?.connected ?? null,
    documentAuthorsActive: stats.documents?.active ?? 0,
    documentAuthorsFrozen: stats.documents?.frozen ?? 0,
    documentAuthorsInBackoff: stats.documents?.inBackoff ?? 0,
    documentFrozenAlertAt: previous?.value.documentFrozenAlertAt ?? null,
  };

  const decision = decideFrozenAlert(
    { frozen: value.documentAuthorsFrozen, active: value.documentAuthorsActive },
    {
      frozen: previous?.value.documentAuthorsFrozen ?? 0,
      active: previous?.value.documentAuthorsActive ?? 0,
    },
    value.documentFrozenAlertAt,
    now
  );
  value.documentFrozenAlertAt = decision.frozenAlertAt;

  await writeSystemStatus(env, 'proxy_stats', value, now);
  if (decision.alert) {
    log.warn('document_cache_frozen', {
      frozen: value.documentAuthorsFrozen,
      active: value.documentAuthorsActive,
      inBackoff: value.documentAuthorsInBackoff,
      minAuthors: DOCUMENT_FROZEN_MIN_AUTHORS,
    });
    reportMessage('Actively read document authors are past the re-list floor', {
      level: 'warning',
      fingerprint: ['proxy-document-cache-frozen'],
      extra: {
        frozen: value.documentAuthorsFrozen,
        active: value.documentAuthorsActive,
        inBackoff: value.documentAuthorsInBackoff,
      },
    });
  }
  return value;
}

export async function recordCronRun(
  env: Env,
  run: { cron: string; healthy: boolean; durationMs: number },
  now = Date.now()
): Promise<void> {
  const value: CronLastRunValue = {
    at: now,
    cron: run.cron,
    healthy: run.healthy,
    durationMs: run.durationMs,
    version: env.GIT_COMMIT_SHA || 'dev',
  };
  await writeSystemStatus(env, 'cron_last_run', value, now);
}

/**
 * One row per hour: the counts the admin shows as tiles, plus the health
 * numbers that only exist in `system_status` (firehose lag, crawl cycle, feeds
 * the crawler has in error, and the retired proxy cache-fresh % kept for its
 * history). Same job prunes the tail, so the table can't grow without an owner.
 */
export async function writeMetricsSnapshot(env: Env, now = Date.now()): Promise<void> {
  // Bucket to the top of the hour so a cron that fires twice in one hour replaces
  // its point instead of drawing two.
  const capturedAt = Math.floor(now / HOUR_MS) * HOUR_MS;
  const sessionCutoff = Math.floor(now / 1000);

  // Counting feed_items walks the whole archive (~900k rows, ~2 s of the
  // database's single thread), the most expensive statement the cron ran. It's
  // counted once a day and carried between, from that day's first point.
  const countItems = capturedAt % ITEM_COUNT_INTERVAL_MS === 0;
  const counts = await env.DB.batch<{ count: number }>([
    // Registered users only, matching the admin's Registered Users tile. The
    // NULL-registered_at rows are old JetstreamPoller placeholders, not people.
    env.DB.prepare('SELECT COUNT(*) AS count FROM users WHERE registered_at IS NOT NULL'),
    env.DB.prepare('SELECT COUNT(*) AS count FROM feeds'),
    countItems
      ? env.DB.prepare('SELECT COUNT(*) AS count FROM feed_items')
      : env.DB.prepare(
          `SELECT feed_items AS count FROM metrics_snapshots
            WHERE captured_at < ?1 AND captured_at >= ?1 - ?2 AND captured_at % ?2 = 0
            ORDER BY captured_at DESC LIMIT 1`
        ).bind(capturedAt, ITEM_COUNT_INTERVAL_MS),
    env.DB.prepare('SELECT COUNT(*) AS count FROM subscriptions_cache'),
    env.DB.prepare('SELECT COUNT(*) AS count FROM saved_articles'),
    env.DB.prepare('SELECT COUNT(*) AS count FROM sessions WHERE expires_at > ?').bind(
      sessionCutoff
    ),
  ]);
  const at = (index: number) => counts[index]?.results?.[0]?.count ?? 0;
  // No count from the last day to carry (a new database, or the day's first
  // run missed): count now.
  const feedItems =
    countItems || counts[2]?.results?.[0]
      ? at(2)
      : ((
          await env.DB.prepare('SELECT COUNT(*) AS count FROM feed_items').first<{
            count: number;
          }>()
        )?.count ?? 0);

  const [poller, proxy] = await Promise.all([
    readSystemStatus<PollerStatusValue>(env, 'poller_status'),
    readSystemStatus<ProxyStatsValue>(env, 'proxy_stats'),
  ]);
  const usable = <T>(row: StatusRow<T> | null): T | null =>
    row && now - row.updatedAt <= SNAPSHOT_MAX_AGE_MS ? row.value : null;

  // Per-feed fetch errors live in the crawler, not in D1: `feeds` carries ingest
  // metadata only. So the trend point reads the same number the live tile does,
  // and is null — not 0 — when the proxy row is missing or stale (see 0069).
  const feedsWithErrors = usable(proxy)?.feedsInError ?? null;

  await env.DB.prepare(
    `INSERT OR REPLACE INTO metrics_snapshots
       (captured_at, users, feeds, feed_items, subscriptions, saved_articles,
        feeds_with_errors, active_sessions, firehose_lag_ms, proxy_fresh_pct, crawl_cycle_s)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      capturedAt,
      at(0),
      at(1),
      feedItems,
      at(3),
      at(4),
      feedsWithErrors,
      at(5),
      usable(poller)?.lagMs ?? null,
      usable(proxy)?.freshPct ?? null,
      // 0 means no healthy feeds to measure (an idle or wholly broken crawl), not
      // an instant cycle; leave it out of the trend rather than draw a plunge.
      usable(proxy)?.crawlCycleSeconds || null
    )
    .run();

  const pruned = await env.DB.prepare('DELETE FROM metrics_snapshots WHERE captured_at < ?')
    .bind(capturedAt - SNAPSHOT_RETENTION_MS)
    .run();

  log.info('metrics_snapshot', {
    capturedAt,
    users: at(0),
    feeds: at(1),
    feedsWithErrors,
    prunedRows: pruned.meta?.changes ?? 0,
  });
}

/**
 * Run one recording step. Visibility work never decides whether the cron was
 * healthy: a failed D1 write here loses a data point, and paging for that would
 * be the alert fatigue the plan warns about. The error still reaches Sentry and
 * the logs, and a D1 outage broad enough to matter fails the cleanup phases,
 * which *do* withhold the heartbeat.
 */
export async function runRecordingStep(name: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    log.error('ops_metrics_failed', { step: name, ...serializeError(error) });
    reportError(error, { tags: { source: 'cron', phase: `ops-metrics:${name}` } });
  }
}
