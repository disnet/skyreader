// Follow where a save came from: the pure half of the reader's Follow button
// (feed/FollowSource.svelte). Which site a page belongs to, which of the feeds
// found there to offer, whether the reader already follows it, and a small
// per-device memory of what discovery found, so reopening saves from the same
// site doesn't ask the feed proxy again.
import { privateFeedSignal } from '$lib/utils/privateFeed';
import type { Subscription } from '$lib/types';

/** A standard.site publication found on the page (the discover endpoint's). */
export interface FoundPublication {
  did: string;
  publicationUri: string;
  name: string;
  url?: string;
  iconUrl?: string;
}

/** What discovery found for a site: the publication, else a web feed, else nothing. */
export interface FoundSource {
  publication: FoundPublication | null;
  feedUrl: string | null;
}

// Hosts where a writer's site lives at a path, not the host: medium.com/@a and
// medium.com/@b are different sites. Mirrors services/followSites.ts.
const PATH_PLATFORMS = ['medium.com', 'write.as', 'substack.com'];

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/**
 * The site a page belongs to, as a key: its host without `www.`, plus the first
 * path segment on a platform that hosts many writers under one host. Null for
 * anything that isn't a web page (no URL, an upload, a mailto).
 */
export function followSiteKey(pageUrl: string | null | undefined): string | null {
  if (!pageUrl) return null;
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = bareHost(url.hostname);
  if (!host.includes('.')) return null;
  if (PATH_PLATFORMS.includes(host)) {
    const first = url.pathname.split('/').filter(Boolean)[0];
    return first ? `${host}/${first.toLowerCase()}` : null;
  }
  return host;
}

function isCommentsFeed(url: string): boolean {
  return /\/comments\/(feed|rss)|[?&]feed=comments/i.test(url);
}

/**
 * The feed to offer from the ones a page advertises: the first that isn't a
 * comments feed (an article page often lists its own comments feed) and doesn't
 * look private (a tokened feed belongs behind the Add dialog's own question).
 */
export function pickWebFeed(feeds: readonly string[]): string | null {
  return feeds.find((f) => !isCommentsFeed(f) && !privateFeedSignal(f)) ?? null;
}

/** A discover answer reduced to the one thing the button offers. */
export function foundSourceFrom(result: {
  feeds?: readonly string[] | null;
  standardSite?: FoundPublication | null;
}): FoundSource {
  const site = result.standardSite;
  return {
    publication: site
      ? {
          did: site.did,
          publicationUri: site.publicationUri,
          name: site.name,
          url: site.url,
          iconUrl: site.iconUrl,
        }
      : null,
    feedUrl: pickWebFeed(result.feeds ?? []),
  };
}

function urlSiteKey(url: string | undefined): string | null {
  return url ? followSiteKey(url) : null;
}

/**
 * The subscription the reader already has for this site, if any: one whose
 * site or feed is on the same site key, or (once discovery has answered) the
 * very feed or publication found there.
 *
 * The site-key match is skipped for a feed hosted elsewhere (feedburner, a
 * feeds.* subdomain) since it only compares keys; the found-source match below
 * catches those once discovery has run.
 */
export function findFollowing(
  subs: readonly Subscription[],
  siteKey: string,
  found?: FoundSource | null
): Subscription | undefined {
  return subs.find((s) => {
    if (found?.publication && s.feedUrl === found.publication.publicationUri) return true;
    if (found?.feedUrl && s.feedUrl === found.feedUrl) return true;
    return urlSiteKey(s.siteUrl) === siteKey || urlSiteKey(s.feedUrl) === siteKey;
  });
}

// --- Per-device memory of what discovery found -----------------------------

const CACHE_KEY = 'skyreader-follow-source:v1';
// A site that has a feed rarely loses it; one without rarely grows one. Same
// spans as the backend's site_feed_discovery cache.
export const FOUND_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const NONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Sites remembered; the oldest go first.
export const MAX_ENTRIES = 300;

interface CacheEntry extends FoundSource {
  at: number;
}

type CacheMap = Record<string, CacheEntry>;

function readMap(storage: Storage | undefined): CacheMap {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(CACHE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function hasSomething(found: FoundSource): boolean {
  return Boolean(found.publication || found.feedUrl);
}

/** What discovery last found for a site on this device, while it's fresh. */
export function readFoundSource(
  siteKey: string,
  now: number = Date.now(),
  storage: Storage | undefined = globalThis.localStorage
): FoundSource | undefined {
  const entry = readMap(storage)[siteKey];
  if (!entry || typeof entry.at !== 'number') return undefined;
  const ttl = hasSomething(entry) ? FOUND_TTL_MS : NONE_TTL_MS;
  if (now - entry.at > ttl) return undefined;
  return { publication: entry.publication ?? null, feedUrl: entry.feedUrl ?? null };
}

/** Remember what discovery found for a site (nothing found counts too). */
export function writeFoundSource(
  siteKey: string,
  found: FoundSource,
  now: number = Date.now(),
  storage: Storage | undefined = globalThis.localStorage
): void {
  if (!storage) return;
  const map = readMap(storage);
  map[siteKey] = { ...found, at: now };
  const keys = Object.keys(map);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => map[a].at - map[b].at)
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete map[k]);
  }
  try {
    storage.setItem(CACHE_KEY, JSON.stringify(map));
  } catch {
    // Storage full or blocked: discovery just runs again next time.
  }
}
