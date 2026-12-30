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

/** What the reader picks for the feed list and the saves: the private space, or public. */
export interface SpacesChoices {
  feedList: 'private' | 'public';
  saves: 'private' | 'public';
}

/** What's public today, which the dialog opens on. */
export function publicChoices(intro: SpacesIntro): { feedList: boolean; saves: boolean } {
  return { feedList: intro.atmosphericSync, saves: intro.backingProvider !== 'skyreader' };
}

/** Whether there's a public choice to offer once the grant is back. */
export function hasPublicChoice(intro: SpacesIntro | null): boolean {
  if (!intro) return false;
  const current = publicChoices(intro);
  return current.feedList || current.saves;
}

/**
 * The dialog opens on what the reader has now, public or private: a switch
 * either way is theirs to make, with the private space recommended for the feed
 * list.
 */
export function currentChoices(intro: SpacesIntro): SpacesChoices {
  const current = publicChoices(intro);
  return {
    feedList: current.feedList ? 'public' : 'private',
    saves: current.saves ? 'public' : 'private',
  };
}

/** What the choices switch from public to private. */
export function switchedToPrivate(intro: SpacesIntro, choices: SpacesChoices): SpaceKind[] {
  const current = publicChoices(intro);
  return [
    ...(current.saves && choices.saves === 'private' ? (['saves'] as const) : []),
    ...(current.feedList && choices.feedList === 'private' ? (['subscriptions'] as const) : []),
  ];
}

/** What the choices switch from private to public. */
export function switchedToPublic(intro: SpacesIntro, choices: SpacesChoices): SpaceKind[] {
  const current = publicChoices(intro);
  return [
    ...(!current.saves && choices.saves === 'public' ? (['saves'] as const) : []),
    ...(!current.feedList && choices.feedList === 'public' ? (['subscriptions'] as const) : []),
  ];
}

/**
 * Which groups the dialog shows: each for a space the grant holds (whose
 * private option would be real), whatever the reader has now.
 */
export function dialogGroups(intro: SpacesIntro): { feedList: boolean; saves: boolean } {
  const granted = grantedSpaces(intro);
  return { feedList: granted.includes('subscriptions'), saves: granted.includes('saves') };
}

/**
 * What a switch did, said plainly. Neither takes back what's already public:
 * the feed list's records stay on the reader's account, and the collection
 * keeps the saves it holds.
 */
export function switchedMessage(
  kinds: SpaceKind[],
  providerName: string,
  madePublic: SpaceKind[] = []
): string | null {
  const parts: string[] = [];
  if (madePublic.includes('subscriptions')) {
    parts.push('Your feed list is public now.');
  }
  if (kinds.includes('saves')) {
    parts.push(
      `Only you can see your saves here now. The collection on ${providerName} stays public.`
    );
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

/** The spaces the sign-in holds, in the order the copy names them. */
export function grantedSpaces(intro: SpacesIntro): SpaceKind[] {
  return ORDER.filter((k) => !intro.lacking.includes(k));
}

/**
 * Back from allowing, the dialog opens once for every reader whose grant came
 * back with a space: it says what goes into it, and offers the feed list and
 * the saves either way, private or public.
 */
export function shouldShowSpacesDialog(intro: SpacesIntro | null): boolean {
  return !!intro && grantedSpaces(intro).length > 0;
}

/** "saves", "saves and highlights", "saves, feed list and highlights". */
export function joinSpaces(kinds: SpaceKind[]): string {
  const list = ORDER.filter((k) => kinds.includes(k)).map((k) => NAMES[k]);
  return list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
}

/** The toast once back from allowing, or null to say nothing (the reader said no). */
export function spacesStartMessage(result: SpacesStart | null, refused: boolean): string | null {
  const started = result ? ORDER.filter((k) => result.started[k]) : [];
  if (started.length > 0) {
    return `Your private space is on. Your ${joinSpaces(started)} will copy over in the background.`;
  }
  if (refused) {
    return 'Your account doesn’t support a private space yet. Everything stays in Skyreader as before.';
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

/** Forget a pending grant: finished, or the ask never left the app. */
export function clearSpacesGrantPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/**
 * Whether this account left to allow. Another account's waits for its own
 * sign-in. Kept until `clearSpacesGrantPending` (once the reader has made their
 * choices and the backup started), so a reload before then asks again.
 */
export function spacesGrantPending(did: string): boolean {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (raw === null) return false;
    let pending: { did?: unknown };
    try {
      pending = JSON.parse(raw);
    } catch {
      pending = { did: raw }; // An older build kept the bare DID.
    }
    return pending.did === did;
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
