import { describe, it, expect } from 'vitest';
import type { SavedItem } from '$lib/types';
import { sortLane, type LaneSort } from './laneSort';

const save = (rkey: string, savedAt: string, wordCount?: number) =>
  ({ rkey, savedAt, wordCount }) as SavedItem;

const saves = [
  save('b', '2026-12-02T00:00:00Z', 900),
  save('d', '2026-12-04T00:00:00Z'),
  save('a', '2026-12-01T00:00:00Z', 5000),
  save('e', '2026-12-05T00:00:00Z'),
  save('c', '2026-12-03T00:00:00Z', 200),
];
const order = (sort: LaneSort) => sortLane(saves, sort).map((s) => s.rkey);

describe('sortLane', () => {
  it('leaves a collection in its own order', () => {
    expect(order('own')).toEqual(['b', 'd', 'a', 'e', 'c']);
  });

  it('sorts by when each was saved', () => {
    expect(order('newest')).toEqual(['e', 'd', 'c', 'b', 'a']);
    expect(order('oldest')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('puts saves of unknown length last by either length', () => {
    expect(order('shortest')).toEqual(['c', 'b', 'a', 'd', 'e']);
    expect(order('longest')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
