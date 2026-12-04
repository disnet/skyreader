/**
 * The one-time "private backups" dialog, for readers who signed in before
 * sign-in asked for the space permissions (`SpacesIntroDialog`).
 *
 * Allow leaves the app to ask for them, so the account it was asked for is kept
 * here, and the next start on that account (wherever the grant came back to)
 * asks the backend to start every move.
 */

export type SpaceKind = 'saves' | 'subscriptions' | 'highlights';

/** `GET /api/spaces/intro`. */
export interface SpacesIntro {
  missing: SpaceKind[];
  dismissed: boolean;
  atmosphericSync: boolean;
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

/**
 * What the dialog names: the saves and highlights, and the feed list unless
 * Atmospheric sync already keeps it (publicly) in the reader's account.
 */
export function spacesIntroItems(intro: Pick<SpacesIntro, 'atmosphericSync'>): string {
  return intro.atmosphericSync ? 'saves and highlights' : 'saves, feed list and highlights';
}

/** The toast once back from allowing, or null to say nothing (the reader said no). */
export function spacesStartMessage(result: SpacesStart | null, refused: boolean): string | null {
  const started = result
    ? (['saves', 'subscriptions', 'highlights'] as const).filter((k) => result.started[k])
    : [];
  if (started.length > 0) {
    const names = { saves: 'saves', subscriptions: 'feed list', highlights: 'highlights' };
    const list = started.map((k) => names[k]);
    const joined =
      list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
    return `Private backup on. Your ${joined} will copy over in the background.`;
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
