import { describe, expect, it } from 'vitest';
import { wheelZoomFactor } from './view.svelte';

describe('wheelZoomFactor', () => {
  it('caps a mouse wheel notch at about 10%', () => {
    expect(wheelZoomFactor({ deltaY: -100, deltaMode: 0 })).toBeCloseTo(Math.exp(0.1));
    expect(wheelZoomFactor({ deltaY: 100, deltaMode: 0 })).toBeCloseTo(Math.exp(-0.1));
  });
  it('caps line-mode notches the same way', () => {
    expect(wheelZoomFactor({ deltaY: 3, deltaMode: 1 })).toBeCloseTo(Math.exp(-0.1));
  });
  it('keeps small trackpad pinch deltas as they are', () => {
    expect(wheelZoomFactor({ deltaY: -2, deltaMode: 0 })).toBeCloseTo(Math.exp(0.02));
  });
});
