import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  decideLagAlert,
  diagnoseStream,
  readSystemStatus,
  writeSystemStatus,
  recordPollerStatus,
  recordProxyStats,
  recordCronRun,
  writeMetricsSnapshot,
  runRecordingStep,
  POLLER_PING_TIMEOUT_MS,
  decideFrozenAlert,
  FIREHOSE_LAG_ALERT_MS,
  FIREHOSE_LAG_REALERT_MS,
  DOCUMENT_FROZEN_MIN_AUTHORS,
  DOCUMENT_FROZEN_REALERT_MS,
  SNAPSHOT_RETENTION_MS,
  type PollerStatusValue,
  type ProxyStatsValue,
  type CronLastRunValue,
} from '../src/observability/ops-metrics';
import type { Env } from '../src/types';
import type { PollExit } from '../src/durable-objects/jetstream-poller';

// Phase 2 of the observability plan: the cron stops discarding what it learns.

const HOUR_MS = 60 * 60 * 1000;

/** A JetstreamPoller namespace whose /status answers with a fixed body. */
function envWithPollerStatus(status: Record<string, unknown>): Env {
  return {
    ...env,
    JETSTREAM_POLLER: {
      idFromName: () => 'stub-id',
      get: () => ({
        fetch: async () =>
          new Response(JSON.stringify(status), { headers: { 'Content-Type': 'application/json' } }),
      }),
    },
  } as unknown as Env;
}

const pollerStatusBody = (
  lagMs: number | null,
  documents: Record<string, unknown> = {
    processed: 5,
    errors: 0,
    capped: false,
    capStreak: 0,
    authors: 7,
    skipped: false,
  },
  documentsLagMs: number | null = 1000
) => ({
  lag: { subscriptionsMs: lagMs, documentsMs: documentsLagMs },
  lastStats: {
    subscriptions: { processed: 3, errors: 1 },
    documents,
    duration: 4200,
    lastPollAt: 1_700_000_000_000,
  },
  isRunning: true,
});

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM system_status').run();
  await env.DB.prepare('DELETE FROM metrics_snapshots').run();
  await env.DB.prepare('DELETE FROM feeds').run();
  await env.DB.prepare('DELETE FROM users').run();
});

afterEach(() => vi.restoreAllMocks());

describe('system_status storage', () => {
  it('upserts rather than duplicating a key', async () => {
    await writeSystemStatus(env as Env, 'cron_last_run', { at: 1 }, 1000);
    await writeSystemStatus(env as Env, 'cron_last_run', { at: 2 }, 2000);

    const row = await readSystemStatus<{ at: number }>(env as Env, 'cron_last_run');
    expect(row).toEqual({ value: { at: 2 }, updatedAt: 2000 });

    const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM system_status').first<{
      c: number;
    }>();
    expect(count?.c).toBe(1);
  });

  it('treats an unparseable row as absent instead of throwing mid-cron', async () => {
    await env.DB.prepare('INSERT INTO system_status (key, value, updated_at) VALUES (?, ?, ?)')
      .bind('poller_status', 'not json', 1000)
      .run();

    expect(await readSystemStatus(env as Env, 'poller_status')).toBeNull();
  });
});

describe('firehose lag alerting', () => {
  it('does not alert on unknown lag — a poller with no cursor yet is not late', () => {
    expect(decideLagAlert(null, null, 1000)).toEqual({
      alert: false,
      recovered: false,
      lagAlertAt: null,
    });
  });

  it('alerts once, then reminds only at the re-alert interval', () => {
    const high = FIREHOSE_LAG_ALERT_MS + 1;
    const now = 10_000_000;

    const first = decideLagAlert(high, null, now);
    expect(first.alert).toBe(true);
    expect(first.lagAlertAt).toBe(now);

    // A minute later the condition persists — no second event.
    const nextMinute = decideLagAlert(high, first.lagAlertAt, now + 60_000);
    expect(nextMinute.alert).toBe(false);
    expect(nextMinute.lagAlertAt).toBe(now);

    const afterInterval = decideLagAlert(high, first.lagAlertAt, now + FIREHOSE_LAG_REALERT_MS);
    expect(afterInterval.alert).toBe(true);
    expect(afterInterval.lagAlertAt).toBe(now + FIREHOSE_LAG_REALERT_MS);
  });

  it('clears the dedupe stamp on recovery so the next spike alerts immediately', () => {
    const recovered = decideLagAlert(1000, 5_000_000, 6_000_000);
    expect(recovered).toEqual({ alert: false, recovered: true, lagAlertAt: null });

    const nextSpike = decideLagAlert(FIREHOSE_LAG_ALERT_MS + 1, recovered.lagAlertAt, 6_000_001);
    expect(nextSpike.alert).toBe(true);
  });
});

// The threshold this replaced was `frozen > 0`, which made one stuck author out
// of ~300 re-announce itself every half hour for two days. An alert nobody can
// act on is an alert people learn to scroll past, which is the failure mode the
// pruning ritual in the runbook exists to prevent.
describe('document cache frozen alerting', () => {
  const now = 10_000_000;
  /** Frozen twice running, which is the precondition for any alert at all. */
  const settled = (frozen: number, active: number, at: number | null = null) =>
    decideFrozenAlert({ frozen, active }, { frozen, active }, at, now);

  it('stays quiet for a straggler or two in a healthy population', () => {
    // Each of these is a real, bounded gap in one author's list, and the
    // per-request floor re-list heals it on the next poll.
    expect(settled(1, 296).alert).toBe(false);
    expect(settled(2, 296).alert).toBe(false);
  });

  it('alerts once re-listing looks broken rather than unlucky', () => {
    expect(settled(DOCUMENT_FROZEN_MIN_AUTHORS, 296).alert).toBe(true);
  });

  it('alerts below the floor when the frozen share is large', () => {
    // A quiet environment: two of four authors frozen is systemic even though
    // an absolute count of two says nothing on its own.
    expect(settled(2, 4).alert).toBe(true);
    expect(settled(1, 100).alert).toBe(false);
  });

  it('needs two samples to agree before it fires', () => {
    // A sample taken while a legitimate re-list is in flight can read high.
    expect(
      decideFrozenAlert({ frozen: 50, active: 296 }, { frozen: 0, active: 296 }, null, now).alert
    ).toBe(false);
    expect(
      decideFrozenAlert({ frozen: 50, active: 296 }, { frozen: 50, active: 296 }, null, now).alert
    ).toBe(true);
  });

  it('measures the previous sample against the threshold, not against zero', () => {
    // The steady state this floor tolerates is a straggler or two, so a
    // previous sample of 1 is the normal case, not evidence of agreement.
    expect(
      decideFrozenAlert({ frozen: 50, active: 296 }, { frozen: 1, active: 296 }, null, now).alert
    ).toBe(false);
    // Two consecutive samples over the ratio agree even in a tiny population,
    // where the previous count is far below the absolute floor.
    expect(
      decideFrozenAlert({ frozen: 2, active: 4 }, { frozen: 2, active: 4 }, null, now).alert
    ).toBe(true);
  });

  it('reminds daily, not every five minutes, while the condition holds', () => {
    const first = settled(10, 296);
    expect(first.alert).toBe(true);
    expect(first.frozenAlertAt).toBe(now);

    const held = { frozen: 10, active: 296 };
    const fiveMinutes = decideFrozenAlert(held, held, first.frozenAlertAt, now + 5 * 60_000);
    expect(fiveMinutes.alert).toBe(false);
    expect(fiveMinutes.frozenAlertAt).toBe(now);

    // What the old 30-minute cadence would have done, and no longer does.
    const halfHour = decideFrozenAlert(held, held, first.frozenAlertAt, now + 30 * 60_000);
    expect(halfHour.alert).toBe(false);

    const nextDay = decideFrozenAlert(
      held,
      held,
      first.frozenAlertAt,
      now + DOCUMENT_FROZEN_REALERT_MS
    );
    expect(nextDay.alert).toBe(true);
  });

  it('clears the stamp on recovery so a fresh outbreak alerts immediately', () => {
    const recovered = decideFrozenAlert(
      { frozen: 0, active: 296 },
      { frozen: 10, active: 296 },
      now,
      now + 60_000
    );
    expect(recovered).toEqual({ alert: false, frozenAlertAt: null });

    expect(
      decideFrozenAlert(
        { frozen: 10, active: 296 },
        { frozen: 10, active: 296 },
        recovered.frozenAlertAt,
        now + 120_000
      ).alert
    ).toBe(true);
  });

  it('keeps the stamp while the count dips under the threshold', () => {
    // Otherwise a condition oscillating around the line re-announces itself
    // every time it crosses back over.
    const dipped = decideFrozenAlert(
      { frozen: 1, active: 296 },
      { frozen: 1, active: 296 },
      now,
      now + 60_000
    );
    expect(dipped.alert).toBe(false);
    expect(dipped.frozenAlertAt).toBe(now);

    expect(
      decideFrozenAlert(
        { frozen: 10, active: 296 },
        { frozen: 10, active: 296 },
        dipped.frozenAlertAt,
        now + 120_000
      ).alert
    ).toBe(false);
  });
});

describe('diagnoseStream', () => {
  // The lag alert's one job beyond "it's late" is to say whose fault it is.
  const NOW = 1_000_000_000;
  const fresh = NOW - 30_000;
  const d = (exit: PollExit | undefined, opened: boolean | undefined, lastPollAt = fresh) =>
    diagnoseStream({ exit, opened }, lastPollAt, NOW);

  it('reads a socket that never opened as Jetstream being unreachable', () => {
    // 2026-10-22: every cycle on prod and staging while Jetstream had no data. The
    // idle check runs from before `open`, so a silent connect idles out unopened.
    expect(d('idle', false)).toBe('unreachable');
    expect(d('socket-error', false)).toBe('unreachable');
  });

  it('separates a backlog from a dropped connection once the socket opened', () => {
    expect(d('poll-timeout', true)).toBe('behind');
    expect(d('apply-cap', true)).toBe('behind');
    expect(d('closed', true)).toBe('dropped');
    expect(d('socket-error', true)).toBe('dropped');
    expect(d('idle', true)).toBe('caught-up');
  });

  it('calls a quiet socket with delivered work still queued behind', () => {
    // The drain was slower than the replay: the socket idled out with events left.
    expect(
      diagnoseStream({ exit: 'idle', opened: true, received: 40, handled: 12 }, fresh, NOW)
    ).toBe('behind');
    expect(
      diagnoseStream({ exit: 'idle', opened: true, received: 12, handled: 12 }, fresh, NOW)
    ).toBe('caught-up');
  });

  // 2026-11-24: Jetstream delivered nothing past the cursor for 22.5h. The poller no
  // longer counts that drain as current, so the alert must not call it caught up.
  it('calls a clean drain that read nothing past the cursor silent', () => {
    expect(
      diagnoseStream(
        { exit: 'idle', opened: true, received: 1, handled: 1, emptyDrain: true },
        fresh,
        NOW
      )
    ).toBe('silent');
    expect(
      diagnoseStream(
        { exit: 'idle', opened: true, received: 40, handled: 12, emptyDrain: true },
        fresh,
        NOW
      )
    ).toBe('behind');
  });

  // 2026-12-07: an unfiltered cycle far from now reads on to the poll timeout rather
  // than stop on a quiet socket. Nothing past the cursor in the whole window is
  // still Jetstream not delivering, not a backlog draining.
  it('calls a whole window with nothing past the cursor silent', () => {
    expect(
      diagnoseStream(
        { exit: 'poll-timeout', opened: true, received: 1, handled: 1, emptyDrain: true },
        fresh,
        NOW
      )
    ).toBe('silent');
    expect(
      diagnoseStream(
        { exit: 'poll-timeout', opened: true, received: 900, handled: 300 },
        fresh,
        NOW
      )
    ).toBe('behind');
  });

  // The subscriptions stream reports the same shape: nothing past the cursor, not
  // even an identity frame, is silent whether it stopped idle or on the timeout.
  it('calls a subscriptions cycle with nothing past the cursor silent', () => {
    for (const exit of ['idle', 'poll-timeout'] as const) {
      expect(
        diagnoseStream({ exit, opened: true, processed: 0, emptyDrain: true }, fresh, NOW)
      ).toBe('silent');
    }
  });

  // A filtered drain, or an unfiltered one still far behind, goes quiet without
  // proving the stream current: that is a stream behind, not one caught up.
  it('calls a quiet drain that did not prove the stream current behind', () => {
    expect(
      diagnoseStream(
        { exit: 'idle', opened: true, received: 3, handled: 3, current: false },
        fresh,
        NOW
      )
    ).toBe('behind');
  });

  it('says stalled when the last cycle is too old to speak for now', () => {
    // A killed alarm leaves the last good cycle's stats behind; reading them as
    // current would call a dead poller "caught up".
    expect(d('idle', true, NOW - 10 * 60_000)).toBe('stalled');
  });

  it('says unknown when no socket ran', () => {
    expect(diagnoseStream(undefined, fresh, NOW)).toBe('unknown');
    expect(d(undefined, undefined)).toBe('unknown');
  });
});

describe('recordPollerStatus', () => {
  it('stores lag, last-cycle counts and alarm state', async () => {
    const value = await recordPollerStatus(envWithPollerStatus(pollerStatusBody(30_000)), 5000);

    expect(value.lagMs).toBe(30_000);
    expect(value.processed).toBe(3);
    expect(value.errors).toBe(1);
    expect(value.alarmScheduled).toBe(true);
    expect(value.lagAlertAt).toBeNull();

    const row = await readSystemStatus<PollerStatusValue>(env as Env, 'poller_status');
    expect(row?.value.lagMs).toBe(30_000);
    expect(row?.updatedAt).toBe(5000);
  });

  it('logs and reports once when lag crosses the threshold, and stays quiet the next minute', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = envWithPollerStatus(pollerStatusBody(FIREHOSE_LAG_ALERT_MS + 60_000));
    const now = 1_000_000_000;

    await recordPollerStatus(late, now);
    await recordPollerStatus(late, now + 60_000);

    const alerts = errors.mock.calls
      .map(([entry]) => entry as { event?: string })
      .filter((entry) => entry?.event === 'firehose_lag_high');
    expect(alerts).toHaveLength(1);

    const row = await readSystemStatus<PollerStatusValue>(env as Env, 'poller_status');
    expect(row?.value.lagAlertAt).toBe(now);
  });

  it('says on the alert whether Jetstream was reachable', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const body = pollerStatusBody(
      FIREHOSE_LAG_ALERT_MS + 60_000,
      {
        processed: 0,
        errors: 0,
        capped: false,
        capStreak: 0,
        authors: 7,
        skipped: false,
        exit: 'closed',
        opened: true,
      },
      FIREHOSE_LAG_ALERT_MS + 60_000
    );
    body.lastStats.subscriptions = {
      processed: 0,
      errors: 0,
      exit: 'idle',
      opened: false,
    } as typeof body.lastStats.subscriptions;
    body.lastStats.lastPollAt = 1_000_000_000 - 30_000;

    await recordPollerStatus(envWithPollerStatus(body), 1_000_000_000);

    const byEvent = new Map(
      errors.mock.calls
        .map(([entry]) => entry as { event?: string; diagnosis?: string; exit?: string })
        .map((entry) => [entry?.event, entry])
    );
    expect(byEvent.get('firehose_lag_high')).toMatchObject({
      diagnosis: 'unreachable',
      exit: 'idle',
    });
    expect(byEvent.get('documents_stream_lag_high')).toMatchObject({
      diagnosis: 'dropped',
      exit: 'closed',
    });
  });

  it('records the document stream alongside subscriptions', async () => {
    const value = await recordPollerStatus(envWithPollerStatus(pollerStatusBody(30_000)), 5000);
    expect(value.documentsLagMs).toBe(1000);
    expect(value.documentsProcessed).toBe(5);
    expect(value.documentsAuthors).toBe(7);
    expect(value.documentsCapStreak).toBe(0);
    expect(value.documentsIngestPaused).toBe(false);
  });

  it('alerts on document lag independently of the subscriptions stream', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Subscriptions healthy, documents stalled: a shared number would hide this.
    const env2 = envWithPollerStatus(
      pollerStatusBody(1000, undefined, FIREHOSE_LAG_ALERT_MS + 60_000)
    );

    await recordPollerStatus(env2, 1_000_000_000);

    const events = errors.mock.calls.map(([entry]) => (entry as { event?: string })?.event);
    expect(events).toContain('documents_stream_lag_high');
    expect(events).not.toContain('firehose_lag_high');
  });

  it('stays quiet about a deliberately paused ingest', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The kill switch is off, so lag climbs by construction. That is a state, not
    // an incident.
    const paused = envWithPollerStatus(
      pollerStatusBody(
        1000,
        { processed: 0, errors: 0, capped: false, capStreak: 0, authors: 0, skipped: true },
        FIREHOSE_LAG_ALERT_MS + 60_000
      )
    );

    const value = await recordPollerStatus(paused, 1_000_000_000);
    expect(value.documentsIngestPaused).toBe(true);
    const events = errors.mock.calls.map(([entry]) => (entry as { event?: string })?.event);
    expect(events).not.toContain('documents_stream_lag_high');
  });

  it('alerts once when the apply cap saturates for ten straight cycles', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const flooded = envWithPollerStatus(
      pollerStatusBody(1000, {
        processed: 500,
        errors: 0,
        capped: true,
        capStreak: 12,
        authors: 7,
        skipped: false,
      })
    );
    const now = 1_000_000_000;

    await recordPollerStatus(flooded, now);
    await recordPollerStatus(flooded, now + 60_000);

    const alerts = errors.mock.calls
      .map(([entry]) => entry as { event?: string })
      .filter((entry) => entry?.event === 'documents_cap_saturated');
    expect(alerts).toHaveLength(1);
  });

  it('throws when the poller cannot be reached, so the caller records the failure', async () => {
    const broken = {
      ...env,
      JETSTREAM_POLLER: {
        idFromName: () => 'stub-id',
        get: () => ({ fetch: async () => new Response('nope', { status: 500 }) }),
      },
    } as unknown as Env;

    await expect(recordPollerStatus(broken)).rejects.toThrow(/500/);
  });

  it('gives up on a poller that never answers instead of holding the cron', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const wedged = {
        ...env,
        JETSTREAM_POLLER: {
          idFromName: () => 'stub-id',
          get: () => ({ fetch: () => new Promise<Response>(() => {}) }),
        },
      } as unknown as Env;

      const result = expect(recordPollerStatus(wedged)).rejects.toThrow(
        new RegExp(`timed out after ${POLLER_PING_TIMEOUT_MS}ms`)
      );
      await vi.advanceTimersByTimeAsync(POLLER_PING_TIMEOUT_MS);
      await result;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('recordProxyStats', () => {
  it('stores cache freshness and error counts from the proxy', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          total: 200,
          fresh: 150,
          stale: 40,
          inFlight: 2,
          cacheTtlSeconds: 900,
          errors: { total: 7, inBackoff: 3, permanent: 1 },
          warm: { cycleSeconds: 480, targetCycleSeconds: 3600 },
        })
      )
    );

    const value = await recordProxyStats(
      { ...env, FEED_PROXY_URL: 'https://proxy.example', FEED_PROXY_SECRET: 'sekrit' } as Env,
      9000
    );

    expect(value.freshPct).toBe(75);
    expect(value.feedsInError).toBe(7);
    expect(value.feedsPermanentlyFailed).toBe(1);
    expect(value.crawlCycleSeconds).toBe(480);
    expect(value.crawlTargetCycleSeconds).toBe(3600);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://proxy.example/stats');
    expect((init.headers as Record<string, string>)['X-Proxy-Secret']).toBe('sekrit');

    const row = await readSystemStatus<ProxyStatsValue>(env as Env, 'proxy_stats');
    expect(row?.value.total).toBe(200);
  });

  it('keeps a single frozen author off the wire', async () => {
    // The shape that produced 93 events: one stuck author out of ~300, sampled
    // every five minutes. It is recorded, and the admin tile shows it; it is
    // not an alert.
    const proxyEnv = { ...env, FEED_PROXY_URL: 'https://proxy.example' } as Env;
    const body = () =>
      new Response(JSON.stringify({ total: 1, fresh: 1, documents: { active: 296, frozen: 1 } }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => body());
    const reported = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await recordProxyStats(proxyEnv, 1_000);
    const value = await recordProxyStats(proxyEnv, 1_000 + 5 * 60_000);

    expect(value.documentAuthorsFrozen).toBe(1);
    expect(value.documentFrozenAlertAt).toBeNull();
    expect(
      reported.mock.calls.some(
        ([entry]) => (entry as { event?: string })?.event === 'document_cache_frozen'
      )
    ).toBe(false);
  });

  it('reports an unknown fresh percentage for an empty cache rather than 0%', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ total: 0, fresh: 0, stale: 0 }))
    );

    const value = await recordProxyStats({
      ...env,
      FEED_PROXY_URL: 'https://proxy.example',
    } as Env);
    expect(value.freshPct).toBeNull();
  });
});

describe('writeMetricsSnapshot', () => {
  it('buckets to the hour so a second run replaces the point instead of duplicating it', async () => {
    const now = 3 * HOUR_MS + 12 * 60 * 1000;

    await writeMetricsSnapshot(env as Env, now);
    await writeMetricsSnapshot(env as Env, now + 20 * 60 * 1000);

    const rows = await env.DB.prepare('SELECT captured_at FROM metrics_snapshots').all<{
      captured_at: number;
    }>();
    expect(rows.results).toEqual([{ captured_at: 3 * HOUR_MS }]);
  });

  it('carries the health numbers across when they are fresh', async () => {
    const now = 100 * HOUR_MS;
    await writeSystemStatus(
      env as Env,
      'poller_status',
      { lagMs: 42_000 } as PollerStatusValue,
      now - 60_000
    );
    await writeSystemStatus(
      env as Env,
      'proxy_stats',
      { freshPct: 88.5, feedsInError: 7, crawlCycleSeconds: 480 } as ProxyStatsValue,
      now - 60_000
    );

    await writeMetricsSnapshot(env as Env, now);

    const row = await env.DB.prepare(
      'SELECT firehose_lag_ms, proxy_fresh_pct, feeds_with_errors, crawl_cycle_s FROM metrics_snapshots'
    ).first<{
      firehose_lag_ms: number;
      proxy_fresh_pct: number;
      feeds_with_errors: number;
      crawl_cycle_s: number;
    }>();
    expect(row?.firehose_lag_ms).toBe(42_000);
    expect(row?.proxy_fresh_pct).toBe(88.5);
    expect(row?.crawl_cycle_s).toBe(480);
    // Per-feed errors come from the crawler now — `feeds` has no error column.
    expect(row?.feeds_with_errors).toBe(7);
  });

  it('records null rather than a stale value nobody refreshed', async () => {
    const now = 200 * HOUR_MS;
    await writeSystemStatus(
      env as Env,
      'poller_status',
      { lagMs: 42_000 } as PollerStatusValue,
      now - 60 * 60 * 1000
    );

    await writeMetricsSnapshot(env as Env, now);

    const row = await env.DB.prepare(
      'SELECT firehose_lag_ms, feeds_with_errors, crawl_cycle_s FROM metrics_snapshots'
    ).first<{
      firehose_lag_ms: number | null;
      feeds_with_errors: number | null;
      crawl_cycle_s: number | null;
    }>();
    expect(row?.firehose_lag_ms).toBeNull();
    // No proxy row at all: unknown, not "zero feeds are erroring".
    expect(row?.feeds_with_errors).toBeNull();
    expect(row?.crawl_cycle_s).toBeNull();
  });

  it('records no crawl cycle when there were no healthy feeds to measure', async () => {
    const now = 250 * HOUR_MS;
    await writeSystemStatus(
      env as Env,
      'proxy_stats',
      { freshPct: 50, feedsInError: 3, crawlCycleSeconds: 0 } as ProxyStatsValue,
      now - 60_000
    );

    await writeMetricsSnapshot(env as Env, now);

    const row = await env.DB.prepare('SELECT crawl_cycle_s FROM metrics_snapshots').first<{
      crawl_cycle_s: number | null;
    }>();
    expect(row?.crawl_cycle_s).toBeNull();
  });

  it('counts the feeds the crawler ingests into, not the dropped feed_metadata', async () => {
    const now = 300 * HOUR_MS;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO feeds (feed_url, title, last_ingest_at) VALUES ('https://a.example/f', 'A', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO feeds (feed_url, title, last_ingest_at) VALUES ('https://b.example/f', 'B', 2)"
      ),
    ]);

    await writeMetricsSnapshot(env as Env, now);

    const row = await env.DB.prepare('SELECT feeds FROM metrics_snapshots').first<{
      feeds: number;
    }>();
    expect(row?.feeds).toBe(2);
  });

  it('counts registered users, not placeholder rows without registered_at', async () => {
    const now = 301 * HOUR_MS;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (did, handle, pds_url, registered_at) VALUES ('did:plc:reg', 'reg.test', 'https://pds.example', 1)"
      ),
      env.DB.prepare(
        "INSERT INTO users (did, handle, pds_url) VALUES ('did:plc:placeholder', 'did:plc:placeholder', '')"
      ),
    ]);

    await writeMetricsSnapshot(env as Env, now);

    const row = await env.DB.prepare('SELECT users FROM metrics_snapshots').first<{
      users: number;
    }>();
    expect(row?.users).toBe(1);
  });

  it('counts feed items once a day and carries the count between', async () => {
    const day = 24 * HOUR_MS;
    const items = async (at: number) =>
      (
        await env.DB.prepare('SELECT feed_items FROM metrics_snapshots WHERE captured_at = ?')
          .bind(at)
          .first<{ feed_items: number }>()
      )?.feed_items;
    const real = async () =>
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM feed_items').first<{ n: number }>())!.n;

    await env.DB.prepare(
      `INSERT INTO feed_items (feed_url, guid, item_json, published_at, first_seen_at, content_hash)
       VALUES ('https://count.example/feed', 'g1', '{}', 0, 0, 'h')`
    ).run();
    expect(await real()).toBeGreaterThan(0);

    // An hour with no count from the last day to carry counts.
    await writeMetricsSnapshot(env as Env, 10 * day + 3 * HOUR_MS);
    expect(await items(10 * day + 3 * HOUR_MS)).toBe(await real());

    // The day's first hour counts; later hours carry it, not a fresh count.
    await writeMetricsSnapshot(env as Env, 11 * day);
    expect(await items(11 * day)).toBe(await real());
    await env.DB.prepare('UPDATE metrics_snapshots SET feed_items = 12345').run();
    await writeMetricsSnapshot(env as Env, 11 * day + 4 * HOUR_MS);
    expect(await items(11 * day + 4 * HOUR_MS)).toBe(12345);

    // A missed first hour isn't carried past its day.
    await writeMetricsSnapshot(env as Env, 12 * day + 5 * HOUR_MS);
    expect(await items(12 * day + 5 * HOUR_MS)).toBe(await real());
  });

  it('prunes points past the retention window', async () => {
    const now = 5000 * HOUR_MS;
    const old = now - SNAPSHOT_RETENTION_MS - HOUR_MS;
    await env.DB.prepare(
      `INSERT INTO metrics_snapshots (captured_at, users, feeds, feed_items, subscriptions,
        saved_articles, feeds_with_errors, active_sessions) VALUES (?, 0, 0, 0, 0, 0, 0, 0)`
    )
      .bind(old)
      .run();

    await writeMetricsSnapshot(env as Env, now);

    const rows = await env.DB.prepare('SELECT captured_at FROM metrics_snapshots').all<{
      captured_at: number;
    }>();
    expect(rows.results.map((r) => r.captured_at)).toEqual([now]);
  });
});

describe('recordCronRun', () => {
  it('stores the run so the admin can show liveness without a monitor', async () => {
    await recordCronRun(env as Env, { cron: '* * * * *', healthy: true, durationMs: 120 }, 7000);

    const row = await readSystemStatus<CronLastRunValue>(env as Env, 'cron_last_run');
    expect(row?.value).toEqual({
      at: 7000,
      cron: '* * * * *',
      healthy: true,
      durationMs: 120,
      version: 'dev',
    });
  });
});

describe('runRecordingStep', () => {
  it('swallows a failure — losing a data point must not withhold the heartbeat', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      runRecordingStep('poller-status', async () => {
        throw new Error('D1 blip');
      })
    ).resolves.toBeUndefined();

    const logged = errors.mock.calls
      .map(([entry]) => entry as { event?: string; step?: string })
      .find((entry) => entry?.event === 'ops_metrics_failed');
    expect(logged?.step).toBe('poller-status');
  });
});
