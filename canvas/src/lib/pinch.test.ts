import { describe, expect, it } from 'vitest';
import { measure, pinchStep } from './pinch';

const at = (clientX: number, clientY: number) => ({ clientX, clientY });

describe('pinchStep', () => {
  it('zooms by how much further apart the fingers are, about their middle', () => {
    const step = pinchStep(measure([at(100, 100), at(200, 100)]), measure([at(50, 100), at(250, 100)]));
    expect(step).toEqual({ x: 150, y: 100, factor: 2, dx: 0, dy: 0 });
  });
  it('pans when they move together', () => {
    const step = pinchStep(measure([at(100, 100), at(200, 100)]), measure([at(110, 130), at(210, 130)]));
    expect(step).toEqual({ x: 150, y: 100, factor: 1, dx: 10, dy: 30 });
  });
  it('only pans with one finger left', () => {
    const step = pinchStep(measure([at(100, 100)]), measure([at(90, 100)]));
    expect(step).toEqual({ x: 100, y: 100, factor: 1, dx: -10, dy: 0 });
  });
});
