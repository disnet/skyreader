import { describe, it, expect } from 'vitest';
import {
  articleTextLine,
  filesLine,
  formatStoredBytes,
  highlightsSpaceLine,
  savedTrashIntro,
  trashedSaveLabel,
  spaceBackupLine,
  subscriptionsSpaceLine,
  type ArticleTextSpace,
  type FilesSpace,
  type HighlightsSpace,
  type SpaceBackfillStatus,
  type SubscriptionsSpace,
} from './spaceBackup';

const now = new Date('2026-12-02T10:00:00');
const pass = (over: Partial<SpaceBackfillStatus> = {}): SpaceBackfillStatus => ({
  phase: 'write',
  written: 0,
  deleted: 0,
  imported: 0,
  pulled: 0,
  removed: 0,
  startedAt: now.getTime() - 1000,
  finishedAt: null,
  nextRunAt: now.getTime(),
  stalled: false,
  lastError: null,
  ...over,
});

describe('spaceBackupLine', () => {
  it('says everything is backed up', () => {
    expect(
      spaceBackupLine(
        { backfill: null, total: 3, backedUp: 3, excluded: 0, scopeGranted: true },
        now
      )
    ).toEqual({
      text: 'All 3 saves are in your private space.',
      action: null,
    });
    expect(
      spaceBackupLine(
        { backfill: null, total: 1, backedUp: 1, excluded: 0, scopeGranted: true },
        now
      ).text
    ).toBe('Your save is in your private space.');
  });

  it('says it is looking while a first pass may bring saves back', () => {
    const line = (backfill: SpaceBackfillStatus) =>
      spaceBackupLine({ backfill, total: 0, backedUp: 0, excluded: 0, scopeGranted: true }, now)
        .text;
    expect(line(pass({ phase: 'scan' }))).toBe('Checking what your private space holds…');
    expect(line(pass({ phase: 'write' }))).toMatch(/^Nothing here yet/);
    expect(line(pass({ phase: 'scan', syncedAt: 1 }))).toMatch(/^Nothing here yet/);
  });

  it('offers to start when nothing has run', () => {
    expect(
      spaceBackupLine(
        { backfill: null, total: 5, backedUp: 0, excluded: 0, scopeGranted: true },
        now
      )
    ).toEqual({
      text: '5 saves not in your private space yet.',
      action: 'Copy now',
    });
  });

  it('shows progress and when a paced pass resumes', () => {
    const line = spaceBackupLine(
      {
        backfill: pass({ nextRunAt: new Date('2026-12-02T11:00:00').getTime() }),
        total: 900,
        backedUp: 240,
        excluded: 0,
        scopeGranted: true,
      },
      now
    );
    expect(line.action).toBeNull();
    expect(line.text).toMatch(
      /^Copying: 240 of 900 saves in your private space\. Continues around /
    );
    expect(
      spaceBackupLine(
        { backfill: pass(), total: 9, backedUp: 2, excluded: 0, scopeGranted: true },
        now
      ).text
    ).toBe('Copying: 2 of 9 saves in your private space.');
  });

  it('offers a retry when a pass stalled', () => {
    expect(
      spaceBackupLine(
        {
          backfill: pass({ stalled: true }),
          total: 10,
          backedUp: 4,
          excluded: 0,
          scopeGranted: true,
        },
        now
      )
    ).toEqual({
      text: 'Copying stopped after repeated errors. 6 saves not in your private space yet.',
      action: 'Try again',
    });
  });

  it('offers the rest after a finished pass with gaps', () => {
    expect(
      spaceBackupLine(
        {
          backfill: pass({ finishedAt: 1 }),
          total: 10,
          backedUp: 8,
          excluded: 0,
          scopeGranted: true,
        },
        now
      )
    ).toEqual({ text: '8 of 10 saves in your private space.', action: 'Copy the rest' });
  });

  it('says when the PDS has no spaces', () => {
    expect(
      spaceBackupLine(
        {
          backfill: pass({ finishedAt: 1, lastError: 'unsupported' }),
          total: 10,
          backedUp: 0,
          excluded: 0,
          scopeGranted: true,
        },
        now
      )
    ).toEqual({ text: "Your account doesn't support a private space yet.", action: 'Check again' });
  });

  it('says a scan is checking rather than showing a count it is rebuilding', () => {
    expect(
      spaceBackupLine(
        {
          backfill: pass({ phase: 'scan' }),
          total: 10,
          backedUp: 0,
          excluded: 0,
          scopeGranted: true,
        },
        now
      )
    ).toEqual({ text: 'Checking what your private space holds…', action: null });
  });

  it("doesn't cycle through checking for a routine look for other apps' changes", () => {
    const status = (backedUp: number) => ({
      backfill: pass({ phase: 'scan', syncedAt: now.getTime() - 60_000 }),
      total: 10,
      backedUp,
      excluded: 0,
      scopeGranted: true,
    });
    expect(spaceBackupLine(status(10), now)).toEqual({
      text: 'All 10 saves are in your private space.',
      action: null,
    });
    // With saves missing, the pass is real work, and says so.
    expect(spaceBackupLine(status(4), now)).toEqual({
      text: 'Checking what your private space holds…',
      action: null,
    });
  });

  it('says a pass is retrying after an error', () => {
    const line = spaceBackupLine(
      {
        backfill: pass({ lastError: 'boom', nextRunAt: new Date('2026-12-02T16:00:00').getTime() }),
        total: 10,
        backedUp: 0,
        excluded: 0,
        scopeGranted: true,
      },
      now
    );
    expect(line.action).toBeNull();
    expect(line.text).toMatch(/^Copying hit an error\. Trying again around /);
  });

  it('asks for the permission instead of offering a pass that would fail', () => {
    expect(
      spaceBackupLine(
        { backfill: null, total: 5, backedUp: 0, excluded: 0, scopeGranted: false },
        now
      )
    ).toEqual({
      text: 'Skyreader needs your permission to use your private space.',
      action: 'Allow',
      grant: true,
    });
  });

  it('says which saves are left out', () => {
    expect(
      spaceBackupLine(
        { backfill: null, total: 3, backedUp: 3, excluded: 50, scopeGranted: true },
        now
      ).text
    ).toBe(
      "All 3 saves are in your private space. 50 saves kept in a Semble or Margin collection aren't included."
    );
  });

  it('handles an empty Saved list', () => {
    expect(
      spaceBackupLine(
        { backfill: null, total: 0, backedUp: 0, excluded: 0, scopeGranted: true },
        now
      ).action
    ).toBeNull();
  });

  it('says the PDS left the permission out when an Allow came back without it', () => {
    const line = spaceBackupLine(
      { backfill: null, total: 3, backedUp: 0, excluded: 0, scopeGranted: false },
      new Date(),
      true
    );
    expect(line).toEqual({
      text: "Your account doesn't support a private space yet.",
      action: 'Try again',
      grant: true,
    });
  });
});

describe('subscriptionsSpaceLine', () => {
  const space = (over: Partial<SubscriptionsSpace> = {}): SubscriptionsSpace => ({
    status: 'available',
    lastRunAt: 1,
    lastSuccessAt: 1,
    scopeGranted: true,
    ...over,
  });

  it('asks for the permission first', () => {
    expect(subscriptionsSpaceLine(space({ scopeGranted: false }), 0)).toEqual({
      text: 'Skyreader needs your permission to use your private space.',
      action: 'Allow',
      grant: true,
    });
    expect(subscriptionsSpaceLine(space({ scopeGranted: false }), 0, true).text).toBe(
      "Your account doesn't support a private space yet."
    );
  });

  it('says the list is backed up, or what has yet to reach it', () => {
    expect(subscriptionsSpaceLine(space(), 0).text).toBe(
      'Your feed list is in your private space.'
    );
    expect(subscriptionsSpaceLine(space(), 2).text).toBe(
      "2 feeds have changes that haven't reached your private space yet."
    );
  });

  it('names a PDS without Spaces, and a failed run', () => {
    expect(subscriptionsSpaceLine(space({ status: 'unsupported' }), 0).action).toBe('Check again');
    expect(subscriptionsSpaceLine(space({ status: 'failed' }), 0)).toEqual({
      text: "Copying didn't work last time.",
      action: 'Try again',
    });
    expect(subscriptionsSpaceLine(space({ status: 'never', lastSuccessAt: null }), 0).text).toBe(
      'Your feed list will be in your private space shortly.'
    );
  });
});

describe('highlightsSpaceLine', () => {
  const space = (over: Partial<HighlightsSpace> = {}): HighlightsSpace => ({
    sync: { ...pass(), phase: 'reconcile', syncedAt: null, finishedAt: now.getTime() },
    total: 3,
    backedUp: 3,
    excluded: 0,
    scopeGranted: true,
    ...over,
  });

  it('asks for the permission first', () => {
    expect(highlightsSpaceLine(space({ scopeGranted: false }), now)).toMatchObject({
      action: 'Allow',
      grant: true,
    });
    expect(highlightsSpaceLine(space({ scopeGranted: false }), now, true).text).toMatch(
      /doesn't support/
    );
  });

  it('offers to carry on a pass parked while signed out', () => {
    const parked = space({
      sync: {
        ...pass(),
        phase: 'reconcile',
        syncedAt: null,
        finishedAt: null,
        lastError: 'signed_out',
        nextRunAt: 8_640_000_000_000_000,
      },
    });
    expect(highlightsSpaceLine(parked, now)).toEqual({
      text: 'Copying paused while you were signed out.',
      action: 'Try again',
    });
  });

  it('counts what the backup holds', () => {
    expect(highlightsSpaceLine(space(), now).text).toBe(
      'All 3 highlights are in your private space.'
    );
    expect(highlightsSpaceLine(space({ backedUp: 1 }), now)).toEqual({
      text: '1 of 3 highlights in your private space.',
      action: 'Copy the rest',
    });
    expect(highlightsSpaceLine(space({ total: 0, backedUp: 0 }), now).action).toBeNull();
  });

  it('shows a pass under way, and one that stopped', () => {
    const running = space({ backedUp: 1, sync: { ...pass(), phase: 'reconcile', syncedAt: null } });
    expect(highlightsSpaceLine(running, now).text).toBe(
      'Copying: 1 of 3 highlights in your private space.'
    );
    const stalled = space({
      sync: { ...pass(), phase: 'reconcile', syncedAt: null, stalled: true },
    });
    expect(highlightsSpaceLine(stalled, now).action).toBe('Try again');
  });

  it('says which highlights stay out', () => {
    expect(highlightsSpaceLine(space({ excluded: 2 }), now).text).toBe(
      "All 3 highlights are in your private space. 2 highlights on uploaded files or pages with no web address aren't included."
    );
  });

  it('says when the PDS has no private backups', () => {
    const line = highlightsSpaceLine(
      space({
        sync: {
          ...pass(),
          phase: 'reconcile',
          syncedAt: null,
          finishedAt: 1,
          lastError: 'unsupported',
        },
      }),
      now
    );
    expect(line).toEqual({
      text: "Your account doesn't support a private space yet.",
      action: 'Check again',
    });
  });
});

describe('saved trash copy', () => {
  it('says how many another app removed, and for how long they stay', () => {
    expect(savedTrashIntro(1)).toBe(
      'Another app removed 1 save from your private space. It stays here for 30 days in case you want it back.'
    );
    expect(savedTrashIntro(3)).toMatch(/^Another app removed 3 saves .* want them back\.$/);
  });

  it('names a save by title, else by its link', () => {
    expect(trashedSaveLabel({ title: ' A title ', url: 'https://a.test/x' })).toBe('A title');
    expect(trashedSaveLabel({ title: null, url: 'https://a.test/x/y' })).toBe('a.test/x/y');
    expect(trashedSaveLabel({ title: '', url: 'https://a.test/' })).toBe('a.test');
    expect(trashedSaveLabel({ title: null, url: null })).toBe('Untitled save');
  });
});

describe('articleTextLine', () => {
  const saves = { backfill: null, total: 3, backedUp: 3, excluded: 0, scopeGranted: true };
  const text = (over: Partial<ArticleTextSpace> = {}): ArticleTextSpace => ({
    run: { startedAt: 0, finishedAt: 1, nextRunAt: 0, stalled: false, lastError: null },
    total: 3,
    stored: 3,
    bytes: 2.4 * 1024 * 1024,
    tooLarge: 0,
    overCap: 0,
    scopeGranted: true,
    ...over,
  });

  it('says the text is there, with what it takes', () => {
    expect(articleTextLine({ ...saves, snapshots: text() }, now)).toEqual({
      text: 'Their article text is there too (2.4 MB).',
      action: null,
    });
  });

  it('asks for the permission when only the saves were allowed', () => {
    expect(articleTextLine({ ...saves, snapshots: text({ scopeGranted: false }) }, now)).toEqual({
      text: 'Their article text can go there too.',
      action: 'Allow',
      grant: true,
    });
  });

  it('says nothing without the saves’ permission, Spaces, or text, or for an older backend', () => {
    expect(articleTextLine({ ...saves, scopeGranted: false, snapshots: text() }, now)).toBeNull();
    const unsupported = text({
      run: { startedAt: 0, finishedAt: 1, nextRunAt: 0, stalled: false, lastError: 'unsupported' },
    });
    expect(articleTextLine({ ...saves, snapshots: unsupported }, now)).toBeNull();
    expect(articleTextLine({ ...saves, snapshots: text({ total: 0, stored: 0 }) }, now)).toBeNull();
    expect(
      articleTextLine({ ...saves, snapshots: text({ total: 0, stored: 0, tooLarge: 1 }) }, now)
    ).toEqual({ text: '1 article too long for your account stays on Skyreader.', action: null });
    expect(articleTextLine(saves, now)).toBeNull();
  });

  it('counts a pass under way, and says when it carries on', () => {
    const running = text({
      stored: 1,
      bytes: 300 * 1024,
      run: {
        startedAt: 0,
        finishedAt: null,
        nextRunAt: now.getTime() + 3_600_000,
        stalled: false,
        lastError: null,
      },
    });
    expect(articleTextLine({ ...saves, snapshots: running }, now)?.text).toMatch(
      /^Article text: 1 of 3 copied \(300 KB\)\. Continues around /
    );
  });

  it('names what stays on Skyreader', () => {
    expect(
      articleTextLine({ ...saves, snapshots: text({ tooLarge: 1, overCap: 4 }) }, now)?.text
    ).toBe(
      'Their article text is there too (2.4 MB). 1 article too long for your account stays on Skyreader. It’s full, so the text of other saves stays on Skyreader.'
    );
  });

  it('offers Try again for what the account turned down', () => {
    expect(articleTextLine({ ...saves, snapshots: text({ stored: 2, refused: 1 }) }, now)).toEqual({
      text: 'Article text: 2 of 3 copied (2.4 MB). Your account turned down 1 article.',
      action: 'Try again',
    });
  });

  it('formats sizes', () => {
    expect(formatStoredBytes(10)).toBe('1 KB');
    expect(formatStoredBytes(740 * 1024)).toBe('740 KB');
    expect(formatStoredBytes(42 * 1024 * 1024)).toBe('42 MB');
  });
});

describe('filesLine', () => {
  const saves = { backfill: null, total: 3, backedUp: 3, excluded: 0, scopeGranted: true };
  const kept = (over: Partial<FilesSpace> = {}): FilesSpace => ({
    enabled: true,
    scopeGranted: true,
    total: 2,
    stored: 2,
    refused: 0,
    bytes: 12 * 1024 * 1024,
    wantedBytes: 12 * 1024 * 1024,
    tooLarge: 0,
    overCap: 0,
    ...over,
  });
  const status = (files: FilesSpace, run: Partial<NonNullable<ArticleTextSpace['run']>> = {}) => ({
    ...saves,
    snapshots: {
      run: { startedAt: 0, finishedAt: 1, nextRunAt: 0, stalled: false, lastError: null, ...run },
      total: 1,
      stored: 1,
      bytes: 1,
      tooLarge: 0,
      overCap: 0,
      scopeGranted: true,
      files,
    },
  });

  it('offers to add them, with what they take of the account', () => {
    expect(filesLine(status(kept({ enabled: false, stored: 0, bytes: 0 })), now)).toEqual({
      text: "Your PDFs and EPUBs can go there too (2 files, 12 MB of your account's storage).",
      action: 'Add them',
      turn: 'on',
    });
  });

  it('says they are there, with a way to take them out', () => {
    expect(filesLine(status(kept()), now)).toEqual({
      text: 'Your PDFs and EPUBs are there too (12 MB).',
      action: 'Remove them',
      turn: 'off',
    });
  });

  it('asks for the permission once they are on', () => {
    expect(filesLine(status(kept({ scopeGranted: false })), now)).toMatchObject({
      action: 'Allow',
      grant: true,
    });
  });

  it('counts a copy under way, and notes what stays on Skyreader', () => {
    expect(
      filesLine(status(kept({ stored: 1, tooLarge: 1 }), { finishedAt: null, nextRunAt: 0 }), now)
    ).toEqual({
      text: 'PDFs and EPUBs: 1 of 2 copied (12 MB). 1 file too large for your account stays on Skyreader.',
      action: null,
    });
  });

  it('says files turned off are still there until they are taken out', () => {
    expect(filesLine(status(kept({ enabled: false, bytes: 3 * 1024 * 1024 })), now)).toEqual({
      text: 'Taking your PDFs and EPUBs out of there (3.0 MB left).',
      action: null,
    });
    expect(
      filesLine(status(kept({ enabled: false, scopeGranted: false, bytes: 3 * 1024 * 1024 })), now)
    ).toMatchObject({ action: 'Allow', grant: true });
  });

  it('says nothing for a reader with no PDFs or EPUBs, or an older backend', () => {
    expect(filesLine(status(kept({ total: 0, stored: 0, bytes: 0 })), now)).toBeNull();
    expect(
      filesLine({ ...saves, snapshots: { ...status(kept()).snapshots, files: undefined } }, now)
    ).toBeNull();
  });
});
