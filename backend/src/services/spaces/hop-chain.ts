/**
 * The queue bookkeeping the private-space passes share (backfill.ts,
 * highlights-sync.ts, snapshots-sync.ts). Each pass is a chain of hops, one queue
 * message each, recorded in its own runs table keyed (user_did, token, seq); a
 * hop that finds the chain replaced does nothing.
 */

import type { Env } from '../../types';
import { enqueueJobs } from '../jobs';
import { log, serializeError } from '../../utils/logger';

/** Longest a queue message can be held back: a longer wait is several hops. */
export const MAX_QUEUE_DELAY_SECONDS = 12 * 60 * 60;

/** Wait after a failed hop, doubling per failure in a row, capped; then stop. */
const FAILED_HOP_BACKOFF_MS = 15 * 60_000;
const MAX_FAILED_HOP_BACKOFF_MS = 6 * 60 * 60_000;
const MAX_FAILED_HOPS = 12;

export type Hop = { did: string; token: string; seq: number };

export interface HopChain {
  /** Queue the chain's next hop for `at`, if the chain is still this one. */
  schedule(
    env: Env,
    hop: Hop,
    at: number,
    now: number,
    opts?: { succeeded?: boolean }
  ): Promise<void>;
  /** A hop that failed outright: try again later, or stop after too many in a row. */
  failedHop(env: Env, hop: Hop, now: number, error: unknown): Promise<void>;
}

export function hopChain(chain: {
  /** The runs table (a constant: it's put into the SQL). */
  table: 'spaces_backfill_runs' | 'spaces_highlight_runs' | 'spaces_snapshot_runs';
  /** The log event for a failed hop. */
  failedEvent: string;
  jobType: 'spaces.backfill' | 'spaces.highlights' | 'spaces.snapshots';
}): HopChain {
  const { table, failedEvent, jobType } = chain;

  async function schedule(
    env: Env,
    hop: Hop,
    at: number,
    now: number,
    { succeeded = false } = {}
  ): Promise<void> {
    const updated = await env.DB.prepare(
      `UPDATE ${table}
          SET next_run_at = ?, claimed_at = NULL,
              failures = CASE WHEN ? THEN 0 ELSE failures END,
              last_error = CASE WHEN ? THEN NULL ELSE last_error END
        WHERE user_did = ? AND token = ? AND seq = ?`
    )
      .bind(at, succeeded ? 1 : 0, succeeded ? 1 : 0, hop.did, hop.token, hop.seq)
      .run();
    if (!updated.meta.changes) return;
    const delaySeconds = Math.min(
      Math.max(0, Math.ceil((at - now) / 1000)),
      MAX_QUEUE_DELAY_SECONDS
    );
    await enqueueJobs(env, [{ type: jobType, ...hop }], { delaySeconds });
  }

  async function failedHop(env: Env, hop: Hop, now: number, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const row = await env.DB.prepare(
      `UPDATE ${table} SET failures = failures + 1, last_error = ?
        WHERE user_did = ? AND token = ? AND seq = ? RETURNING failures`
    )
      .bind(message.slice(0, 300), hop.did, hop.token, hop.seq)
      .first<{ failures: number }>();
    if (!row) return; // replaced meanwhile
    log.warn(failedEvent, { failures: row.failures, ...serializeError(error) });
    if (row.failures >= MAX_FAILED_HOPS) {
      await env.DB.prepare(
        `UPDATE ${table} SET stalled = 1, claimed_at = NULL
          WHERE user_did = ? AND token = ? AND seq = ?`
      )
        .bind(hop.did, hop.token, hop.seq)
        .run();
      return;
    }
    const wait = Math.min(
      FAILED_HOP_BACKOFF_MS * 2 ** (row.failures - 1),
      MAX_FAILED_HOP_BACKOFF_MS
    );
    await schedule(env, hop, now + wait, now);
  }

  return { schedule, failedHop };
}
