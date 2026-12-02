import { describe, it, expect } from 'vitest';
import { spaceBackupLine, type SpaceBackfillStatus } from './spaceBackup';

const now = new Date('2026-12-02T10:00:00');
const pass = (over: Partial<SpaceBackfillStatus> = {}): SpaceBackfillStatus => ({
  phase: 'write',
  written: 0,
  deleted: 0,
  startedAt: now.getTime() - 1000,
  finishedAt: null,
  nextRunAt: now.getTime(),
  stalled: false,
  lastError: null,
  ...over,
});

describe('spaceBackupLine', () => {
  it('says everything is backed up', () => {
    expect(spaceBackupLine({ backfill: null, total: 3, backedUp: 3 }, now)).toEqual({
      text: 'All 3 saves are backed up.',
      action: null,
    });
    expect(spaceBackupLine({ backfill: null, total: 1, backedUp: 1 }, now).text).toBe(
      'Your save is backed up.'
    );
  });

  it('offers to start when nothing has run', () => {
    expect(spaceBackupLine({ backfill: null, total: 5, backedUp: 0 }, now)).toEqual({
      text: '5 saves not backed up yet.',
      action: 'Back up now',
    });
  });

  it('shows progress and when a paced pass resumes', () => {
    const line = spaceBackupLine(
      {
        backfill: pass({ nextRunAt: new Date('2026-12-02T11:00:00').getTime() }),
        total: 900,
        backedUp: 240,
      },
      now
    );
    expect(line.action).toBeNull();
    expect(line.text).toMatch(/^Backing up: 240 of 900 saves\. Continues around /);
    expect(spaceBackupLine({ backfill: pass(), total: 9, backedUp: 2 }, now).text).toBe(
      'Backing up: 2 of 9 saves.'
    );
  });

  it('offers a retry when a pass stalled', () => {
    expect(
      spaceBackupLine({ backfill: pass({ stalled: true }), total: 10, backedUp: 4 }, now)
    ).toEqual({
      text: 'Backing up stopped after repeated errors. 6 saves not backed up yet.',
      action: 'Try again',
    });
  });

  it('offers the rest after a finished pass with gaps', () => {
    expect(
      spaceBackupLine({ backfill: pass({ finishedAt: 1 }), total: 10, backedUp: 8 }, now)
    ).toEqual({ text: '8 of 10 saves backed up.', action: 'Back up the rest' });
  });

  it('says when the PDS has no spaces', () => {
    expect(
      spaceBackupLine(
        { backfill: pass({ finishedAt: 1, lastError: 'unsupported' }), total: 10, backedUp: 0 },
        now
      )
    ).toEqual({ text: "Your PDS doesn't support private backups yet.", action: null });
  });

  it('handles an empty Saved list', () => {
    expect(spaceBackupLine({ backfill: null, total: 0, backedUp: 0 }, now).action).toBeNull();
  });
});
