import { describe, it, expect } from 'vitest';
import { reportIfCursorStuck } from '../src/utils/delta-cursor';
import { parseUpdatesCursor } from '../src/routes/saved';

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

// Checked on the cursor as it goes back over the wire, which is where #922 was.
describe('saved updates cursor round-trip', () => {
  const STAMP = 1_796_627_209_000;

  it("flags #922's encoding: a full page ending on a shared stamp resumed at stamp - 1", () => {
    const from = parseUpdatesCursor(String(STAMP - 1));
    expect(reportIfCursorStuck('saved-updates', from, parseUpdatesCursor(String(STAMP - 1)))).toBe(
      true
    );
  });

  it('passes the (stamp, id) cursor that replaced it', () => {
    const from = parseUpdatesCursor(String(STAMP - 1));
    expect(reportIfCursorStuck('saved-updates', from, parseUpdatesCursor(`${STAMP}:42`))).toBe(
      false
    );
    expect(
      reportIfCursorStuck(
        'saved-updates',
        parseUpdatesCursor(`${STAMP}:42`),
        parseUpdatesCursor(`${STAMP}:43`)
      )
    ).toBe(false);
  });

  it('reads a bare stamp as after all of that millisecond', () => {
    expect(parseUpdatesCursor(String(STAMP))).toEqual({
      updatedAt: STAMP,
      id: Number.MAX_SAFE_INTEGER,
    });
    expect(parseUpdatesCursor(null)).toEqual({ updatedAt: 0, id: Number.MAX_SAFE_INTEGER });
  });
});
