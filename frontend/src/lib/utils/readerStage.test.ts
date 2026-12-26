import { describe, expect, it } from 'vitest';
import {
  landAlong,
  landFromLevel,
  landFromReading,
  pageTransform,
  pullFromLevel,
  pullFromReading,
  stretches,
} from './readerStage';

const H = 800; // one state is 320px of travel

describe('pulling the page up', () => {
  it('goes from reading to stepped back, rests there, then on to the corner', () => {
    expect(pullFromReading(0, H)).toBe(0);
    expect(pullFromReading(-50, H)).toBe(0);
    expect(pullFromReading(160, H)).toBe(0.5);
    expect(pullFromReading(320, H)).toBe(1);
    expect(pullFromReading(350, H)).toBe(1);
    expect(pullFromReading(600, H)).toBeGreaterThan(1.8);
  });

  it('gives only a little past either end', () => {
    expect(pullFromReading(5000, H)).toBeLessThanOrEqual(2.06);
    expect(pullFromLevel(2, 400, H)).toBeLessThanOrEqual(2.06);
    expect(pullFromLevel(1, -5000, H)).toBeGreaterThanOrEqual(-0.05);
  });

  it('splits its place into the two stretches', () => {
    expect(stretches(0.5)).toEqual({ p: 0.5, q: 0 });
    expect(stretches(1.25)).toEqual({ p: 1, q: 0.25 });
  });
});

describe('along the Desk', () => {
  it('goes on to the next piece when far enough, or flicked its way', () => {
    expect(landAlong(-0.5, 0)).toBe(true);
    expect(landAlong(-0.2, 0)).toBe(false);
    expect(landAlong(-0.2, -0.6)).toBe(true);
    expect(landAlong(-0.2, 0.6)).toBe(false);
  });

  it('puts a card one place along exactly where the page would be from there', () => {
    expect(pageTransform(1, 0, 0, 1 - 1)).toBe(pageTransform(1, 0));
    expect(pageTransform(0, 0, 0, 1)).toContain('108%');
    expect(pageTransform(1, 0, 0, -1)).toContain('-59%');
  });
});

describe('letting go', () => {
  it('falls back to reading when the pull was short and slow', () => {
    expect(landFromReading(0.3)).toBe(0);
    expect(landFromReading(0.3, 0.6)).toBe(1);
    expect(landFromReading(0.5)).toBe(1);
    expect(landFromReading(1.5)).toBe(2);
  });

  it('moves one state at a time from there', () => {
    expect(landFromLevel(1, 1.05, 0)).toBe(1);
    expect(landFromLevel(1, 1.4, 0)).toBe(2);
    expect(landFromLevel(1, 0.9, -0.5)).toBe(0);
    expect(landFromLevel(2, 1.9, 0)).toBe(2);
    expect(landFromLevel(2, 1.9, -0.5)).toBe(1);
  });
});

it('leaves the page exactly where it was when reading', () => {
  expect(pageTransform(0, 0)).toBe(
    'translate(calc(0% + 0px), calc(0% + var(--stage-top) * 0 + 0px)) scale(1)'
  );
});
