// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { measure, pinch, pinchStep, type PinchStep } from './pinch';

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

describe('pinch', () => {
  function setup(within?: (t: Node) => boolean) {
    const el = document.createElement('div');
    const child = el.appendChild(document.createElement('p'));
    const steps: PinchStep[] = [];
    let starts = 0;
    pinch({ start: () => starts++, move: (s) => steps.push(s), within })(el);
    /** Fire a touch event with these fingers down; returns whether the browser was held off. */
    const fire = (type: string, points: [number, number][], target: Node = child) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(e, { touches: points.map(([x, y]) => ({ ...at(x, y), target })) });
      child.dispatchEvent(e);
      return e.defaultPrevented;
    };
    return { el, steps, fire, starts: () => starts };
  }

  it('leaves one finger alone', () => {
    const { fire, steps, starts } = setup();
    expect(fire('touchstart', [[0, 0]])).toBe(false);
    expect(fire('touchmove', [[9, 9]])).toBe(false);
    expect(fire('touchend', [])).toBe(false);
    expect([starts(), steps.length]).toEqual([0, 0]);
  });

  it('starts once, and does not jump when a finger lifts, comes back or is joined by a third', () => {
    const { fire, steps, starts } = setup();
    fire('touchstart', [[0, 0]]);
    expect(fire('touchstart', [[0, 0], [100, 0]])).toBe(true);
    fire('touchmove', [[0, 0], [200, 0]]);
    fire('touchend', [[0, 0]]);
    fire('touchmove', [[10, 0]]);
    fire('touchstart', [[10, 0], [50, 0]]);
    fire('touchstart', [[10, 0], [50, 0], [300, 300]]);
    fire('touchmove', [[10, 0], [50, 0], [310, 300]]);
    expect(steps.map((s) => s.factor)).toEqual([2, 1, 1]);
    expect(steps.slice(1).map((s) => [s.dx, s.dy])).toEqual([[10, 0], [0, 0]]);
    expect(starts()).toBe(1);
  });

  it('is over once every finger lifts, even unseen', () => {
    const { fire, steps } = setup();
    fire('touchstart', [[0, 0], [100, 0]]);
    fire('touchstart', [[5, 5]]);
    expect(fire('touchmove', [[50, 50]])).toBe(false);
    expect(steps).toHaveLength(0);
  });

  it('counts only fingers where it applies', () => {
    const { fire, starts } = setup(() => false);
    expect(fire('touchstart', [[0, 0], [100, 0]])).toBe(false);
    expect(starts()).toBe(0);
  });
});
