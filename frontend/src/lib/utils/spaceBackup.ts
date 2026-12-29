// The Settings rows for the reader's private space (docs/plans/SPACES_SAVES_SPIKE.md):
// how much of the reader's Saved list is in their private space on their PDS.
// Pure, so the copy is tested without the page.
import { formatResumeAt } from './backingExport';

export interface SpaceBackfillStatus {
  phase: 'scan' | 'settle' | 'write';
  written: number;
  deleted: number;
  /** saves another app wrote or edited in the space, brought into Skyreader */
  imported: number;
  pulled: number;
  /** saves removed here because another app deleted them there */
  removed: number;
  startedAt: number;
  finishedAt: number | null;
  /** epoch ms the next hop runs */
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
  /** when a pass last ran to the end; a pass under way after one is a routine look for changes */
  syncedAt?: number | null;
}

/** A save another app removed from the private space, in the trash for 30 days. */
export interface TrashedSave {
  rkey: string;
  url: string | null;
  title: string | null;
  savedAt: number | null;
  trashedAt: number;
  /** when it's deleted for good */
  expiresAt: number;
}

export interface SpaceBackup {
  backfill: SpaceBackfillStatus | null;
  /** saves that would be mirrored */
  total: number;
  /** of those, how many the space holds */
  backedUp: number;
  /** saves held in a Semble/Margin collection, which the private space skips (0 once unlinked) */
  excluded: number;
  /** whether this sign-in may write to the space at all */
  scopeGranted: boolean;
  /** the article text kept beside the saves (absent from an older backend) */
  snapshots?: ArticleTextSpace;
}

/** The article text in the private space: each save's first and latest capture. */
export interface ArticleTextSpace {
  run: {
    startedAt: number;
    finishedAt: number | null;
    nextRunAt: number;
    stalled: boolean;
    lastError: string | null;
  } | null;
  /** captures the space should hold */
  total: number;
  /** of those, how many it holds */
  stored: number;
  /** of those, how many the reader's PDS turned down (sent again on Try again) */
  refused?: number;
  /** bytes Skyreader keeps on the reader's PDS */
  bytes: number;
  /** captures larger than the reader's PDS takes */
  tooLarge: number;
  /** captures left out once the space reached Skyreader's cap */
  overCap: number;
  /** whether this sign-in may keep article text there */
  scopeGranted: boolean;
  /** the reader's PDFs and EPUBs: what would go there, whether or not it's on */
  files?: FilesSpace;
}

/** The reader's PDFs and EPUBs in the private space, when they turn it on. */
export interface FilesSpace {
  /** whether the reader turned it on */
  enabled: boolean;
  /** whether this sign-in may keep them there */
  scopeGranted: boolean;
  /** files that would go (all of them, within the limits) */
  total: number;
  /** of those, how many are there */
  stored: number;
  /** of those, how many the reader's PDS turned down */
  refused: number;
  /** bytes Skyreader keeps on the reader's PDS for them */
  bytes: number;
  /** bytes of the files that would go: what turning it on adds */
  wantedBytes: number;
  /** files larger than the reader's PDS takes */
  tooLarge: number;
  /** files left out once the space reached Skyreader's cap */
  overCap: number;
}

/** A line for the files, whose button may turn them on or off. */
export interface FilesLine extends SpaceBackupLine {
  /** the button turns keeping them there on or off, rather than starting a pass */
  turn?: 'on' | 'off';
}

export interface SpaceBackupLine {
  text: string;
  /** label for a button that starts a new pass, when one would help */
  action: string | null;
  /** the button asks for the space permission instead (a sign-in upgrade) */
  grant?: boolean;
}

function saves(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'save' : 'saves'}`;
}

/**
 * `refused`: the reader just tried to allow the backup and their PDS's sign-in
 * left the permission out (Skyreader then signs them in without it).
 */
export function spaceBackupLine(
  status: SpaceBackup,
  now = new Date(),
  refused = false
): SpaceBackupLine {
  const line = statusLine(status, now, refused);
  if (status.excluded > 0 && status.scopeGranted && status.backfill?.lastError !== 'unsupported') {
    const n = status.excluded;
    line.text += ` ${saves(n)} kept in a Semble or Margin collection ${n === 1 ? "isn't" : "aren't"} included.`;
  }
  return line;
}

function statusLine(status: SpaceBackup, now: Date, refused: boolean): SpaceBackupLine {
  const { backfill, total, backedUp, scopeGranted } = status;
  const missing = Math.max(0, total - backedUp);
  if (!scopeGranted && refused) {
    return {
      text: "Your account doesn't support a private space yet.",
      action: 'Try again',
      grant: true,
    };
  }
  if (!scopeGranted) {
    return {
      text: 'Skyreader needs your permission to use your private space.',
      action: 'Allow',
      grant: true,
    };
  }
  if (backfill?.lastError === 'unsupported') {
    // A PDS may gain support later; a new pass checks again.
    return { text: "Your account doesn't support a private space yet.", action: 'Check again' };
  }
  // With no saves here, a pass still reading the space may be bringing some back.
  const reading = backfill?.finishedAt === null && !backfill.stalled && backfill.phase !== 'write';
  if (total === 0 && !(reading && !backfill.syncedAt)) {
    return {
      text: 'Nothing here yet. Your saves go into your private space as you make them.',
      action: null,
    };
  }
  // A pass after one has finished is Skyreader looking for other apps' changes,
  // every half hour while the reader reads: with nothing missing and nothing
  // wrong, the line stays as it was rather than cycling through "Checking".
  const routine = !!backfill?.syncedAt && missing === 0 && !backfill.lastError;
  const running = backfill && backfill.finishedAt === null && !backfill.stalled && !routine;
  if (running) {
    const next = new Date(backfill.nextRunAt);
    // A pass is paced to the PDS's write budget, so it can wait an hour between hops.
    const waiting = next.getTime() - now.getTime() > 60_000;
    const resume = waiting ? ` around ${formatResumeAt(next, now)}` : ' shortly';
    // A failed hop records its error and backs off; it's retrying, not progressing.
    if (backfill.lastError) {
      return { text: `Copying hit an error. Trying again${resume}.`, action: null };
    }
    // Reading the space (and bringing in what other apps saved, edited or
    // deleted there) comes before the count is worth showing.
    if (backfill.phase !== 'write') {
      return { text: 'Checking what your private space holds…', action: null };
    }
    const counted = `Copying: ${backedUp.toLocaleString()} of ${saves(total)} in your private space.`;
    return {
      text: waiting ? `${counted} Continues around ${formatResumeAt(next, now)}.` : counted,
      action: null,
    };
  }
  if (missing === 0) {
    return {
      text:
        total === 1
          ? 'Your save is in your private space.'
          : `All ${saves(total)} are in your private space.`,
      action: null,
    };
  }
  if (backfill?.stalled) {
    return {
      text: `Copying stopped after repeated errors. ${saves(missing)} not in your private space yet.`,
      action: 'Try again',
    };
  }
  if (!backfill) {
    return { text: `${saves(missing)} not in your private space yet.`, action: 'Copy now' };
  }
  return {
    text: `${backedUp.toLocaleString()} of ${saves(total)} in your private space.`,
    action: 'Copy the rest',
  };
}

/**
 * The private subscriptions space, while Atmospheric sync is off: the reader's
 * feed list kept two ways in their own space. From `/api/sync/status`.
 */
export interface SubscriptionsSpace {
  status:
    | 'never'
    | 'running'
    | 'available'
    | 'missing'
    | 'unsupported'
    | 'denied'
    | 'rejected'
    | 'failed';
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  scopeGranted: boolean;
}

/**
 * The Settings line for it. `pending`: feeds with changes that haven't reached
 * the space yet. `refused`: as for `spaceBackupLine`. The action runs a sync
 * (the same "Check for changes" Atmospheric sync has), or with `grant`, asks
 * for the permission.
 */
export function subscriptionsSpaceLine(
  space: SubscriptionsSpace,
  pending: number,
  refused = false
): SpaceBackupLine {
  if (!space.scopeGranted && refused) {
    return {
      text: "Your account doesn't support a private space yet.",
      action: 'Try again',
      grant: true,
    };
  }
  if (!space.scopeGranted) {
    return {
      text: 'Skyreader needs your permission to use your private space.',
      action: 'Allow',
      grant: true,
    };
  }
  switch (space.status) {
    case 'unsupported':
      return { text: "Your account doesn't support a private space yet.", action: 'Check again' };
    case 'available':
      if (pending > 0) {
        return {
          text: `${pending} ${pending === 1 ? 'feed has' : 'feeds have'} changes that haven't reached your private space yet.`,
          action: 'Copy now',
        };
      }
      return { text: 'Your feed list is in your private space.', action: 'Check for changes' };
    case 'never':
    case 'running':
    case 'missing':
      return { text: 'Your feed list will be in your private space shortly.', action: 'Copy now' };
    default:
      return { text: "Copying didn't work last time.", action: 'Try again' };
  }
}

/**
 * The private highlights space (docs/plans/SPACES_HIGHLIGHTS.md): each highlight
 * as a Margin note in the reader's own space, kept two ways. From
 * `/api/spaces/highlights`.
 */
export interface HighlightsSpaceSync {
  phase: 'scan_notes' | 'scan_meta' | 'reconcile';
  written: number;
  deleted: number;
  imported: number;
  pulled: number;
  removed: number;
  startedAt: number;
  finishedAt: number | null;
  syncedAt: number | null;
  nextRunAt: number;
  stalled: boolean;
  lastError: string | null;
}

export interface HighlightsSpace {
  sync: HighlightsSpaceSync | null;
  /** highlights that can go to the space (on a page with a web address) */
  total: number;
  /** of those, how many the space holds */
  backedUp: number;
  /** highlights with no web address to point at: uploads, some feed items */
  excluded: number;
  scopeGranted: boolean;
}

function highlights(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'highlight' : 'highlights'}`;
}

/** The Settings line for it. `refused`: as for `spaceBackupLine`. */
export function highlightsSpaceLine(
  space: HighlightsSpace,
  now = new Date(),
  refused = false
): SpaceBackupLine {
  const line = highlightsStatusLine(space, now, refused);
  if (space.excluded > 0 && space.scopeGranted && space.sync?.lastError !== 'unsupported') {
    const n = space.excluded;
    line.text += ` ${highlights(n)} on uploaded files or pages with no web address ${n === 1 ? "isn't" : "aren't"} included.`;
  }
  return line;
}

function highlightsStatusLine(
  space: HighlightsSpace,
  now: Date,
  refused: boolean
): SpaceBackupLine {
  const { sync, total, backedUp, scopeGranted } = space;
  if (!scopeGranted) {
    return refused
      ? {
          text: "Your account doesn't support a private space yet.",
          action: 'Try again',
          grant: true,
        }
      : {
          text: 'Skyreader needs your permission to use your private space.',
          action: 'Allow',
          grant: true,
        };
  }
  if (sync?.lastError === 'unsupported') {
    return { text: "Your account doesn't support a private space yet.", action: 'Check again' };
  }
  const running = sync && sync.finishedAt === null && !sync.stalled;
  // Parked while the reader was signed out. Loading this line resumes it, so
  // it shows only when that couldn't: offer to ask again.
  if (running && sync.lastError === 'signed_out') {
    return { text: 'Copying paused while you were signed out.', action: 'Try again' };
  }
  if (running) {
    const next = new Date(sync.nextRunAt);
    const waiting = next.getTime() - now.getTime() > 60_000;
    const resume = waiting ? ` around ${formatResumeAt(next, now)}` : ' shortly';
    if (sync.lastError) {
      return { text: `Copying hit an error. Trying again${resume}.`, action: null };
    }
    const counted = `Copying: ${backedUp.toLocaleString()} of ${highlights(total)} in your private space.`;
    return {
      text: waiting ? `${counted} Continues around ${formatResumeAt(next, now)}.` : counted,
      action: null,
    };
  }
  if (sync?.stalled) {
    return { text: 'Copying stopped after repeated errors.', action: 'Try again' };
  }
  if (total === 0) {
    return {
      text: 'Nothing here yet. Your highlights go into your private space as you make them.',
      action: null,
    };
  }
  if (backedUp >= total) {
    return {
      text:
        total === 1
          ? 'Your highlight is in your private space.'
          : `All ${highlights(total)} are in your private space.`,
      action: 'Check for changes',
    };
  }
  return {
    text: `${backedUp.toLocaleString()} of ${highlights(total)} in your private space.`,
    action: 'Copy the rest',
  };
}

/**
 * The line over the trash in Settings: saves the reader deleted, or another app
 * removed from the private space, kept 30 days so the reader can put them back.
 */
export function savedTrashIntro(count: number): string {
  return count === 1
    ? '1 save, deleted by you or by an app you allow. It stays here for 30 days in case you want it back.'
    : `${count.toLocaleString()} saves, deleted by you or by an app you allow. Each stays here for 30 days in case you want it back.`;
}

/** What names a trashed save in that list: its title, else its link's site and path. */
export function trashedSaveLabel(save: Pick<TrashedSave, 'title' | 'url'>): string {
  if (save.title?.trim()) return save.title.trim();
  if (save.url) {
    try {
      const u = new URL(save.url);
      return `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
    } catch {
      return save.url;
    }
  }
  return 'Untitled save';
}

/** "740 KB", "4.2 MB": the size of what Skyreader keeps on the reader's PDS. */
export function formatStoredBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/**
 * The line under the saves' one about their article text, or null when there's
 * nothing to say (no saves with text, a PDS without Spaces, saves backed by
 * Semble or Margin, or a reader who hasn't allowed the space at all, whom the
 * saves' line already asks).
 */
export function articleTextLine(status: SpaceBackup, now = new Date()): SpaceBackupLine | null {
  const text = status.snapshots;
  if (!text || !status.scopeGranted) return null;
  if (text.run?.lastError === 'unsupported' || text.run?.lastError === 'backed') return null;
  if (!text.scopeGranted) {
    return {
      text: 'Their article text can go there too.',
      action: 'Allow',
      grant: true,
    };
  }
  if (text.total === 0 && text.tooLarge === 0 && text.overCap === 0) return null;
  const refused = text.refused ?? 0;
  const notes: string[] = [];
  if (text.tooLarge > 0) {
    const n = text.tooLarge;
    notes.push(
      `${n.toLocaleString()} ${n === 1 ? 'article' : 'articles'} too long for your account ${n === 1 ? 'stays' : 'stay'} on Skyreader.`
    );
  }
  if (text.overCap > 0) notes.push('It’s full, so the text of other saves stays on Skyreader.');
  if (refused > 0) {
    notes.push(
      `Your account turned down ${refused.toLocaleString()} ${refused === 1 ? 'article' : 'articles'}.`
    );
  }
  const tail = notes.length ? ` ${notes.join(' ')}` : '';
  const size = formatStoredBytes(text.bytes);
  const run = text.run;
  if (text.total === 0) {
    // Nothing fits: every capture is too long, or past the cap.
    return { text: notes.join(' '), action: null };
  }
  if (text.stored >= text.total) {
    return { text: `Their article text is there too (${size}).${tail}`, action: null };
  }
  if (run?.stalled) {
    return {
      text: `Copying article text stopped after repeated errors.${tail}`,
      action: 'Try again',
    };
  }
  const counted = `Article text: ${text.stored.toLocaleString()} of ${text.total.toLocaleString()} copied (${size}).`;
  if (run && run.finishedAt === null) {
    const next = new Date(run.nextRunAt);
    const waiting = next.getTime() - now.getTime() > 60_000;
    return {
      text: waiting
        ? `${counted} Continues around ${formatResumeAt(next, now)}.${tail}`
        : `${counted}${tail}`,
      action: null,
    };
  }
  return { text: `${counted}${tail}`, action: refused > 0 ? 'Try again' : 'Copy the rest' };
}

function files(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;
}

/**
 * The line for the reader's PDFs and EPUBs, under the article text's: an offer
 * to add them (with what they'd take of the reader's account), how far a copy
 * has got, or that they're there (with a way to take them out again). Null
 * where the article text's line has nothing to say, and for a reader with no
 * PDFs or EPUBs.
 */
export function filesLine(status: SpaceBackup, now = new Date()): FilesLine | null {
  const text = status.snapshots;
  const kept = text?.files;
  if (!text || !kept || !status.scopeGranted) return null;
  if (text.run?.lastError === 'unsupported' || text.run?.lastError === 'backed') return null;
  if (kept.total === 0 && kept.tooLarge === 0 && kept.overCap === 0 && kept.bytes === 0) {
    return null;
  }
  if (!kept.enabled && kept.bytes > 0) {
    // Turned off, and not yet taken out: that needs a sign-in that may write them.
    const size = formatStoredBytes(kept.bytes);
    if (kept.scopeGranted && text.run?.stalled) {
      return {
        text: `Taking your PDFs and EPUBs out stopped after repeated errors.`,
        action: 'Try again',
      };
    }
    return kept.scopeGranted
      ? { text: `Taking your PDFs and EPUBs out of there (${size} left).`, action: null }
      : {
          text: `Your PDFs and EPUBs are still there (${size}). Allow Skyreader to take them out.`,
          action: 'Allow',
          grant: true,
        };
  }
  if (!kept.enabled) {
    if (kept.total === 0) return null;
    return {
      text: `Your PDFs and EPUBs can go there too (${files(kept.total)}, ${formatStoredBytes(kept.wantedBytes)} of your account's storage).`,
      action: 'Add them',
      turn: 'on',
    };
  }
  if (!kept.scopeGranted) {
    return {
      text: 'Allow Skyreader to put your PDFs and EPUBs there.',
      action: 'Allow',
      grant: true,
    };
  }
  const notes: string[] = [];
  if (kept.tooLarge > 0) {
    notes.push(
      `${files(kept.tooLarge)} too large for your account ${kept.tooLarge === 1 ? 'stays' : 'stay'} on Skyreader.`
    );
  }
  if (kept.overCap > 0) notes.push('It’s full, so other files stay on Skyreader.');
  if (kept.refused > 0) notes.push(`Your account turned down ${files(kept.refused)}.`);
  const tail = notes.length ? ` ${notes.join(' ')}` : '';
  const size = formatStoredBytes(kept.bytes);
  if (kept.total === 0) return { text: notes.join(' '), action: 'Remove them', turn: 'off' };
  if (kept.stored >= kept.total) {
    return {
      text: `Your PDFs and EPUBs are there too (${size}).${tail}`,
      action: 'Remove them',
      turn: 'off',
    };
  }
  const run = text.run;
  const counted = `PDFs and EPUBs: ${kept.stored.toLocaleString()} of ${kept.total.toLocaleString()} copied (${size}).`;
  if (run?.stalled) {
    return { text: `Copying files stopped after repeated errors.${tail}`, action: 'Try again' };
  }
  if (run && run.finishedAt === null) {
    const next = new Date(run.nextRunAt);
    const waiting = next.getTime() - now.getTime() > 60_000;
    return {
      text: waiting
        ? `${counted} Continues around ${formatResumeAt(next, now)}.${tail}`
        : `${counted}${tail}`,
      action: null,
    };
  }
  return { text: `${counted}${tail}`, action: kept.refused > 0 ? 'Try again' : 'Copy the rest' };
}
