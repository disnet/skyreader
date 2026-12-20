import { describe, expect, it } from 'vitest';
import { mergePlaces, trimPlaces } from './places.svelte';

describe('trimPlaces', () => {
  it('keeps the newest places', () => {
    const map = { a: { at: 0.1, t: 1 }, b: { at: 0.2, t: 3 }, c: { page: 4, t: 2 } };
    expect(Object.keys(trimPlaces(map, 2)).sort()).toEqual(['b', 'c']);
  });
  it('leaves a map under the cap as it is', () => {
    const map = { a: { at: 0.5, t: 1 } };
    expect(trimPlaces(map, 2)).toBe(map);
  });
});

describe('mergePlaces', () => {
  it('keeps the newer of each, and both sides’ others', () => {
    const a = { x: { at: 0.1, t: 5 }, y: { at: 0.2, t: 1 } };
    const b = { x: { at: 0.9, t: 2 }, z: { page: 3, t: 4 } };
    expect(mergePlaces(a, b)).toEqual({ x: { at: 0.1, t: 5 }, y: { at: 0.2, t: 1 }, z: { page: 3, t: 4 } });
  });
});
