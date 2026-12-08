import { describe, it, expect } from 'vitest';
import { reportIfCursorStuck } from '../src/utils/delta-cursor';

// A page that says there's more and hands back a cursor that isn't past the one
// it was asked from makes the client ask for the same page forever (#922).
describe('reportIfCursorStuck', () => {
  it('stays quiet when the cursor moves forward', () => {
    expect(reportIfCursorStuck('labels', { updatedAt: 10, id: 5 }, { updatedAt: 11, id: 1 })).toBe(
      false
    );
    expect(reportIfCursorStuck('labels', { updatedAt: 10, id: 5 }, { updatedAt: 10, id: 6 })).toBe(
      false
    );
  });

  it('reports a cursor that stays put or goes back', () => {
    expect(
      reportIfCursorStuck('saved-updates', { updatedAt: 10, id: 5 }, { updatedAt: 10, id: 5 })
    ).toBe(true);
    expect(
      reportIfCursorStuck('saved-updates', { updatedAt: 10, id: 5 }, { updatedAt: 9, id: 99 })
    ).toBe(true);
  });
});
