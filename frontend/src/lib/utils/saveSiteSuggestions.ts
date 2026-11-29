// "Sites you keep saving from": the sites a reader has saved from again and
// again but doesn't follow, for Home to offer (feed/HomeSiteSuggestions). The
// pure half: which saves count, how they group into sites, and what the reader
// has waved away. The same site keys as the reader's Follow button
// (utils/followSource), so a site followed from either place counts for both.
import { findFollowing, followSiteKey, isPageKey } from '$lib/utils/followSource';
import type { SavedItem, Subscription } from '$lib/types';

/** Saves from one site before Home suggests following it. */
export const MIN_SAVES = 3;

export interface SiteCandidate {
  /** The site key (utils/followSource). */
  key: string;
  /** The newest save from the site: its page is where discovery looks. */
  sampleUrl: string;
  /** The bare host, for a label until discovery names the site. */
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
        seen.sampleUrl = save.url;
      }
    } else {
      let domain = key;
      try {
        domain = new URL(save.url).hostname.replace(/^www\./, '');
      } catch {
        // The key will do.
      }
      bySite.set(key, { key, sampleUrl: save.url, domain, count: 1, latestSavedAt: at });
    }
  }
  return [...bySite.values()]
    .filter((c) => c.count >= min && !findFollowing(subs, c.key))
    .sort((a, b) => b.count - a.count || b.latestSavedAt - a.latestSavedAt);
}

// --- What the reader waved away -------------------------------------------

const STORAGE_KEY = 'skyreader-site-suggestions:v1';
/** "Not now" hides every suggestion for this long. */
export const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

interface DismissState {
  /** Site keys the reader said no to, for good. */
  dismissed: string[];
  /** Until when "Not now" hides the whole card (ms). */
  snoozedUntil: number;
}

function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function readDismissState(storage: Storage | undefined = deviceStorage()): DismissState {
  const empty = { dismissed: [], snoozedUntil: 0 };
  if (!storage) return empty;
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || '{}');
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
  state: DismissState,
  storage: Storage | undefined = deviceStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Blocked or full: the suggestion comes back next visit, no worse than that.
  }
}
