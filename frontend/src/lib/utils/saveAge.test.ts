import { describe, it, expect } from 'vitest';
import { saveAge } from './saveAge';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const now = at(2026, 12, 27, 9);

describe('saveAge', () => {
  it('counts days where the reader is, not hours', () => {
    expect(saveAge(at(2026, 12, 27, 0), now)).toBe('Today');
    expect(saveAge(at(2026, 12, 26, 23), now)).toBe('1 day ago');
    expect(saveAge(at(2026, 12, 21, 23), now)).toBe('6 days ago');
  });

  it('goes to weeks, months, then more than a year', () => {
    expect(saveAge(at(2026, 12, 20), now)).toBe('1 week ago');
    expect(saveAge(at(2026, 11, 28), now)).toBe('4 weeks ago');
    expect(saveAge(at(2026, 11, 27), now)).toBe('1 month ago');
    expect(saveAge(at(2025, 12, 28), now)).toBe('11 months ago');
    expect(saveAge(at(2025, 12, 27), now)).toBe('More than a year ago');
  });

  it('says Today for a save another device dated a little ahead', () => {
    expect(saveAge(at(2026, 12, 28, 1), now)).toBe('Today');
  });

  it('puts a save with no date last', () => {
    expect(saveAge(0, now)).toBe('More than a year ago');
  });
});
