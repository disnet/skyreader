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
  /** Every space the session lacks. */
  lacking: SpaceKind[];
  dismissed: boolean;
  /** The feed list is public on the reader's account. */
  atmosphericSync: boolean;
  /** 'skyreader', or the app whose public collection the Saved list is. */
  backingProvider: 'skyreader' | 'semble' | 'margin';
}

/** What the reader picks for each public choice: switch to the private backup, or keep it. */
export interface SpacesChoices {
  feedList: 'private' | 'public';
  saves: 'private' | 'public';
}

/** The recommendation: the private backup for both. */
export const RECOMMENDED_CHOICES: SpacesChoices = { feedList: 'private', saves: 'private' };
const KEEP_AS_IS: SpacesChoices = { feedList: 'public', saves: 'public' };

/**
 * The dialog opens on what the reader has now: a switch is theirs to make, with
 * the private backup marked as recommended beside it.
 */
export function currentChoices(intro: SpacesIntro): SpacesChoices {
  const current = publicChoices(intro);
  return {
    feedList: current.feedList ? 'public' : 'private',
    saves: current.saves ? 'public' : 'private',
  };
}

/** The public choices the reader has today, which the dialog offers to switch. */
export function publicChoices(intro: SpacesIntro): { feedList: boolean; saves: boolean } {
  return { feedList: intro.atmosphericSync, saves: intro.backingProvider !== 'skyreader' };
}

/**
 * The spaces a grant would fill, given the choices: saves only while they're
 * Skyreader's own (a Semble/Margin collection isn't mirrored), the feed list
 * only with Atmospheric sync off (on, it's in the public repo).
 */
export function spacesToGrant(intro: SpacesIntro, choices: SpacesChoices): SpaceKind[] {
  const current = publicChoices(intro);
  return intro.lacking.filter(
    (kind) =>
      (kind !== 'saves' || !current.saves || choices.saves === 'private') &&
      (kind !== 'subscriptions' || !current.feedList || choices.feedList === 'private')
  );
}

/** What the choices switch from public to private. */
export function switchedToPrivate(intro: SpacesIntro, choices: SpacesChoices): SpaceKind[] {
  const current = publicChoices(intro);
  return [
    ...(current.saves && choices.saves === 'private' ? (['saves'] as const) : []),
    ...(current.feedList && choices.feedList === 'private' ? (['subscriptions'] as const) : []),
  ];
}

/**
 * What a switch did, said plainly. Neither takes back what's already public:
 * the feed list's records stay on the reader's account, and the collection
 * keeps the saves it holds.
 */
export function switchedMessage(kinds: SpaceKind[], providerName: string): string | null {
  const parts: string[] = [];
  if (kinds.includes('saves')) {
    parts.push(`Your saves aren’t linked to ${providerName} now; it keeps what it already has.`);
  }
  if (kinds.includes('subscriptions')) {
    parts.push('Your feed list no longer syncs publicly; what’s already on your account stays.');
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/** `POST /api/spaces/start`. */
export interface SpacesStart {
  started: Record<SpaceKind, boolean>;
  missing: SpaceKind[];
}

/**
 * Ask once, while there's something to offer: a space a grant would fill as
 * things stand, or a public choice that a private backup could replace.
 */
export function shouldOfferSpacesIntro(intro: SpacesIntro | null): boolean {
  if (!intro || intro.dismissed) return false;
  const current = publicChoices(intro);
  return current.feedList || current.saves || spacesToGrant(intro, KEEP_AS_IS).length > 0;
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

/**
 * Before leaving to allow: remember which account asked, and the switches it
 * chose. They're made only once the grant is back, so a refused grant changes
 * nothing.
 */
export function markSpacesGrantPending(did: string, switches: SpaceKind[] = []): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ did, switches }));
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

/**
 * The switches this account chose before leaving to allow, or null when it
 * didn't leave to allow. Taken once.
 */
export function takeSpacesGrantPending(did: string): SpaceKind[] | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (raw === null) return null;
    let pending: { did?: unknown; switches?: unknown };
    try {
      pending = JSON.parse(raw);
    } catch {
      pending = { did: raw }; // An older build kept the bare DID.
    }
    // Only this account's: another account's grant waits for its own sign-in.
    if (pending.did !== did) return null;
    localStorage.removeItem(PENDING_KEY);
    const switches = Array.isArray(pending.switches) ? pending.switches : [];
    return ORDER.filter((k) => switches.includes(k));
  } catch {
    return null;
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
