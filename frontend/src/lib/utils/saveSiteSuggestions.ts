// "Authors and publications you frequently read": the sites a reader has saved from again and
// again but doesn't follow, for Home to offer (feed/HomeSiteSuggestions). The
// pure half: which saves count, how they group into sites, and what the reader
// has waved away. The same site keys as the reader's Follow button
// (utils/followSource), so a site followed from either place counts for both.
import { followedSiteKeys, followSiteKey, isPageKey } from '$lib/utils/followSource';

// The page discovery looks at, and whose origin a follow records as the site:
// the save's own, except a Substack share link (open.substack.com/pub/ada/…),
// which stands for the publication it names.
function siteSampleUrl(key: string, url: string): string {
  try {
    if (new URL(url).hostname === 'open.substack.com') return `https://${key}/`;
  } catch {
    // Not a URL; the key would be null and the save skipped.
  }
  return url;
}
import type { SavedItem, Subscription } from '$lib/types';

/** Saves from one site before Home suggests following it. */
export const MIN_SAVES = 3;

export interface SiteCandidate {
  /** The site key (utils/followSource). */
  key: string;
  /** The newest save from the site: its page is where discovery looks. */
  sampleUrl: string;
  /** The host (or host and path, on a writers' platform), for a label until
   * discovery names the site. */
  domain: string;
  count: number;
  latestSavedAt: number;
}

/** A save of a web page, the kind the Follow button is offered on. */
export function isFollowableSave(save: SavedItem): boolean {
  return (
    Boolean(save.url) &&
    save.source !== 'upload' &&
    save.contentType !== 'pdf' &&
    save.contentType !== 'epub' &&
    save.contentType !== 'book'
  );
}

function savedAtMs(save: SavedItem): number {
  const t = Date.parse(save.savedAt);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Sites with at least `min` saves that the reader doesn't follow and hasn't
 * dismissed, most saved first (then most recently saved).
 */
export function siteCandidates(
  saves: readonly SavedItem[],
  subs: readonly Subscription[],
  dismissed: ReadonlySet<string>,
  min: number = MIN_SAVES
): SiteCandidate[] {
  const bySite = new Map<string, SiteCandidate>();
  for (const save of saves) {
    if (!isFollowableSave(save)) continue;
    const key = followSiteKey(save.url);
    if (!key || isPageKey(key) || dismissed.has(key)) continue;
    const at = savedAtMs(save);
    const seen = bySite.get(key);
    if (seen) {
      seen.count++;
      if (at > seen.latestSavedAt) {
        seen.latestSavedAt = at;
        seen.sampleUrl = siteSampleUrl(key, save.url);
      }
    } else {
      // The key names the site already: the bare host, a writer's path on a
      // platform (substack.com/@ada), a publication behind a share link.
      bySite.set(key, {
        key,
        sampleUrl: siteSampleUrl(key, save.url),
        domain: key,
        count: 1,
        latestSavedAt: at,
      });
    }
  }
  // Followed sites' keys once, not a scan of every source per site: a big
  // library has hundreds of sites and this runs whenever the saves change.
  const followedKeys = followedSiteKeys(subs);
  return [...bySite.values()]
    .filter((c) => c.count >= min && !followedKeys.has(c.key))
    .sort((a, b) => b.count - a.count || b.latestSavedAt - a.latestSavedAt);
}

// --- What the reader waved away -------------------------------------------

// Per account, like the Home snapshot and the Desk: one reader's "Not now"
// isn't another's.
const STORAGE_PREFIX = 'skyreader-site-suggestions:v1:';
const storageKey = (did: string) => `${STORAGE_PREFIX}${did}`;

/** Forget every account's dismissals on this device (sign-out). */
export function clearSiteSuggestionState(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // No storage to clear.
  }
}
/** "Not now" hides every suggestion for this long. */
export const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

interface DismissState {
  /** Site keys the reader said no to, for good. */
  dismissed: string[];
  /** Until when "Not now" hides the whole card (ms). */
  snoozedUntil: number;
}

function deviceStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** What this account waved away on this device. `storage` null: none to read. */
export function readDismissState(
  did: string,
  storage: Storage | null = deviceStorage()
): DismissState {
  const empty = { dismissed: [], snoozedUntil: 0 };
  if (!storage) return empty;
  try {
    const parsed = JSON.parse(storage.getItem(storageKey(did)) || '{}');
    return {
      dismissed: Array.isArray(parsed?.dismissed)
        ? parsed.dismissed.filter((k: unknown) => typeof k === 'string')
        : [],
      snoozedUntil: typeof parsed?.snoozedUntil === 'number' ? parsed.snoozedUntil : 0,
    };
  } catch {
    return empty;
  }
}

export function writeDismissState(
  did: string,
  state: DismissState,
  storage: Storage | null = deviceStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(storageKey(did), JSON.stringify(state));
  } catch {
    // Blocked or full: the suggestion comes back next visit, no worse than that.
  }
}
