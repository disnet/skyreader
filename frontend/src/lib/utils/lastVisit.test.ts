import { describe, it, expect } from 'vitest';
import {
  arrivedSince,
  fresherVisit,
  isFeedsHome,
  CLOCK_SKEW_MS,
  touchVisit,
  lastVisitLineIndex,
  parseVisitState,
  NO_VISITS,
  VISIT_GAP_MS,
} from './lastVisit';

describe('touchVisit', () => {
  it('starts the first visit with no marker', () => {
    expect(touchVisit(NO_VISITS, 1000)).toEqual({ marker: null, lastSeen: 1000 });
  });

  it('keeps the marker within a visit', () => {
    const s = { marker: 500, lastSeen: 1000 };
    expect(touchVisit(s, 1000 + VISIT_GAP_MS)).toEqual({
      marker: 500,
      lastSeen: 1000 + VISIT_GAP_MS,
    });
  });

  it("makes the last visit's end the marker after a gap", () => {
    const s = { marker: 500, lastSeen: 1000 };
    expect(touchVisit(s, 1001 + VISIT_GAP_MS)).toEqual({
      marker: 1000,
      lastSeen: 1001 + VISIT_GAP_MS,
    });
  });

  it('never moves lastSeen backwards', () => {
    expect(touchVisit({ marker: null, lastSeen: 2000 }, 1500).lastSeen).toBe(2000);
  });
});

describe('lastVisitLineIndex', () => {
  it('goes before the first row from before the marker', () => {
    expect(lastVisitLineIndex([50, 40, 30, 20], 35)).toBe(2);
  });

  it('is absent when nothing is new, everything is new, or there is no marker', () => {
    expect(lastVisitLineIndex([30, 20], 35)).toBeNull();
    expect(lastVisitLineIndex([50, 40], 35)).toBeNull();
    expect(lastVisitLineIndex([50, 20], null)).toBeNull();
  });

  it('skips undated rows', () => {
    expect(lastVisitLineIndex([50, NaN, 20], 35)).toBe(2);
  });
});

describe('parseVisitState', () => {
  it('reads what it wrote and drops junk', () => {
    expect(parseVisitState({ marker: 1, lastSeen: 2 })).toEqual({ marker: 1, lastSeen: 2 });
    expect(parseVisitState({ marker: 'x' })).toEqual(NO_VISITS);
    expect(parseVisitState(null)).toEqual(NO_VISITS);
  });
});

describe('fresherVisit', () => {
  it("takes the copy that was looked at last, so one tab doesn't undo another", () => {
    const a = { marker: 1, lastSeen: 10 };
    const b = { marker: 5, lastSeen: 20 };
    expect(fresherVisit(a, b)).toBe(b);
    expect(fresherVisit(b, a)).toBe(b);
    expect(fresherVisit(a, NO_VISITS)).toBe(a);
  });
});

describe('isFeedsHome', () => {
  const url = (s: string) => new URL(s, 'https://app.test');
  it('is Feeds itself, with or without an open reader', () => {
    expect(isFeedsHome(url('/feeds'))).toBe(true);
    expect(isFeedsHome(url('/feeds?read=abc'))).toBe(true);
  });
  it('is not a channel, a source, a filter or another page', () => {
    expect(isFeedsHome(url('/feeds?view=1'))).toBe(false);
    expect(isFeedsHome(url('/feeds?feed=2'))).toBe(false);
    expect(isFeedsHome(url('/feeds?sharer=did:x'))).toBe(false);
    expect(isFeedsHome(url('/home'))).toBe(false);
  });
});

describe('arrivedSince', () => {
  const now = 1_000_000_000;
  const iso = (t: number) => new Date(t).toISOString();
  const seen = now - 1000;
  it('counts a post dated since the last look', () => {
    expect(arrivedSince({ publishedAt: iso(now - 500) }, seen, now)).toBe(true);
  });
  it("doesn't count a post from before, or one dated in the future", () => {
    expect(arrivedSince({ publishedAt: iso(seen - 10) }, seen, now)).toBe(false);
    expect(arrivedSince({ publishedAt: iso(now + 60_000) }, seen, now)).toBe(false);
  });
});

describe('a clock running ahead', () => {
  it('is no visit when read back', () => {
    const now = 1_000_000_000;
    expect(parseVisitState({ marker: 1, lastSeen: now + CLOCK_SKEW_MS + 1 }, now)).toEqual(
      NO_VISITS
    );
    expect(parseVisitState({ marker: 5, lastSeen: 3 }, now)).toEqual({ marker: null, lastSeen: 3 });
  });
  it('starts a fresh visit rather than freezing', () => {
    const now = 1_000_000_000;
    expect(touchVisit({ marker: 1, lastSeen: now + 10 * CLOCK_SKEW_MS }, now)).toEqual({
      marker: null,
      lastSeen: now,
    });
  });
});
