// The Settings row for the atproto Spaces spike (docs/plans/SPACES_SAVES_SPIKE.md):
// how much of the reader's Saved list is in their private space on their PDS.
// Pure, so the copy is tested without the page.
import { formatResumeAt } from './backingExport';

export interface SpaceBackfillStatus {
  phase: 'scan' | 'write';
  written: number;
  deleted: number;
  startedAt: number;
  finishedAt: number | null;
  /** epoch ms the next hop runs */
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
}

export interface SpaceBackup {
  backfill: SpaceBackfillStatus | null;
  /** saves that would be mirrored */
  total: number;
  /** of those, how many the space holds */
  backedUp: number;
}

export interface SpaceBackupLine {
  text: string;
  /** label for a button that starts a new pass, when one would help */
  action: string | null;
}

function saves(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'save' : 'saves'}`;
}

export function spaceBackupLine(status: SpaceBackup, now = new Date()): SpaceBackupLine {
  const { backfill, total, backedUp } = status;
  const missing = Math.max(0, total - backedUp);
  if (backfill?.lastError === 'unsupported') {
    return { text: "Your PDS doesn't support private backups yet.", action: null };
  }
  if (total === 0) {
    return {
      text: 'Nothing to back up yet. Your saves will be backed up as you make them.',
      action: null,
    };
  }
  const running = backfill && backfill.finishedAt === null && !backfill.stalled;
  if (running) {
    const counted = `Backing up: ${backedUp.toLocaleString()} of ${saves(total)}.`;
    const next = new Date(backfill.nextRunAt);
    // A pass is paced to the PDS's write budget, so it can wait an hour between hops.
    const waiting = next.getTime() - now.getTime() > 60_000;
    return {
      text: waiting ? `${counted} Continues around ${formatResumeAt(next, now)}.` : counted,
      action: null,
    };
  }
  if (missing === 0) {
    return {
      text: total === 1 ? 'Your save is backed up.' : `All ${saves(total)} are backed up.`,
      action: null,
    };
  }
  if (backfill?.stalled) {
    return {
      text: `Backing up stopped after repeated errors. ${saves(missing)} not backed up yet.`,
      action: 'Try again',
    };
  }
  if (!backfill) {
    return { text: `${saves(missing)} not backed up yet.`, action: 'Back up now' };
  }
  return {
    text: `${backedUp.toLocaleString()} of ${saves(total)} backed up.`,
    action: 'Back up the rest',
  };
}
