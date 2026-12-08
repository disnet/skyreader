import { describe, it, expect } from 'vitest';
import {
  cursorAdvanceMs,
  documentCycleStalled,
  jetstreamHostFailed,
  documentDrainProvesCurrent,
  documentIdleMayEnd,
  nextDocumentCycleUnfiltered,
  DOCUMENT_FRESH_CURSOR_MS,
  isPastCursor,
  nextJetstreamHost,
  replayNearNow,
  subscriptionCycleStalled,
  JETSTREAM_HOSTS,
  rewindCursor,
  streamLagMs,
} from '../src/durable-objects/jetstream-poller';

// The firehose lag metric: time since the most recent proof the stream was
// current, from either a drain or a fresh event. Both real traffic patterns broke
// a single-signal version of this. Cursor age alone reported a 36h lag on a
// staging poller doing clean 3s cycles, because nobody had written the collection
// in 36h. Drains alone reported climbing lag on a production stream busy enough
// that no 2s gap ever landed inside the 8s poll window.

const NOW = 1_700_000_000_000;
const usAt = (ms: number) => (ms * 1000).toString();

describe('streamLagMs', () => {
  it('trusts a recent drain over a frozen cursor', () => {
    // Staging: nobody wrote the collection in 36h, but the stream drained a minute
    // ago, so it is current and the cursor's age means nothing.
    const cursor = usAt(NOW - 36 * 60 * 60 * 1000);
    expect(streamLagMs(NOW - 60_000, cursor, NOW)).toBe(60_000);
  });

  it('trusts a fresh cursor over a stale drain', () => {
    // Production: a collection busy enough that no 2s gap falls inside the 8s poll
    // window never exits idle, so it has no recent drain while being fully caught
    // up. Without this, lag climbs from the moment of deploy.
    expect(streamLagMs(NOW - 6 * 60 * 60 * 1000, usAt(NOW - 500), NOW)).toBe(500);
  });

  it('climbs only when neither signal is current', () => {
    // Genuinely behind: draining a backlog, so the cursor sits on the old events
    // being worked through and cycles end on the poll timeout, never idle.
    expect(streamLagMs(NOW - 20 * 60_000, usAt(NOW - 18 * 60_000), NOW)).toBe(18 * 60_000);
    // Jetstream unreachable: no events and no drains, both climbing together.
    expect(streamLagMs(NOW - 30 * 60_000, usAt(NOW - 30 * 60_000), NOW)).toBe(30 * 60_000);
  });

  it('uses whichever signal exists when only one does', () => {
    expect(streamLagMs(null, usAt(NOW - 5_000), NOW)).toBe(5_000);
    expect(streamLagMs(undefined, usAt(NOW - 5_000), NOW)).toBe(5_000);
    expect(streamLagMs(NOW - 5_000, null, NOW)).toBe(5_000);
  });

  it('reports unknown rather than zero when there is nothing to measure', () => {
    // decideLagAlert treats null as "not high lag": a stream that has never polled
    // should not page, and the cron heartbeat covers a dead poller.
    expect(streamLagMs(null, null, NOW)).toBeNull();
    expect(streamLagMs(null, undefined, NOW)).toBeNull();
  });

  it('ignores an unusable cursor', () => {
    expect(streamLagMs(null, 'not-a-number', NOW)).toBeNull();
    expect(streamLagMs(null, '0', NOW)).toBeNull();
    expect(streamLagMs(null, '-1', NOW)).toBeNull();
  });

  it('never reports negative lag', () => {
    // Clock skew between the DO and Jetstream's timestamps, either direction.
    expect(streamLagMs(NOW + 5_000, null, NOW)).toBe(0);
    expect(streamLagMs(null, usAt(NOW + 5_000), NOW)).toBe(0);
  });

  it('treats a zeroed caught-up stamp as absent', () => {
    // Defensive: a 0 from corrupt storage must not read as "current since epoch".
    expect(streamLagMs(0, usAt(NOW - 5_000), NOW)).toBe(5_000);
  });
});

// A cycle's progress in stream time, carried on the lag alert: under a minute per
// one-minute cycle means the drain is losing ground on its backlog.
describe('cursorAdvanceMs', () => {
  it('measures how far the cursor moved, in ms', () => {
    expect(cursorAdvanceMs(usAt(NOW - 90_000), usAt(NOW - 30_000))).toBe(60_000);
  });

  it('is zero for a cycle that finished nothing', () => {
    expect(cursorAdvanceMs(usAt(NOW), usAt(NOW))).toBe(0);
  });

  it('is unknown without a starting cursor', () => {
    expect(cursorAdvanceMs(undefined, usAt(NOW))).toBeNull();
    expect(cursorAdvanceMs('garbage', usAt(NOW))).toBeNull();
  });
});

describe('documentDrainProvesCurrent', () => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  const clean = {
    opened: true,
    exit: 'idle' as const,
    received: 20,
    handled: 20,
    unfiltered: true,
    cursor: String((now - 30_000) * 1000),
    now,
  };

  it('trusts a clean unfiltered drain that ended near now', () => {
    expect(documentDrainProvesCurrent(clean)).toBe(true);
  });

  // 2026-12-06: with the DID filter on, Jetstream went quiet for ~9s while it
  // scanned 80 minutes of firehose, so every cycle ended idle 11 hours behind.
  it('never trusts a filtered drain, however clean', () => {
    expect(documentDrainProvesCurrent({ ...clean, unfiltered: false })).toBe(false);
  });

  // A replay that pauses mid-backlog also ends idle; the cursor says where it is.
  it('does not trust an unfiltered drain whose cursor is still far behind', () => {
    const stale = String((now - DOCUMENT_FRESH_CURSOR_MS - 1000) * 1000);
    expect(documentDrainProvesCurrent({ ...clean, cursor: stale })).toBe(false);
    expect(documentDrainProvesCurrent({ ...clean, cursor: undefined })).toBe(false);
  });

  it('never trusts a timed-out, unopened or unfinished cycle', () => {
    expect(documentDrainProvesCurrent({ ...clean, exit: 'poll-timeout' })).toBe(false);
    expect(documentDrainProvesCurrent({ ...clean, opened: false })).toBe(false);
    expect(documentDrainProvesCurrent({ ...clean, handled: 19 })).toBe(false);
  });
});

describe('documentIdleMayEnd', () => {
  // 2026-12-07: a cursor parked just before a two-minute hole in Jetstream's own
  // record replayed one event, then went quiet for ~2s while Jetstream crossed the
  // hole. The idle check stopped there every cycle, so the cursor never moved.
  it('keeps an unfiltered replay reading through a pause far from now', () => {
    const hoursBack = NOW - 6 * 3_600_000;
    expect(documentIdleMayEnd({ unfiltered: true, positionUs: hoursBack * 1000, now: NOW })).toBe(
      false
    );
  });

  it('lets an unfiltered socket stop once its frames are near now', () => {
    const live = (NOW - 3_000) * 1000;
    expect(documentIdleMayEnd({ unfiltered: true, positionUs: live, now: NOW })).toBe(true);
    const edge = (NOW - DOCUMENT_FRESH_CURSOR_MS) * 1000;
    expect(documentIdleMayEnd({ unfiltered: true, positionUs: edge, now: NOW })).toBe(true);
  });

  // A filtered socket's frames are only watched authors', so their age says
  // nothing about where the replay is; and with no cursor the cycle starts live.
  it('leaves filtered sockets and fresh starts to the plain idle check', () => {
    const old = (NOW - 6 * 3_600_000) * 1000;
    expect(documentIdleMayEnd({ unfiltered: false, positionUs: old, now: NOW })).toBe(true);
    expect(documentIdleMayEnd({ unfiltered: true, positionUs: undefined, now: NOW })).toBe(true);
  });
});

describe('documentCycleStalled', () => {
  // The 2026-12-07 cycle: unfiltered, one event (the one at the cursor), the cursor
  // where it started, and the newest frame hours back.
  const start = usAt(NOW - 6 * 3_600_000);
  const stuck = {
    unfiltered: true,
    opened: true,
    exit: 'idle' as const,
    capped: false,
    received: 1,
    handled: 1,
    startCursor: start,
    endCursor: start,
    positionUs: Number(start) + 4_000_000,
    now: NOW,
  };

  it('is a cycle Jetstream left far from now with the cursor unmoved', () => {
    expect(documentCycleStalled(stuck)).toBe(true);
    expect(documentCycleStalled({ ...stuck, exit: 'poll-timeout' })).toBe(true);
  });

  it('is not a cycle that moved, or one that reached now', () => {
    expect(documentCycleStalled({ ...stuck, endCursor: usAt(NOW - 5 * 3_600_000) })).toBe(false);
    expect(documentCycleStalled({ ...stuck, positionUs: (NOW - 1_000) * 1000 })).toBe(false);
  });

  // Stopped on our side, not Jetstream's.
  it('is not a cycle that was capped, behind on handling, or never connected', () => {
    expect(documentCycleStalled({ ...stuck, capped: true })).toBe(false);
    expect(documentCycleStalled({ ...stuck, received: 40, handled: 1 })).toBe(false);
    expect(documentCycleStalled({ ...stuck, opened: false })).toBe(false);
    expect(documentCycleStalled({ ...stuck, exit: 'socket-error' })).toBe(false);
    expect(documentCycleStalled({ ...stuck, exit: 'closed' })).toBe(false);
  });

  it('can only be told on an unfiltered cycle with a cursor', () => {
    expect(documentCycleStalled({ ...stuck, unfiltered: false })).toBe(false);
    expect(documentCycleStalled({ ...stuck, startCursor: undefined, endCursor: undefined })).toBe(
      false
    );
  });
});

describe('jetstreamHostFailed', () => {
  const failed = { opened: false, exit: 'idle' as const, startCursor: '5', endCursor: '5' };
  it('is an instance that never opened, or closed or errored, with the cursor unmoved', () => {
    expect(jetstreamHostFailed(failed)).toBe(true);
    expect(jetstreamHostFailed({ ...failed, opened: true, exit: 'closed' })).toBe(true);
    expect(jetstreamHostFailed({ ...failed, opened: true, exit: 'socket-error' })).toBe(true);
  });
  it('is not one that moved the cursor, or ended quietly or on time', () => {
    expect(jetstreamHostFailed({ ...failed, opened: true, endCursor: '9' })).toBe(false);
    expect(jetstreamHostFailed({ ...failed, opened: true })).toBe(false);
    expect(jetstreamHostFailed({ ...failed, opened: true, exit: 'poll-timeout' })).toBe(false);
  });
});

describe('subscriptionCycleStalled', () => {
  // A cursor parked before a hole in Jetstream's record: the cycle opened, nothing
  // arrived past it (the cursor follows identity frames too), and it is hours back.
  const start = usAt(NOW - 3 * 3_600_000);
  const stuck = {
    opened: true,
    exit: 'poll-timeout' as const,
    startCursor: start,
    endCursor: start,
    now: NOW,
  };

  it('is a cycle far from now that read nothing past its cursor', () => {
    expect(subscriptionCycleStalled(stuck)).toBe(true);
    expect(subscriptionCycleStalled({ ...stuck, exit: 'idle' })).toBe(true);
  });

  it('is not one that moved, one near now, or one that never connected', () => {
    expect(subscriptionCycleStalled({ ...stuck, endCursor: usAt(NOW - 3_000_000) })).toBe(false);
    const fresh = usAt(NOW - 10_000);
    expect(subscriptionCycleStalled({ ...stuck, startCursor: fresh, endCursor: fresh })).toBe(
      false
    );
    expect(subscriptionCycleStalled({ ...stuck, opened: false })).toBe(false);
    expect(subscriptionCycleStalled({ ...stuck, exit: 'closed' })).toBe(false);
    expect(subscriptionCycleStalled({ ...stuck, startCursor: undefined })).toBe(false);
  });
});

describe('replayNearNow', () => {
  it('is a position within five minutes of now, or none at all', () => {
    expect(replayNearNow((NOW - 1_000) * 1000, NOW)).toBe(true);
    expect(replayNearNow((NOW - DOCUMENT_FRESH_CURSOR_MS - 1) * 1000, NOW)).toBe(false);
    expect(replayNearNow(undefined, NOW)).toBe(true);
  });
});

describe('nextJetstreamHost', () => {
  const C = '1795000005000000';
  it('stays put without a switch', () => {
    expect(
      nextJetstreamHost({ switchHost: false, hostIndex: 1, cursor: C, switchedCursor: null })
    ).toEqual({
      hostIndex: 1,
      cursor: C,
    });
  });

  it('moves to the next host, 5s back, wrapping round', () => {
    expect(
      nextJetstreamHost({ switchHost: true, hostIndex: 0, cursor: C, switchedCursor: null })
    ).toEqual({
      hostIndex: 1,
      cursor: '1795000000000000',
    });
    expect(
      nextJetstreamHost({
        switchHost: true,
        hostIndex: JETSTREAM_HOSTS.length - 1,
        cursor: C,
        switchedCursor: null,
      }).hostIndex
    ).toBe(0);
  });

  // A run of switches from the cursor the last one left must not walk it back.
  it('rewinds once across a run of switches', () => {
    expect(
      nextJetstreamHost({ switchHost: true, hostIndex: 1, cursor: C, switchedCursor: C })
    ).toEqual({
      hostIndex: 2,
      cursor: C,
    });
  });
});

describe('rewindCursor', () => {
  it('steps a cursor back, never below zero', () => {
    expect(rewindCursor('1795000005000000', 5_000_000)).toBe('1795000000000000');
    expect(rewindCursor('1000', 5_000_000)).toBe('0');
    expect(rewindCursor('garbage', 5_000_000)).toBe('garbage');
  });
});

describe('nextDocumentCycleUnfiltered', () => {
  // The cursor only moves when a commit arrives, so a filtered cycle replaying a
  // quiet stretch leaves it where it was; the next cycle drops the filter.
  it('drops the filter until a cycle proves the stream current', () => {
    expect(nextDocumentCycleUnfiltered({ provedCurrent: false })).toBe(true);
    expect(nextDocumentCycleUnfiltered({ provedCurrent: true })).toBe(false);
  });
});

describe('isPastCursor', () => {
  it('excludes the event at the cursor, which Jetstream replays every cycle', () => {
    expect(isPastCursor('1795000000000000', 1795000000000000)).toBe(false);
    expect(isPastCursor('1795000000000000', 1794999999999999)).toBe(false);
  });

  it('counts any later event, even one under a millisecond later', () => {
    expect(isPastCursor('1795000000000000', 1795000000000400)).toBe(true);
  });

  it('counts everything on a first cycle with no cursor, and nothing without a time', () => {
    expect(isPastCursor(undefined, 1)).toBe(true);
    expect(isPastCursor('1795000000000000', undefined)).toBe(false);
  });
});
