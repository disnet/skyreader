import { describe, it, expect } from 'vitest';
import {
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
