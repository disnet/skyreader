import { describe, expect, it } from 'vitest';
import { dayGroup } from './time';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

describe('dayGroup', () => {
  const now = at(2026, 12, 19, 9);
  it('names today and yesterday by local day, not by 24 hours', () => {
    expect(dayGroup(iso(at(2026, 12, 19, 0)), now)).toBe('Today');
    expect(dayGroup(iso(at(2026, 12, 18, 23)), now)).toBe('Yesterday');
    expect(dayGroup(iso(at(2026, 12, 18, 0)), now)).toBe('Yesterday');
  });
  it('puts the rest of the last week together', () => {
    expect(dayGroup(iso(at(2026, 12, 17)), now)).toBe('Past week');
    expect(dayGroup(iso(at(2026, 12, 13)), now)).toBe('Past week');
  });
  it('then groups by month, with the year only when it differs', () => {
    const dec = new Date(at(2026, 12, 1)).toLocaleDateString(undefined, { month: 'long' });
    expect(dayGroup(iso(at(2026, 12, 12)), now)).toBe(dec);
    expect(dayGroup(iso(at(2025, 11, 3)), now)).toBe(new Date(at(2025, 11, 3)).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
  });
  it('treats future dates as today and bad ones as undated', () => {
    expect(dayGroup(iso(at(2026, 12, 25)), now)).toBe('Today');
    expect(dayGroup('', now)).toBe('Undated');
    expect(dayGroup('nope', now)).toBe('Undated');
  });
});
