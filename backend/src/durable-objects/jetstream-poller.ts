import * as Sentry from '@sentry/cloudflare';
import type { Env } from '../types';
import { upsertSubscriptionFromFirehose } from '../services/firehose-subscription';
import {
  applySembleConnectionCommit,
  SEMBLE_CONNECTION_COLLECTION,
  type SembleConnectionRecord,
} from '../services/semble-connections';
import {
  createDocumentDrain,
  watchedDocumentAuthors,
  type DocumentCommitEvent,
} from '../services/document-store';
import { enqueueAuthorBackfills, MAX_BACKFILLS_PER_REQUEST } from '../services/jobs';
import { SUBSCRIPTION_COLLECTION as GRAPH_SUBSCRIPTION_COLLECTION } from '../services/atmosphere-subscription';
import { requestGraphScans } from '../services/atmosphere-graph-import';
import { readDocumentFlags, type DocumentFlags } from '../services/document-flags';
import { DOCUMENT_COLLECTION, READER_COLLECTION } from '../services/standard-site';
import { sentryOptions, reportError } from '../observability/sentry';
import { log, serializeError } from '../utils/logger';
import { runWithRequestContext } from '../utils/request-context';

// Jetstream event types
interface JetstreamEvent {
  did: string;
  time_us: number;
  kind: 'commit' | 'identity' | 'account';
  commit?: {
    rev: string;
    operation: 'create' | 'update' | 'delete';
    collection: string;
    rkey: string;
    // Subscription records are read field-by-field here; document and
    // reader-collection records are handed to the document store whole, which owns
    // their shapes (`DocumentRecord` / `CollectionRecord`).
    record?: {
      $type: string;
      feedUrl?: string;
      tags?: string[];
      createdAt?: string;
      title?: string;
      category?: string;
      siteUrl?: string; // The public linkblog page
    };
    cid?: string;
  };
}

interface DocumentPollStats extends SocketOutcome {
  processed: number;
  errors: number;
  /** The cycle stopped on the apply cap rather than on an empty stream. */
  capped: boolean;
  /** Consecutive capped cycles — a burst is 1–2, a flood keeps climbing. */
  capStreak: number;
  /** Authors in the connect-time `wantedDids` filter. */
  authors: number;
  /** The `documents_ingest_enabled` kill switch is off. */
  skipped: boolean;
  /**
   * Commits the socket delivered, and how many of them the drain finished before
   * the cycle closed. Whatever arrives after the close is left for the next cycle
   * by design, so the gap is only telling next to the exit: on `poll-timeout` it is
   * backlog the window couldn't reach, on `apply-cap` it is the cap doing its job.
   */
  received?: number;
  handled?: number;
  /**
   * How far the cursor moved this cycle, in stream time. A stream that is behind
   * has to cover more than the wall time between cycles to catch up; a quiet one
   * that drains idle can legitimately move 0. Negative means it moved backwards.
   */
  advancedMs?: number | null;
  /** The slowest single event the drain finished. A slow apply shows here; one that never returns stalls the cycle instead. */
  slowestHandleMs?: number;
  /**
   * An unfiltered cycle drained without a single commit past the stored cursor:
   * with the whole network's documents on the socket, that is Jetstream not
   * delivering. The lag alert's diagnosis reads this as `silent`.
   */
  emptyDrain?: boolean;
  /** The cycle proved the stream current (`documentDrainProvesCurrent`). */
  current?: boolean;
  /** The cycle read every author's documents, to move a stuck cursor (`DOCUMENTS_UNFILTERED_KEY`). */
  unfiltered?: boolean;
  /** The Jetstream instance the cycle read (see `JETSTREAM_HOSTS`). */
  host?: string;
}

/**
 * How a cycle's socket ended, for the lag alert's diagnosis. Absent when the cycle
 * never tried to connect (ingest paused, no authors, or it threw first). `opened`
 * false with any exit means it never connected: the idle check runs from before
 * `open`, so a socket that doesn't answer within ~2s exits `idle` unopened.
 */
export interface SocketOutcome {
  exit?: PollExit;
  opened?: boolean;
}

interface SubscriptionPollStats extends SocketOutcome {
  processed: number;
  errors: number;
  /** The Jetstream instance the cycle read (see `JETSTREAM_HOSTS`). */
  host?: string;
  /** Opened, and nothing arrived past the stored cursor, not even an identity frame. */
  emptyDrain?: boolean;
}

interface PollStats {
  subscriptions: SubscriptionPollStats;
  documents: DocumentPollStats;
  duration: number;
  lastPollAt: number;
}

// Constants
const POLL_TIMEOUT_MS = 8000; // 8 seconds per stream
const IDLE_TIMEOUT_MS = 2000; // 2 seconds without events = caught up
const ALARM_INTERVAL_MS = 60000; // 60 seconds between polls

/**
 * Above this many subscribed authors the DID filter is sent as an `options_update`
 * frame after `open` instead of as `wantedDids` URL params. A few hundred DIDs is
 * already several kilobytes of query string, and an over-long upgrade request is
 * rejected by the server (the proxy's own comment recorded the same hazard) — which
 * would take the whole cycle's drain down. Well under any conservative URL ceiling.
 */
export const DID_URL_PARAM_LIMIT = 150;

/** Consecutive capped cycles that mean a sustained flood rather than a burst. */
export const CAP_SATURATION_ALERT_STREAK = 10;

/**
 * Jetstream's hard cap on `wantedDids`. Reaching it means the subscribed-author
 * set has outgrown a single subscription and wants sharding across alternating
 * cycles (or collection-only operation, justified by then-current volume).
 */
export const JETSTREAM_MAX_WANTED_DIDS = 10_000;

const CAP_STREAK_KEY = 'documents_cap_streak';

/**
 * Set when the last document cycle didn't move its cursor; the next cycle then
 * subscribes without the author filter. See {@link nextDocumentCycleUnfiltered}.
 */
const DOCUMENTS_UNFILTERED_KEY = 'documents_unfiltered_next';

// Ceiling on the authors a cycle holds for back-catalogue walks (subscriptions
// mirrored in from a PDS). They are handed to the jobs queue at the end of the
// cycle, or held while the ingest kill switch is off. This is in-memory state on a
// long-lived object; past the ceiling the surplus authors are left to the cron's
// reconcile, which takes never-listed authors first.
const MAX_PENDING_BACKFILLS = 200;

// How long after an alarm *started* we still consider the poller alive without a
// scheduled alarm. `getAlarm()` returns null while the handler runs, so both
// `/start` (don't double-start) and `/status` consumers (don't cry wedged) need
// this window. Two alarm intervals: long enough to cover a slow cycle, short
// enough that a genuinely dead poller is caught within a couple of minutes.
export const ALARM_ACTIVE_WINDOW_MS = 2 * ALARM_INTERVAL_MS;

// How far past its scheduled time an alarm has to sit before `/start` stops
// believing it and re-arms. A pending alarm whose time is in the past means
// Cloudflare hasn't delivered it — either the invocation was terminated out from
// under us (an object reset skips the `finally` that would have rescheduled) or
// delivery stalled. Either way the poller is wedged and nothing else will notice:
// `getAlarm()` is non-null, so the every-minute `/start` ping used to read it as
// healthy and leave the firehose stopped until Cloudflare got around to it (a
// 16-minute stall on 2026-09-10). Two intervals of slack keeps normal scheduling
// jitter from re-arming a healthy alarm.
export const STUCK_ALARM_GRACE_MS = 2 * ALARM_INTERVAL_MS;

/** What the every-minute `/start` ping should do with the alarm state it found. */
export type StartAction = 'started' | 'rearmed' | 'scheduled' | 'recently_active';

/**
 * The `/start` verdict, kept pure so the cases that matter can be tested without
 * a Durable Object. Three of the four states were already here; `rearmed` is the
 * one that was missing, and its absence is what let a stalled alarm sit for 16
 * minutes on 2026-09-10 while the cron pinged past it every minute reading
 * `scheduled`.
 */
export function decideStartAction(
  alarmTime: number | null,
  lastAlarmStart: number | null | undefined,
  now: number
): StartAction {
  const recentlyActive =
    typeof lastAlarmStart === 'number' && now - lastAlarmStart < ALARM_ACTIVE_WINDOW_MS;

  // Nothing scheduled and nothing running: the original cold-start case.
  if (alarmTime === null) return recentlyActive ? 'recently_active' : 'started';

  // A scheduled alarm is evidence of life only while its time is still ahead of
  // us, or a handler is plausibly mid-flight holding it. Past that, Cloudflare has
  // not delivered it and nothing but this ping will.
  if (now - alarmTime > STUCK_ALARM_GRACE_MS && !recentlyActive) return 'rearmed';

  return 'scheduled';
}

// Two streams: `app.skyreader.feed.subscription`, and the standard.site document
// pair (`site.standard.document` + its `app.standard-reader.collection` sidecar),
// which lived here before it moved to the proxy and has now come back. Everything
// stayed keyed by stream name for exactly this return.
type StreamName = 'subscriptions' | 'documents';

/**
 * Why a poll cycle stopped reading. Only `idle` means "Jetstream had nothing left";
 * `apply-cap` means we deliberately stopped early and carried the cursor.
 */
export type PollExit = 'idle' | 'poll-timeout' | 'closed' | 'socket-error' | 'apply-cap';

const CURSOR_KEY = {
  subscriptions: 'cursor_subscriptions',
  documents: 'cursor_documents',
} as const;

// The document events already finished at `cursor_documents` (see
// `DocumentDrain.doneAtCursor`), stored with the cursor they belong to so a stale
// list can never skip events at some other timestamp.
const DOCUMENTS_DONE_KEY = 'cursor_documents_done';

// When each stream was last *confirmed current* — a cycle that opened the socket,
// read up to near now, and then went IDLE_TIMEOUT_MS without a commit, which is
// Jetstream saying it has nothing more for us.
const CAUGHT_UP_KEY = {
  subscriptions: 'caughtup_subscriptions',
  documents: 'caughtup_documents',
} as const;

/**
 * How far behind the stream is, in ms: time since the most recent evidence that it
 * was current.
 *
 * There are two independent pieces of such evidence, and the essential thing about
 * both is that they are **one-sided**. Each can prove we were current at a moment;
 * neither can prove we weren't.
 *
 *   - A drain. A cycle that connected and then went IDLE_TIMEOUT_MS without a
 *     commit is Jetstream saying it has nothing more for us.
 *   - A fresh cursor. Cursors are microsecond timestamps of received events, so a
 *     recent one means we were reading the live edge of the stream.
 *
 * Using either one alone produces a false alarm on the traffic pattern it can't
 * see. Cursor age alone reports how busy the collection is: staging showed a 36h
 * "lag" against a poller doing a clean 3s cycle every minute, because nobody
 * anywhere had written an `app.skyreader.feed.subscription` record in 36h. Drains
 * alone report how bursty it is: a collection busy enough that no 2-second gap
 * ever falls inside the 8-second poll window exits on POLL_TIMEOUT_MS every cycle
 * while being perfectly caught up.
 *
 * So take the minimum — the most recent proof of currency from either source. A
 * stream that is genuinely behind has neither: it is draining a backlog, so its
 * cursor sits at the old events it's working through, and its cycles end on the
 * poll timeout rather than idle. Same when Jetstream is unreachable: no events, no
 * drains, both numbers climb together and the alert fires. Null means "unknown",
 * not "zero" — decideLagAlert deliberately never pages on it.
 */
export function streamLagMs(
  caughtUpAt: number | null | undefined,
  cursor: string | null | undefined,
  now: number
): number | null {
  const sinceDrain =
    typeof caughtUpAt === 'number' && Number.isFinite(caughtUpAt) && caughtUpAt > 0
      ? Math.max(0, now - caughtUpAt)
      : null;

  const cursorUs = cursor ? Number(cursor) : NaN;
  const sinceEvent =
    Number.isFinite(cursorUs) && cursorUs > 0
      ? Math.max(0, now - Math.round(cursorUs / 1000))
      : null;

  if (sinceDrain === null) return sinceEvent;
  if (sinceEvent === null) return sinceDrain;
  return Math.min(sinceDrain, sinceEvent);
}

/**
 * How far a cycle moved the cursor, in ms of stream time. Null when either end is
 * missing (a first cycle has no starting cursor to measure from).
 */
export function cursorAdvanceMs(
  before: string | null | undefined,
  after: string | null | undefined
): number | null {
  const from = before ? Number(before) : NaN;
  const to = after ? Number(after) : NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) return null;
  return Math.round((to - from) / 1000);
}

/**
 * How recent an unfiltered cycle's cursor must be for its drain to prove the stream
 * current. The whole network writes about ten documents a minute, so a cursor at
 * the live edge is seconds to a minute or two old.
 */
export const DOCUMENT_FRESH_CURSOR_MS = 5 * 60_000;

/**
 * Whether a finished document cycle proves the stream current, i.e. may reset the
 * lag clock (`markCaughtUp`), and so whether the next cycle may use the author
 * filter again (see {@link nextDocumentCycleUnfiltered}).
 *
 * Only an unfiltered cycle can. With a DID filter (URL params or an
 * `options_update` frame) Jetstream sends nothing while it scans the firehose for
 * the next watched author's commit, so a quiet socket says nothing about where the
 * stream is: from a cursor hours back the scan outlasts the 2s idle check (on
 * 2026-12-06 it took ~9s to get through 80 minutes of firehose), and a filtered
 * cycle ends quiet whether it is current or 11 hours behind. That was the stall on
 * 11-19 (2.2h), 11-24 (22.5h) and 12-06 (11h+), first read as Jetstream not
 * delivering.
 *
 * An unfiltered cycle proves it with a clean drain (opened, went idle, handled
 * everything it received) that left the cursor near now. The cursor check is what
 * a quiet socket can't give: a replay that pauses mid-backlog also ends idle.
 */
export function documentDrainProvesCurrent(cycle: {
  opened: boolean;
  exit: PollExit;
  received: number;
  handled: number;
  /** The cycle had no DID filter (see {@link nextDocumentCycleUnfiltered}). */
  unfiltered: boolean;
  /** The drain's cursor at close, in µs (`time_us` of the last finished event). */
  cursor: string | undefined;
  now: number;
}): boolean {
  if (!cycle.unfiltered) return false;
  if (!cycle.opened || cycle.exit !== 'idle' || cycle.handled < cycle.received) return false;
  const cursorUs = cycle.cursor ? Number(cycle.cursor) : NaN;
  if (!Number.isFinite(cursorUs)) return false;
  return cycle.now - cursorUs / 1000 <= DOCUMENT_FRESH_CURSOR_MS;
}

/**
 * Whether a document socket that has gone quiet for {@link IDLE_TIMEOUT_MS} may stop
 * reading: whether this is the end of the stream or a pause in the middle of a replay.
 *
 * A filtered socket can't tell the two apart (see {@link documentDrainProvesCurrent}),
 * so it stops as before. An unfiltered one can: every account's identity and account
 * frames ride it too, about 25 a second, so the newest frame's time says where the
 * replay is. Stopping is only worth it where the drain could prove the stream current;
 * anywhere further back the quiet is Jetstream pausing mid-replay, and the cycle keeps
 * reading until the poll window ends.
 *
 * On 2026-12-07 jetstream2.us-east recorded nothing from about 16:22:10 to 16:24 UTC,
 * and replaying across that hole stalls for about 2s. A cursor parked just before it
 * replayed one event, went quiet past the idle check, and stopped with the cursor where
 * it began, every cycle, for 8 hours in both environments.
 */
export function documentIdleMayEnd(cycle: {
  unfiltered: boolean;
  /** `time_us` of the newest frame of any kind, else the cycle's starting cursor. */
  positionUs: number | undefined;
  now: number;
}): boolean {
  if (!cycle.unfiltered) return true;
  return replayNearNow(cycle.positionUs, cycle.now);
}

/**
 * Whether a socket that carries every account's identity and account frames (an
 * unfiltered document socket, or the subscriptions socket, which filters only by
 * collection) has read up to near now: its newest frame, else its starting cursor,
 * is within {@link DOCUMENT_FRESH_CURSOR_MS}. No position at all is a fresh start
 * at the live edge.
 */
export function replayNearNow(positionUs: number | undefined, now: number): boolean {
  if (positionUs === undefined) return true;
  return now - positionUs / 1000 <= DOCUMENT_FRESH_CURSOR_MS;
}

/**
 * Whether the next document cycle should subscribe without the author filter:
 * whenever the last one didn't prove the stream current.
 *
 * The cursor only moves when a commit arrives, so a filtered cycle replaying a long
 * quiet stretch ends with it where it started, and the next filtered cycle replays
 * the same stretch. An unfiltered cycle reads every author's documents, so its
 * cursor walks through the stretch; the per-event `allowed` check still keeps every
 * write to watched authors, and a skipped event costs no queries. Once one is
 * current the filter comes back, so in steady state the two alternate, and a
 * watched author's post waits at most about one cycle either way.
 */
export function nextDocumentCycleUnfiltered(cycle: { provedCurrent: boolean }): boolean {
  return !cycle.provedCurrent;
}

/**
 * Whether a commit lies past the stored cursor. Strictly after: Jetstream replays
 * the cursor inclusively, so the event *at* it arrives every cycle, stalled or not.
 */
export function isPastCursor(cursor: string | undefined, timeUs: number | undefined): boolean {
  if (!cursor) return true;
  return typeof timeUs === 'number' && timeUs > Number(cursor);
}

/**
 * The Jetstream instances the poller's streams read, in the order each tries them.
 * The two regions keep separate records, so a hole in one is usually not in the
 * other: on 2026-12-07 both us-east instances had nothing from 16:22:10 to 16:24:46
 * UTC, and both us-west ones replayed it straight through.
 */
export const JETSTREAM_HOSTS = [
  'jetstream2.us-east.bsky.network',
  'jetstream1.us-west.bsky.network',
  'jetstream1.us-east.bsky.network',
  'jetstream2.us-west.bsky.network',
] as const;

/**
 * How far to step a cursor back when moving it to another instance. Each instance
 * stamps `time_us` when it receives an event, so the same commit's time differs
 * between them (by up to ~0.7s across regions, measured 2026-12-08). Replaying a few
 * seconds twice costs nothing; applying an event is idempotent.
 */
export const JETSTREAM_SWITCH_REWIND_US = 5_000_000;

/**
 * Whether a document cycle stalled: Jetstream stopped delivering partway through a
 * replay, far from now, so the cursor ended where it started with nothing left
 * undone on our side. The next cycle then reads from the next instance in
 * {@link JETSTREAM_HOSTS}.
 *
 * Only an unfiltered cycle can tell (its newest frame says where the replay is; see
 * {@link documentIdleMayEnd}). A capped cycle, one with delivered work still queued,
 * or one that never connected stopped for its own reasons.
 */
export function documentCycleStalled(cycle: {
  unfiltered: boolean;
  opened: boolean;
  exit: PollExit;
  capped: boolean;
  received: number;
  handled: number;
  /** The cursor the cycle started from. */
  startCursor: string | undefined;
  /** The drain's cursor at close. */
  endCursor: string | undefined;
  /** `time_us` of the newest frame of any kind, else the starting cursor. */
  positionUs: number | undefined;
  now: number;
}): boolean {
  if (!cycle.unfiltered || !cycle.opened || cycle.capped) return false;
  if (cycle.exit !== 'idle' && cycle.exit !== 'poll-timeout') return false;
  if (cycle.handled < cycle.received) return false;
  if (!cycle.startCursor || cycle.endCursor !== cycle.startCursor) return false;
  return !documentIdleMayEnd({
    unfiltered: true,
    positionUs: cycle.positionUs,
    now: cycle.now,
  });
}

/**
 * Whether the instance a document cycle read failed it outright: the socket never
 * opened, or closed or errored, with the cursor no further on. The next cycle then
 * tries the next instance too, so a fallback that dies doesn't hold the stream.
 */
export function jetstreamHostFailed(cycle: {
  opened: boolean;
  exit: PollExit;
  startCursor: string | undefined;
  endCursor: string | undefined;
}): boolean {
  if (cycle.endCursor !== cycle.startCursor) return false;
  return !cycle.opened || cycle.exit === 'closed' || cycle.exit === 'socket-error';
}

/**
 * Whether a subscriptions cycle stalled: Jetstream stopped partway through a replay,
 * far from now, with nothing past the starting cursor (its cursor follows every
 * frame, identity and account ones included, so "unmoved" means nothing arrived).
 * The next cycle then reads from the next instance in {@link JETSTREAM_HOSTS}.
 *
 * Its idle check stopped on any 2s without a commit and then marked the stream
 * current, so a cursor parked before a hole in an instance's record (like the
 * 2026-12-07 one) would have sat there with the lag clock reset every cycle.
 */
export function subscriptionCycleStalled(cycle: {
  opened: boolean;
  exit: PollExit;
  startCursor: string | undefined;
  endCursor: string | undefined;
  now: number;
}): boolean {
  if (!cycle.opened) return false;
  if (cycle.exit !== 'idle' && cycle.exit !== 'poll-timeout') return false;
  if (!cycle.startCursor || cycle.endCursor !== cycle.startCursor) return false;
  return !replayNearNow(Number(cycle.startCursor), cycle.now);
}

/**
 * Where a stream reads next, after a cycle that may have to leave its instance:
 * the next host and a cursor 5s back when it does, rewound only once across a run
 * of switches (`switchedCursor` is the cursor the last switch left), so they can't
 * walk the cursor backwards.
 */
export function nextJetstreamHost(state: {
  switchHost: boolean;
  hostIndex: number;
  cursor: string | undefined;
  switchedCursor: string | null | undefined;
}): { hostIndex: number; cursor: string | undefined } {
  if (!state.switchHost) return { hostIndex: state.hostIndex, cursor: state.cursor };
  const hostIndex = (state.hostIndex + 1) % JETSTREAM_HOSTS.length;
  const cursor =
    state.cursor && state.cursor !== state.switchedCursor
      ? rewindCursor(state.cursor, JETSTREAM_SWITCH_REWIND_US)
      : state.cursor;
  return { hostIndex, cursor };
}

/** A cursor stepped back by `us`, for reading it on another instance. */
export function rewindCursor(cursor: string, us: number): string {
  const n = Number(cursor);
  return Number.isFinite(n) ? String(Math.max(0, n - us)) : cursor;
}

/** Index into {@link JETSTREAM_HOSTS} of the instance the document stream reads. */
const DOCUMENTS_HOST_KEY = 'documents_host';

/**
 * The cursor the last switch of instance left behind (already rewound). A cycle that
 * starts there and switches again keeps it rather than stepping back another 5s, so
 * a run of switches can't walk the cursor backwards.
 */
const DOCUMENTS_SWITCHED_CURSOR_KEY = 'documents_switched_cursor';

/** The subscriptions stream's own instance and last switch (see `nextJetstreamHost`). */
const SUBSCRIPTIONS_HOST_KEY = 'subscriptions_host';
const SUBSCRIPTIONS_SWITCHED_CURSOR_KEY = 'subscriptions_switched_cursor';

/**
 * The document stream's connect-time subscription: both document collections, the
 * cursor, and the subscribed-author DID filter when it is small enough to ride the
 * URL.
 *
 * The filter is nearly free here, and that is the whole reason documents belong in
 * this DO rather than in a persistent socket. A long-lived connection has to *mutate*
 * its filter in place as subscriptions come and go — the machinery that cost the
 * proxy hundreds of lines of `options_update` reconciliation. This socket is torn
 * down and rebuilt every cycle, so the filter is just connect-time state read from
 * D1: at most one alarm interval stale, by construction, with no reconcile loop.
 *
 * Returns `viaFrame: true` when the set is too large for the URL, in which case the
 * caller sends one `options_update` frame on `open` instead (see `pollDocumentsStream`).
 */
export function buildDocumentSubscribeUrl(
  dids: string[],
  cursor?: string,
  options: { unfiltered?: boolean; host?: string } = {}
): { url: string; viaFrame: boolean } {
  const wsUrl = new URL(`wss://${options.host ?? JETSTREAM_HOSTS[0]}/subscribe`);
  wsUrl.searchParams.append('wantedCollections', DOCUMENT_COLLECTION);
  wsUrl.searchParams.append('wantedCollections', READER_COLLECTION);
  if (cursor) wsUrl.searchParams.set('cursor', cursor);
  if (options.unfiltered) return { url: wsUrl.toString(), viaFrame: false };

  const viaFrame = dids.length > DID_URL_PARAM_LIMIT;
  if (!viaFrame) {
    for (const did of dids) wsUrl.searchParams.append('wantedDids', did);
  }
  return { url: wsUrl.toString(), viaFrame };
}

class JetstreamPollerBase implements DurableObject {
  private state: DurableObjectState;
  private env: Env;

  /**
   * Authors whose documents this cycle's subscription events asked for. A
   * subscription created on another device arrives here rather than through the
   * API, so this is the fourth path that has to pull a back catalogue — but a
   * `listRecords` walk must not happen inside the drain, where it would stall the
   * socket, so the DIDs are collected and worked after both streams are closed.
   */
  private pendingDocumentBackfills = new Set<string>();

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/start') {
      // Ensure polling is running
      // Check both scheduled alarm AND recent activity to avoid race conditions
      // (getAlarm() returns null while an alarm is currently running)
      const [alarmTime, lastAlarmStart] = await Promise.all([
        this.state.storage.getAlarm(),
        this.state.storage.get<number>('last_alarm_start'),
      ]);

      const now = Date.now();
      const action = decideStartAction(alarmTime, lastAlarmStart, now);

      if (action === 'started' || action === 'rearmed') {
        // setAlarm overwrites any pending alarm, so the same call both cold-starts
        // a fresh object and replaces one Cloudflare never delivered.
        await this.state.storage.setAlarm(now + 100);
      }

      if (action === 'rearmed') {
        // The cycle that stalled left no trace of its own: it died before the
        // `finally` in runPollCycle, and an object reset raises nothing our
        // try/catch can see. This is the only place that knows it happened, so
        // say so — a silent wedge is what made the 2026-09-10 stall an uptime
        // page with no matching Sentry event to explain it.
        const overdueMs = now - (alarmTime ?? now);
        log.error('jetstream_alarm_stuck', {
          overdueMs,
          alarmTime,
          lastAlarmStart: lastAlarmStart ?? null,
        });
        reportError(
          new Error(`JetstreamPoller alarm overdue by ${Math.round(overdueMs / 1000)}s; re-armed`),
          { tags: { source: 'jetstream-poller', phase: 'alarm-stuck' } }
        );
        return new Response(JSON.stringify({ status: action, overdueMs, alarmTime }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(
        JSON.stringify({
          status: action,
          nextPoll: alarmTime,
          lastAlarmStart: lastAlarmStart ?? null,
        }),
        {
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    if (url.pathname === '/status') {
      const [
        subscriptionsCursor,
        documentsCursor,
        lastStats,
        alarmTime,
        lastAlarmStart,
        lastAlarmEnd,
        subscriptionsLagMs,
        documentsLagMs,
      ] = await Promise.all([
        this.state.storage.get<string>('cursor_subscriptions'),
        this.state.storage.get<string>('cursor_documents'),
        this.state.storage.get<PollStats>('last_stats'),
        this.state.storage.getAlarm(),
        this.state.storage.get<number>('last_alarm_start'),
        this.state.storage.get<number>('last_alarm_end'),
        this.streamLag('subscriptions'),
        this.streamLag('documents'),
      ]);

      return new Response(
        JSON.stringify({
          cursors: {
            subscriptions: subscriptionsCursor,
            documents: documentsCursor,
          },
          // Lag is derived here rather than by each caller: knowing what "behind"
          // means for a filtered Jetstream stream (see `streamLagMs`) should live
          // in exactly one place. Null means "unknown", not "zero lag".
          lag: {
            subscriptionsMs: subscriptionsLagMs,
            documentsMs: documentsLagMs,
          },
          lastStats,
          nextPoll: alarmTime,
          // `getAlarm()` returns null *while the alarm handler is running*, and a
          // poll cycle occupies a real fraction of every minute (2–8s). A caller
          // that reads `isRunning` alone would see false during that window and
          // conclude the firehose is dead — so surface `lastAlarmStart` too and let
          // it apply the same recency rule /start uses (see above). Callers:
          // routes/health.ts.
          isRunning: !!alarmTime,
          lastAlarmStart: lastAlarmStart ?? null,
          // Paired with `lastAlarmStart`, this is what separates "mid-cycle" from
          // "the cycle that started here never finished". An end older than the
          // start means the alarm handler was terminated before its `finally` —
          // the shape of the 2026-09-10 wedge.
          lastAlarmEnd: lastAlarmEnd ?? null,
        }),
        {
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    return new Response('Not found', { status: 404 });
  }

  async alarm(): Promise<void> {
    // Every line and every Sentry event from this poll cycle shares one id, so a
    // bad cycle can be read end to end from a single filter.
    return runWithRequestContext({ requestId: crypto.randomUUID(), route: 'jetstream-poll' }, () =>
      this.runPollCycle()
    );
  }

  private async runPollCycle(): Promise<void> {
    // Record when this alarm started to prevent race conditions with /start
    // (cron calls /start every minute, but getAlarm() returns null while running)
    await this.state.storage.put('last_alarm_start', Date.now());

    // Top-level try-catch to ensure we NEVER crash the alarm handler
    // The finally block ensures we always schedule the next alarm
    try {
      const startTime = Date.now();
      log.info('jetstream_poll_start');

      const stats: PollStats = {
        subscriptions: { processed: 0, errors: 0 },
        documents: {
          processed: 0,
          errors: 0,
          capped: false,
          capStreak: 0,
          authors: 0,
          skipped: false,
        },
        duration: 0,
        lastPollAt: startTime,
      };

      // One read for the whole cycle: the document stream and the back-catalogue
      // walks below are both "the poller writing documents", and the kill switch
      // has to mean the same thing to both of them.
      const flags = await readDocumentFlags(this.env);

      try {
        // Subscriptions (app.skyreader.feed.subscription) - global watch, filter by sync-enabled
        const subscriptionsResult = await this.pollSubscriptionsStream();
        stats.subscriptions = subscriptionsResult;
      } catch (error) {
        log.error('jetstream_poll_failed', { ...serializeError(error) });
        reportError(error, { tags: { source: 'jetstream-poller', phase: 'poll-cycle' } });
      }

      // Documents (site.standard.document + its reader-collection sidecar). Its own
      // try/catch: a failing document drain must not cost the subscriptions stream
      // its cycle, which is the same isolation the ingest kill switch gives an
      // operator during a flood.
      try {
        stats.documents = await this.pollDocumentsStream(flags);
      } catch (error) {
        log.error('jetstream_documents_poll_failed', { ...serializeError(error) });
        reportError(error, { tags: { source: 'jetstream-poller', phase: 'documents' } });
      }

      // Back catalogues for subscriptions this cycle mirrored in from a PDS.
      try {
        await this.queuePendingBackfills(flags);
      } catch (error) {
        log.error('jetstream_documents_backfill_failed', { ...serializeError(error) });
      }

      stats.duration = Date.now() - startTime;

      // Save stats (best effort)
      try {
        await this.state.storage.put('last_stats', stats);
      } catch (error) {
        console.error('[JetstreamPoller] Error saving stats:', error);
      }

      // Time since the stream last showed evidence of being current. Logging it
      // every cycle turns "the firehose is stalled" from something you notice when
      // subscriptions stop syncing into a number with a history.
      const [subscriptionsLagMs, documentsLagMs] = await Promise.all([
        this.streamLag('subscriptions'),
        this.streamLag('documents'),
      ]);

      log.info('jetstream_poll', {
        subscriptionsProcessed: stats.subscriptions.processed,
        subscriptionsErrors: stats.subscriptions.errors,
        subscriptionsLagMs,
        documentsProcessed: stats.documents.processed,
        documentsErrors: stats.documents.errors,
        documentsCapped: stats.documents.capped,
        documentsCapStreak: stats.documents.capStreak,
        documentsAuthors: stats.documents.authors,
        documentsLagMs,
        // Why each socket stopped. A lag alert is only actionable once you know
        // whether we were reading a backlog or never got a connection at all.
        subscriptionsExit: stats.subscriptions.exit ?? null,
        subscriptionsOpened: stats.subscriptions.opened ?? null,
        subscriptionsHost: stats.subscriptions.host ?? null,
        documentsExit: stats.documents.exit ?? null,
        documentsOpened: stats.documents.opened ?? null,
        documentsReceived: stats.documents.received ?? null,
        documentsUnfiltered: stats.documents.unfiltered ?? null,
        documentsHost: stats.documents.host ?? null,
        documentsHandled: stats.documents.handled ?? null,
        documentsAdvancedMs: stats.documents.advancedMs ?? null,
        documentsSlowestHandleMs: stats.documents.slowestHandleMs ?? null,
        durationMs: stats.duration,
      });
    } catch (error) {
      // Catch-all for any unexpected errors
      log.error('jetstream_alarm_failed', { ...serializeError(error) });
      reportError(error, { tags: { source: 'jetstream-poller', phase: 'alarm' } });
    } finally {
      // ALWAYS schedule next poll - this runs even if an error occurred above
      try {
        await this.state.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
      } catch (error) {
        // The firehose stops here until the next cron /start ping revives it, so
        // this one is worth a page rather than a log line.
        console.error('[JetstreamPoller] CRITICAL: Error scheduling next alarm:', error);
        reportError(error, { tags: { source: 'jetstream-poller', phase: 'alarm-scheduling' } });
      }

      // `last_alarm_end` is the completion half of `last_alarm_start`: with only
      // the start, "a cycle is running right now" and "a cycle started and was
      // killed before it could reschedule" are the same two numbers. Purely
      // diagnostic, and in its own try after the reschedule so it can never be
      // what costs the firehose its next cycle.
      try {
        await this.state.storage.put('last_alarm_end', Date.now());
      } catch (error) {
        log.error('jetstream_alarm_end_write_failed', { ...serializeError(error) });
      }
    }
  }

  /**
   * Queue back-catalogue walks for the authors this cycle's mirrored subscriptions
   * introduced. Each runs as its own job (services/jobs.ts), outside the alarm, and
   * skips an author listed recently, so a burst of mirrors for a popular linkblog is
   * still one walk.
   */
  private async queuePendingBackfills(flags: DocumentFlags): Promise<void> {
    if (this.pendingDocumentBackfills.size === 0) return;
    // A backfill writes documents, so the ingest kill switch holds them too:
    // otherwise "pause writes" would still let the subscriptions stream, which keeps
    // running, start walks. The authors are kept, not dropped, so flipping the
    // switch back resumes them.
    if (!flags.ingestEnabled) return;
    // One request's worth at a time; the rest, and a send that failed, wait for the
    // next cycle.
    const dids = [...this.pendingDocumentBackfills].slice(0, MAX_BACKFILLS_PER_REQUEST);
    if (await enqueueAuthorBackfills(this.env, dids)) {
      for (const did of dids) this.pendingDocumentBackfills.delete(did);
    }
  }

  /**
   * How far behind a stream is, in ms. See `streamLagMs` for why this is measured
   * from the last confirmed drain rather than from the cursor.
   */
  private async streamLag(stream: StreamName): Promise<number | null> {
    try {
      const [caughtUpAt, cursor] = await Promise.all([
        this.state.storage.get<number>(CAUGHT_UP_KEY[stream]),
        this.state.storage.get<string>(CURSOR_KEY[stream]),
      ]);
      return streamLagMs(caughtUpAt, cursor, Date.now());
    } catch {
      return null;
    }
  }

  /**
   * Record that a stream is current as of now. Best effort: losing this write
   * costs one cycle's worth of freshness in a metric, and must never take down a
   * poll cycle that otherwise succeeded.
   */
  private async markCaughtUp(stream: StreamName): Promise<void> {
    try {
      await this.state.storage.put(CAUGHT_UP_KEY[stream], Date.now());
    } catch (error) {
      console.error(`[JetstreamPoller] Error recording ${stream} caught-up time:`, error);
    }
  }

  // --- Subscriptions Stream ---
  // Watches globally (all app.skyreader.feed.subscription events) but only
  // processes events for users who have sync enabled in Skyreader
  private async pollSubscriptionsStream(): Promise<SubscriptionPollStats> {
    // Fetch sync-enabled DIDs upfront to check before inserting
    const syncEnabledDids = await this.getSyncEnabledDidsSet();
    // standard.site follows are imported for every reader, sync or not.
    const readerDids = await this.getReaderDidsSet();

    const cursor = await this.state.storage.get<string>('cursor_subscriptions');
    const hostIndex =
      ((await this.state.storage.get<number>(SUBSCRIPTIONS_HOST_KEY)) ?? 0) %
      JETSTREAM_HOSTS.length;
    const host = JETSTREAM_HOSTS[hostIndex] ?? JETSTREAM_HOSTS[0];
    const switchedCursor = await this.state.storage.get<string | null>(
      SUBSCRIPTIONS_SWITCHED_CURSOR_KEY
    );

    const wsUrl = new URL(`wss://${host}/subscribe`);
    wsUrl.searchParams.append('wantedCollections', 'app.skyreader.feed.subscription');
    // Semble connections ride this stream: network-wide and collection-filtered
    // like subscriptions, and low-volume. Kept only when an end is someone's save.
    wsUrl.searchParams.append('wantedCollections', SEMBLE_CONNECTION_COLLECTION);
    // standard.site follows made in any app (Leaflet and the like), imported as
    // subscriptions (services/atmosphere-graph-import.ts). Network-wide and
    // low-volume, like the two above; only readers' commits are applied.
    wsUrl.searchParams.append('wantedCollections', GRAPH_SUBSCRIPTION_COLLECTION);

    let lastCursor: string;
    // The cursor a fresh start begins from (now), so a first cycle that can't reach
    // its instance still counts as one that failed (`jetstreamHostFailed`).
    let startCursor = cursor;
    if (cursor) {
      wsUrl.searchParams.set('cursor', cursor);
      lastCursor = cursor;
    } else {
      lastCursor = (Date.now() * 1000).toString();
      startCursor = lastCursor;
    }

    return new Promise((resolve) => {
      let processed = 0;
      let errors = 0;
      let lastEventTime = Date.now();
      let cleanedUp = false;
      let opened = false;

      // A failed cleanup still has to settle the promise: left pending, the alarm
      // handler never reaches the `finally` that schedules the next cycle.
      const cleanupWithCatch = (exit: PollExit) =>
        cleanup(exit).catch((e) => {
          console.error('[JetstreamPoller] subscriptions cleanup error:', e);
          resolve({ processed, errors, exit, opened, host });
        });
      // Connection writes apply one at a time, in stream order: a create and a
      // delete of the same edge in one burst must not land the wrong way round.
      let connectionQueue: Promise<unknown> = Promise.resolve();
      // Readers whose standard.site follows changed this cycle.
      const graphChangedDids = new Set<string>();

      const pollTimeout = setTimeout(() => cleanupWithCatch('poll-timeout'), POLL_TIMEOUT_MS);
      const idleCheck = setInterval(() => {
        if (Date.now() - lastEventTime <= IDLE_TIMEOUT_MS) return;
        // Every account's identity and account frames ride this socket, so its
        // cursor says where the replay is. Far from now, 2s of quiet is Jetstream
        // pausing mid-replay (crossing a hole in its record), not the end of the
        // stream: read on to the poll timeout. Before `open` there is no position,
        // and a socket that never answers should still stop here.
        if (opened && !replayNearNow(Number(lastCursor), Date.now())) return;
        cleanupWithCatch('idle');
      }, 500);

      let ws: WebSocket | null = null;

      const cleanup = async (exit: PollExit) => {
        if (cleanedUp) return;
        cleanedUp = true;

        clearTimeout(pollTimeout);
        clearInterval(idleCheck);

        if (ws) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
          ws = null;
        }

        // Settle the writes already handed out before the cursor moves past them.
        await connectionQueue;
        // A lost request is caught by the weekly rescan, so it never holds the cursor.
        await requestGraphScans(this.env, graphChangedDids).catch((error) => {
          console.error('[JetstreamPoller] Error queueing graph scans:', error);
        });
        // Jetstream stopped partway through a replay, or couldn't be reached: read
        // the next cycle from another instance, a few seconds back.
        const stalled = subscriptionCycleStalled({
          opened,
          exit,
          startCursor: cursor,
          endCursor: lastCursor,
          now: Date.now(),
        });
        const switchHost =
          stalled || jetstreamHostFailed({ opened, exit, startCursor, endCursor: lastCursor });
        const next = nextJetstreamHost({
          switchHost,
          hostIndex,
          cursor: lastCursor,
          switchedCursor,
        });
        if (switchHost) {
          log.warn('subscriptions_jetstream_switched', {
            from: host,
            to: JETSTREAM_HOSTS[next.hostIndex],
            reason: stalled ? 'stalled' : 'unreachable',
            exit,
          });
        }
        await this.state.storage.put({
          cursor_subscriptions: next.cursor ?? lastCursor,
          [SUBSCRIPTIONS_HOST_KEY]: next.hostIndex,
          [SUBSCRIPTIONS_SWITCHED_CURSOR_KEY]: switchHost ? (next.cursor ?? null) : null,
        });
        // `opened` matters as much as the exit reason: the idle check starts
        // running before the socket connects, so a Jetstream that never answers
        // would otherwise idle out and be recorded as "caught up". Once open, the
        // idle check only stops near now, so an idle exit is a real drain, unless
        // nothing at all arrived: identity frames come about 25 a second, so that is
        // Jetstream not delivering (`silent`), and the lag clock should run.
        const emptyDrain = opened && !!cursor && lastCursor === cursor;
        if (opened && exit === 'idle' && !emptyDrain) await this.markCaughtUp('subscriptions');
        resolve({ processed, errors, exit, opened, host, emptyDrain });
      };

      try {
        ws = new WebSocket(wsUrl.toString());

        ws.addEventListener('open', () => {
          opened = true;
          lastEventTime = Date.now();
        });

        ws.addEventListener('message', async (event) => {
          try {
            const data = JSON.parse(event.data as string) as JetstreamEvent;

            if (data.kind === 'commit') {
              lastEventTime = Date.now();
            }

            if (data.time_us) {
              lastCursor = data.time_us.toString();
            }

            if (
              data.kind === 'commit' &&
              data.commit?.collection === 'app.skyreader.feed.subscription'
            ) {
              const wasProcessed = await this.processSubscriptionEvent(data, syncEnabledDids);
              if (wasProcessed) processed++;
            } else if (
              data.kind === 'commit' &&
              data.commit?.collection === SEMBLE_CONNECTION_COLLECTION
            ) {
              const { did } = data;
              const commit = {
                operation: data.commit.operation,
                rkey: data.commit.rkey,
                record: data.commit.record as SembleConnectionRecord | undefined,
              };
              connectionQueue = connectionQueue
                .then(() => applySembleConnectionCommit(this.env, did, commit))
                .catch((error) => {
                  console.error('[JetstreamPoller] Error applying Semble connection:', error);
                  errors++;
                });
            } else if (
              data.kind === 'commit' &&
              data.commit?.collection === GRAPH_SUBSCRIPTION_COLLECTION &&
              readerDids.has(data.did)
            ) {
              // Not applied here: the reader's graph is scanned as a job once the
              // cycle ends (services/atmosphere-graph-import.ts requestGraphScans).
              graphChangedDids.add(data.did);
              processed++;
            }
          } catch (error) {
            console.error('[JetstreamPoller] Error processing subscription event:', error);
            errors++;
          }
        });

        ws.addEventListener('close', () => cleanupWithCatch('closed'));
        ws.addEventListener('error', () => cleanupWithCatch('socket-error'));
      } catch {
        cleanupWithCatch('socket-error');
      }
    });
  }

  // --- Documents Stream ---
  // `site.standard.document` + `app.standard-reader.collection`, filtered
  // server-side to the DIDs someone actually subscribes to, then re-checked
  // per event before any write. See §3a of the plan for why the filter is the
  // first of five layers and what each of the others bounds.
  private async pollDocumentsStream(flags: DocumentFlags): Promise<DocumentPollStats> {
    const empty: DocumentPollStats = {
      processed: 0,
      errors: 0,
      capped: false,
      capStreak: 0,
      authors: 0,
      skipped: false,
    };

    if (!flags.ingestEnabled) {
      // The flood switch. Reads keep serving whatever D1 holds, the subscriptions
      // stream is untouched, and the cursor stays exactly where it was — so
      // flipping the flag back resumes the drain rather than skipping the backlog.
      log.info('documents_ingest_disabled');
      return { ...empty, skipped: true };
    }

    // The true active-author set, straight from the subscription table (plus the
    // Dev Log, which every reader's bell reads). No read-traffic inference, and
    // one alarm interval is the most it can be stale.
    const allAuthors = await watchedDocumentAuthors(this.env);
    // Jetstream's hard cap on `wantedDids`. Past it the filter would be rejected
    // outright, so watch the first 10k rather than nothing; the per-event re-check
    // still keeps writes correct, and this line is the alert that the set needs
    // sharding across cycles.
    const dids = allAuthors.slice(0, JETSTREAM_MAX_WANTED_DIDS);
    if (allAuthors.length > dids.length) {
      log.warn('documents_did_filter_truncated', {
        authors: allAuthors.length,
        watching: dids.length,
      });
    }
    const allowed = new Set(dids);
    if (dids.length === 0) {
      // Nobody subscribes to any author's documents, so there is no stream to be
      // behind on. Mark caught up rather than letting the lag metric climb toward
      // an alert about an empty subscription set.
      await this.markCaughtUp('documents');
      return empty;
    }

    const cursor = await this.state.storage.get<string>(CURSOR_KEY.documents);
    const done = await this.state.storage.get<{ cursor: string; keys: string[] }>(
      DOCUMENTS_DONE_KEY
    );
    const doneAtCursor = cursor && done?.cursor === cursor ? done.keys : [];
    const unfiltered = (await this.state.storage.get<boolean>(DOCUMENTS_UNFILTERED_KEY)) ?? false;
    const hostIndex =
      ((await this.state.storage.get<number>(DOCUMENTS_HOST_KEY)) ?? 0) % JETSTREAM_HOSTS.length;
    const host = JETSTREAM_HOSTS[hostIndex];
    const switchedCursor = await this.state.storage.get<string | null>(
      DOCUMENTS_SWITCHED_CURSOR_KEY
    );
    const { url, viaFrame } = buildDocumentSubscribeUrl(dids, cursor, { unfiltered, host });
    const priorStreak = (await this.state.storage.get<number>(CAP_STREAK_KEY)) ?? 0;

    return new Promise<DocumentPollStats>((resolve) => {
      let cleanedUp = false;
      let opened = false;
      let lastEventTime = Date.now();
      let received = 0;
      let handled = 0;
      let slowestHandleMs = 0;
      let readPastCursor = !cursor;
      // Where the replay is: the newest frame of any kind (see `documentIdleMayEnd`).
      let positionUs = cursor ? Number(cursor) : undefined;
      // Owns the cap, the error count and the cursor — which it only ever advances
      // past an event it finished, so a capped cycle resumes at the first event it
      // skipped rather than stepping over the rest of the burst.
      const drain = createDocumentDrain(this.env, {
        allowed,
        cap: flags.applyCap,
        cursor,
        doneAtCursor,
      });
      // `received` frozen when we stopped reading; frames still landing during
      // the close would otherwise inflate the backlog the stats report.
      let receivedAtClose: number | null = null;
      const progress = () => ({
        received: receivedAtClose ?? received,
        handled,
        advancedMs: cursorAdvanceMs(cursor, drain.cursor),
        slowestHandleMs,
        emptyDrain: unfiltered && !readPastCursor,
        unfiltered,
        host,
      });
      // Jetstream delivers faster than D1 accepts writes, so handling has to be
      // serialized: concurrent handlers would both race the cap and reorder two
      // edits of the same rkey.
      let queue: Promise<void> = Promise.resolve();

      // Settles on failure too, for the same reason as the subscriptions stream.
      const cleanupWithCatch = (exit: PollExit) =>
        cleanup(exit).catch((e) => {
          console.error('[JetstreamPoller] documents cleanup error:', e);
          resolve({
            processed: drain.applied,
            errors: drain.errors,
            capped: drain.capped,
            capStreak: priorStreak,
            authors: dids.length,
            skipped: false,
            exit,
            opened,
            ...progress(),
          });
        });

      const pollTimeout = setTimeout(() => cleanupWithCatch('poll-timeout'), POLL_TIMEOUT_MS);
      const idleCheck = setInterval(() => {
        if (Date.now() - lastEventTime <= IDLE_TIMEOUT_MS) return;
        // Before `open` there is no position to read, and a socket that never
        // answers should still stop here (`opened: false`).
        if (opened && !documentIdleMayEnd({ unfiltered, positionUs, now: Date.now() })) return;
        cleanupWithCatch('idle');
      }, 500);

      let ws: WebSocket | null = null;

      const cleanup = async (exit: PollExit) => {
        if (cleanedUp) return;
        cleanedUp = true;
        // What the socket had delivered when we stopped reading. Anything still
        // queued past this point is dropped for the next cycle to replay.
        receivedAtClose = received;

        clearTimeout(pollTimeout);
        clearInterval(idleCheck);

        if (ws) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
          ws = null;
        }

        // Let in-flight writes finish before the cursor is persisted, or a cycle
        // could record progress past an event it never applied.
        await queue.catch(() => {});
        // Then settle what the drain deferred: one cap eviction and one bookkeeping
        // row per author written this cycle, rather than a pair per event.
        await drain.flush().catch((e) => console.error('[JetstreamPoller] documents flush:', e));

        // A drain is the only evidence the stream is current (see `streamLagMs`),
        // and only an unfiltered one that ended near now: a capped or timed-out
        // cycle is behind, a quiet socket with work still queued is behind, and a
        // filtered socket is quiet while Jetstream scans for the next watched commit.
        const provedCurrent = documentDrainProvesCurrent({
          opened,
          exit,
          received: receivedAtClose,
          handled,
          unfiltered,
          cursor: drain.cursor,
          now: Date.now(),
        });

        // Jetstream stopped partway through the replay: read the next cycle from
        // another instance, a few seconds back, since its times differ slightly.
        const stalled = documentCycleStalled({
          unfiltered,
          opened,
          exit,
          capped: drain.capped,
          received: receivedAtClose,
          handled,
          startCursor: cursor,
          endCursor: drain.cursor,
          positionUs,
          now: Date.now(),
        });
        // So does one that couldn't reach it at all.
        const switchHost =
          stalled ||
          jetstreamHostFailed({ opened, exit, startCursor: cursor, endCursor: drain.cursor });
        const { hostIndex: nextHostIndex, cursor: nextCursor } = nextJetstreamHost({
          switchHost,
          hostIndex,
          cursor: drain.cursor,
          switchedCursor,
        });
        if (switchHost) {
          log.warn('documents_jetstream_switched', {
            from: host,
            to: JETSTREAM_HOSTS[nextHostIndex],
            reason: stalled ? 'stalled' : 'unreachable',
            exit,
            positionAgeMs: positionUs === undefined ? null : Date.now() - positionUs / 1000,
          });
        }

        const capStreak = drain.capped ? priorStreak + 1 : 0;
        await this.state.storage.put({
          [CURSOR_KEY.documents]: nextCursor,
          [DOCUMENTS_DONE_KEY]: { cursor: nextCursor, keys: switchHost ? [] : drain.doneAtCursor },
          [CAP_STREAK_KEY]: capStreak,
          [DOCUMENTS_UNFILTERED_KEY]: nextDocumentCycleUnfiltered({ provedCurrent }),
          [DOCUMENTS_HOST_KEY]: nextHostIndex,
          [DOCUMENTS_SWITCHED_CURSOR_KEY]: switchHost ? nextCursor : null,
        });

        if (provedCurrent) {
          await this.markCaughtUp('documents');
        }

        if (drain.capped) {
          log.warn('documents_apply_cap_hit', {
            applied: drain.applied,
            cap: flags.applyCap,
            // Which bound stopped the cycle. `query-budget` means the events were
            // costlier than the common one-query case (many distinct authors or
            // cold publications), not that the cap is set too low.
            cappedBy: drain.cappedBy,
            queries: drain.queries,
            capStreak,
          });
        }

        resolve({
          processed: drain.applied,
          errors: drain.errors,
          capped: drain.capped,
          capStreak,
          authors: dids.length,
          skipped: false,
          exit,
          opened,
          ...progress(),
          current: provedCurrent,
        });
      };

      const handle = async (data: JetstreamEvent) => {
        if (cleanedUp) return;
        if (data.kind !== 'commit' || !data.commit) return;
        const started = Date.now();
        const outcome = await drain.handle(data as DocumentCommitEvent & { time_us?: number });
        if (outcome !== 'capped') handled++;
        slowestHandleMs = Math.max(slowestHandleMs, Date.now() - started);
        // Cap reached: stop reading now, with the cursor parked at the last event
        // this cycle finished. The rest of the burst is the next cycle's work.
        if (outcome === 'capped') cleanupWithCatch('apply-cap');
      };

      try {
        ws = new WebSocket(url);

        ws.addEventListener('open', () => {
          opened = true;
          lastEventTime = Date.now();
          if (viaFrame && ws) {
            // Too many DIDs for the URL. One frame, sent before anything can be
            // delivered; every DID in it was validated by `watchedDocumentAuthors`,
            // because Jetstream rejects the whole frame on one malformed entry and
            // closes the socket.
            try {
              ws.send(
                JSON.stringify({
                  type: 'options_update',
                  payload: {
                    wantedCollections: [DOCUMENT_COLLECTION, READER_COLLECTION],
                    wantedDids: dids,
                  },
                })
              );
            } catch (error) {
              console.error('[JetstreamPoller] documents options_update failed:', error);
            }
          }
        });

        ws.addEventListener('message', (event) => {
          let data: JetstreamEvent;
          try {
            data = JSON.parse(event.data as string) as JetstreamEvent;
          } catch {
            // Unparseable frame: nothing to apply and nothing to advance past.
            console.error('[JetstreamPoller] documents: unparseable frame');
            return;
          }
          if (typeof data.time_us === 'number' && data.time_us > (positionUs ?? 0)) {
            positionUs = data.time_us;
          }
          if (data.kind === 'commit') {
            lastEventTime = Date.now();
            if (data.commit) received++;
            if (!readPastCursor && isPastCursor(cursor, data.time_us)) readPastCursor = true;
          }
          queue = queue.then(() => handle(data)).catch(() => {});
        });

        ws.addEventListener('close', () => cleanupWithCatch('closed'));
        ws.addEventListener('error', () => cleanupWithCatch('socket-error'));
      } catch {
        cleanupWithCatch('socket-error');
      }
    });
  }

  private async processSubscriptionEvent(
    event: JetstreamEvent,
    syncEnabledDids: Set<string>
  ): Promise<boolean> {
    const { did, commit } = event;
    if (!commit || commit.collection !== 'app.skyreader.feed.subscription') return false;

    // Only process events for users who have sync enabled in Skyreader
    if (!syncEnabledDids.has(did)) {
      return false;
    }

    const { operation, rkey, record } = commit;
    const recordUri = `at://${did}/app.skyreader.feed.subscription/${rkey}`;

    if ((operation === 'create' || operation === 'update') && record) {
      try {
        await upsertSubscriptionFromFirehose(this.env.DB, did, rkey, record);
      } catch (dbError) {
        console.error(
          `[JetstreamPoller] D1 WRITE ERROR upserting subscription for ${did}:`,
          dbError
        );
        throw dbError;
      }

      const recAny = record as Record<string, unknown>;
      // A mirrored `atproto.*` subscription needs the same back-catalogue pull the
      // API path does; held for the end of the cycle, so the drain stays a D1-only
      // loop.
      if (
        typeof recAny.sourceType === 'string' &&
        recAny.sourceType.startsWith('atproto.') &&
        typeof recAny.subjectDid === 'string' &&
        this.pendingDocumentBackfills.size < MAX_PENDING_BACKFILLS
      ) {
        this.pendingDocumentBackfills.add(recAny.subjectDid);
      }
      console.log(
        `[JetstreamPoller] ${did} ${operation}d subscription: ${
          record.feedUrl || `${recAny.sourceType}:${recAny.subjectDid}`
        }`
      );
    } else if (operation === 'delete') {
      try {
        await this.env.DB.prepare('DELETE FROM subscriptions_cache WHERE record_uri = ?')
          .bind(recordUri)
          .run();
      } catch (dbError) {
        console.error(
          `[JetstreamPoller] D1 WRITE ERROR deleting subscription ${recordUri}:`,
          dbError
        );
        throw dbError;
      }

      console.log(`[JetstreamPoller] ${did} deleted subscription (rkey: ${rkey})`);
    }

    return true;
  }

  // --- Helper Methods ---
  /** Every signed-up reader's DID (not the placeholder rows follow sync leaves). */
  private async getReaderDidsSet(): Promise<Set<string>> {
    const result = await this.env.DB.prepare(
      'SELECT did FROM users WHERE registered_at IS NOT NULL'
    ).all<{ did: string }>();
    return new Set(result.results.map((r) => r.did));
  }

  /**
   * Get all sync-enabled user DIDs as a Set.
   * Used for checking if a user has sync enabled before processing events.
   */

  private async getSyncEnabledDidsSet(): Promise<Set<string>> {
    const result = await this.env.DB.prepare(
      `SELECT user_did as did FROM user_settings WHERE pds_sync_enabled = 1`
    ).all<{ did: string }>();

    return new Set(result.results.map((r) => r.did));
  }
}

// Instrumented at the export so exceptions escaping `fetch`/`alarm` reach Sentry,
// and — just as importantly — so the SDK is initialized inside this DO's isolate,
// which is what makes the `reportError()` calls above actually send. The cast
// bridges the ambient `DurableObject` interface this class implements to the
// `cloudflare:workers` base class the instrumenter's types expect; the runtime
// contract (constructor(state, env) + fetch/alarm) is identical.
export const JetstreamPoller = Sentry.instrumentDurableObjectWithSentry(
  sentryOptions,
  JetstreamPollerBase as unknown as new (
    state: DurableObjectState,
    env: Env
  ) => InstanceType<typeof JetstreamPollerBase> & { ctx: DurableObjectState; env: Env }
) as unknown as typeof JetstreamPollerBase;
