/**
 * The one-time "private backups" dialog, for readers who signed in before
 * sign-in asked for the space permissions (`SpacesIntroDialog`).
 *
 * Allow leaves the app to ask for them, so the account it was asked for is kept
 * here, and the next start on that account (wherever the grant came back to)
 * asks the backend to start every move.
 */

export type SpaceKind = 'saves' | 'subscriptions' | 'highlights';

/** `GET /api/spaces/intro`. `missing`: the spaces a grant would move something into. */
export interface SpacesIntro {
  missing: SpaceKind[];
  dismissed: boolean;
}

/** `POST /api/spaces/start`. */
export interface SpacesStart {
  started: Record<SpaceKind, boolean>;
  missing: SpaceKind[];
}

/** Ask only while something is missing and the reader hasn't answered. */
export function shouldOfferSpacesIntro(intro: SpacesIntro | null): boolean {
  return !!intro && intro.missing.length > 0 && !intro.dismissed;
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
    localStorage.setItem(PENDING_KEY, did);
  } catch {
    // Storage blocked: the moves still start on their own triggers.
  }
}

/** Forget a pending grant (the reader said Not now instead). */
export function clearSpacesGrantPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** Whether this account came back from allowing; clears it either way. */
export function takeSpacesGrantPending(did: string): boolean {
  try {
    const pending = localStorage.getItem(PENDING_KEY);
    if (pending === null) return false;
    // Only this account's: another account's grant waits for its own sign-in.
    if (pending !== did) return false;
    localStorage.removeItem(PENDING_KEY);
    return true;
  } catch {
    return false;
  }
}

const ANSWER_KEY = 'skyreader:spaces-intro-unsent';

/**
 * An answer the server didn't take (offline): kept per account so the dialog
 * doesn't come back, and sent again on the next start.
 */
export function keepUnsentAnswer(did: string): void {
  try {
    localStorage.setItem(ANSWER_KEY, did);
  } catch {
    // Storage blocked: the dialog may ask again.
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
