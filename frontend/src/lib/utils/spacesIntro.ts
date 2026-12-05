/**
 * The ribbon asking readers who signed in before sign-in asked for the space
 * permissions to allow them (`stores/spacesPermission.svelte.ts`).
 *
 * Allow leaves the app to ask for them, so the account it was asked for is kept
 * here, and the next start on that account (wherever the grant came back to)
 * asks the backend to start every move.
 */

export type SpaceKind = 'saves' | 'subscriptions' | 'highlights';

/** `GET /api/spaces/intro`. */
export interface SpacesIntro {
  /** Every space the session lacks. */
  lacking: SpaceKind[];
  dismissed: boolean;
  /** The feed list is public on the reader's account. */
  atmosphericSync: boolean;
  /** 'skyreader', or the app whose public collection the Saved list is. */
  backingProvider: 'skyreader' | 'semble' | 'margin';
}

/** `POST /api/spaces/start`. */
export interface SpacesStart {
  started: Record<SpaceKind, boolean>;
  missing: SpaceKind[];
}

/** Ask (in the top ribbon) while the sign-in lacks a space and the reader hasn't dismissed it. */
export function shouldAskForSpaces(intro: SpacesIntro | null): boolean {
  return !!intro && !intro.dismissed && intro.lacking.length > 0;
}

const NAMES: Record<SpaceKind, string> = {
  saves: 'saves',
  subscriptions: 'feed list',
  highlights: 'highlights',
};
const ORDER: SpaceKind[] = ['saves', 'subscriptions', 'highlights'];

/** "saves", "saves and highlights", "saves, feed list and highlights". */
export function joinSpaces(kinds: SpaceKind[]): string {
  const list = ORDER.filter((k) => kinds.includes(k)).map((k) => NAMES[k]);
  return list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** The toast once back from allowing, or null to say nothing (the reader said no). */
export function spacesStartMessage(result: SpacesStart | null, refused: boolean): string | null {
  const started = result ? ORDER.filter((k) => result.started[k]) : [];
  if (started.length > 0) {
    return `Private backup on. Your ${joinSpaces(started)} will copy over in the background.`;
  }
  if (refused) {
    return 'Your account can’t keep private backups yet. Everything stays in Skyreader as before.';
  }
  return null;
}

const PENDING_KEY = 'skyreader:spaces-intro-pending';

/** Before leaving to allow: remember which account asked. */
export function markSpacesGrantPending(did: string): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ did }));
  } catch {
    // Storage blocked: the moves still start on their own triggers.
  }
}

/** Forget a pending grant (the ask never left the app). */
export function clearSpacesGrantPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Whether this account left to allow; taken once. Another account's waits for its own sign-in. */
export function takeSpacesGrantPending(did: string): boolean {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (raw === null) return false;
    let pending: { did?: unknown };
    try {
      pending = JSON.parse(raw);
    } catch {
      pending = { did: raw }; // An older build kept the bare DID.
    }
    if (pending.did !== did) return false;
    localStorage.removeItem(PENDING_KEY);
    return true;
  } catch {
    return false;
  }
}

const ANSWER_KEY = 'skyreader:spaces-intro-unsent';

/**
 * A dismissal the server didn't take (offline): kept per account so the
 * ribbon doesn't come back, and sent again on the next start.
 */
export function keepUnsentAnswer(did: string): void {
  try {
    localStorage.setItem(ANSWER_KEY, did);
  } catch {
    // Storage blocked: the ribbon may ask again.
  }
}

export function hasUnsentAnswer(did: string): boolean {
  try {
    return localStorage.getItem(ANSWER_KEY) === did;
  } catch {
    return false;
  }
}

export function clearUnsentAnswer(): void {
  try {
    localStorage.removeItem(ANSWER_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}
