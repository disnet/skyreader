import { describe, it, expect } from 'vitest';
import {
  dueFirst,
  isResurfaceProps,
  resurfaceAtFor,
  resurfaceAtForDate,
  resurfaceChoices,
  tomorrowInputValue,
} from './resurface';

// 28 Nov 2026, 21:30 local time.
const NOW = new Date(2026, 10, 28, 21, 30).getTime();

describe('resurfaceAtFor', () => {
  it('comes back at the start of the day, local time', () => {
    expect(new Date(resurfaceAtFor('2w', NOW))).toEqual(new Date(2026, 11, 12));
    expect(new Date(resurfaceAtFor('1m', NOW))).toEqual(new Date(2026, 11, 28));
    expect(new Date(resurfaceAtFor('3m', NOW))).toEqual(new Date(2027, 1, 28));
  });

  it('takes the weekend as the first Saturday after today', () => {
    // 28 Nov 2026 is a Saturday.
    const at = (day: number) => resurfaceAtFor('weekend', new Date(2026, 10, day, 21).getTime());
    expect(new Date(at(27))).toEqual(new Date(2026, 10, 28));
    expect(new Date(at(28))).toEqual(new Date(2026, 11, 5));
    expect(new Date(at(29))).toEqual(new Date(2026, 11, 5));
    expect(new Date(at(30))).toEqual(new Date(2026, 11, 5));
  });

  it('says next weekend only when it is already the weekend', () => {
    const label = (day: number) =>
      resurfaceChoices(new Date(2026, 10, day, 21).getTime()).find((c) => c.id === 'weekend')
        ?.label;
    expect([27, 28, 29, 30].map(label)).toEqual([
      'This weekend',
      'Next weekend',
      'Next weekend',
      'This weekend',
    ]);
  });

  it('holds a month to its last day rather than spilling into the next', () => {
    const jan31 = new Date(2027, 0, 31, 9).getTime();
    expect(new Date(resurfaceAtFor('1m', jan31))).toEqual(new Date(2027, 1, 28));
    const aug31 = new Date(2026, 7, 31, 9).getTime();
    expect(new Date(resurfaceAtFor('1m', aug31))).toEqual(new Date(2026, 8, 30));
    const leap = new Date(2028, 0, 31, 9).getTime();
    expect(new Date(resurfaceAtFor('1m', leap))).toEqual(new Date(2028, 1, 29));
  });
});

describe('resurfaceAtForDate', () => {
  it('takes a day after today as its start', () => {
    expect(resurfaceAtForDate('2026-12-01', NOW)).toBe(new Date(2026, 11, 1).getTime());
    expect(resurfaceAtForDate('2026-11-29', NOW)).toBe(new Date(2026, 10, 29).getTime());
  });

  it('refuses today, the past, and what is not a day', () => {
    expect(resurfaceAtForDate('2026-11-28', NOW)).toBeNull();
    expect(resurfaceAtForDate('2025-01-01', NOW)).toBeNull();
    expect(resurfaceAtForDate('2027-02-30', NOW)).toBeNull();
    expect(resurfaceAtForDate('', NOW)).toBeNull();
    expect(resurfaceAtForDate('soon', NOW)).toBeNull();
  });

  it('offers tomorrow as the earliest day', () => {
    expect(tomorrowInputValue(NOW)).toBe('2026-11-29');
  });
});

describe('isResurfaceProps', () => {
  it('trusts only a pair of finite times', () => {
    expect(isResurfaceProps({ at: 1, setAt: 0 })).toBe(true);
    expect(isResurfaceProps({ at: '1', setAt: 0 })).toBe(false);
    expect(isResurfaceProps({ at: Infinity, setAt: 0 })).toBe(false);
    expect(isResurfaceProps({ at: 1 })).toBe(false);
    expect(isResurfaceProps(null)).toBe(false);
  });
});

describe('dueFirst', () => {
  it('keeps what has come due, the longest-waiting first', () => {
    const entries = [
      { item: 'today', props: { at: NOW - 1000, setAt: 0 } },
      { item: 'later', props: { at: NOW + 1000, setAt: 0 } },
      { item: 'last week', props: { at: NOW - 7 * 86400000, setAt: 0 } },
    ];
    expect(dueFirst(entries, NOW)).toEqual(['last week', 'today']);
  });
});
