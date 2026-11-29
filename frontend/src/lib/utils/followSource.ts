// Follow where a save came from: the pure half of the reader's Follow button
// (feed/FollowSource.svelte). Which site a page belongs to, which of the feeds
// found there to offer, whether the reader already follows it, and a small
// per-device memory of what discovery found, so reopening saves from the same
// site doesn't ask the feed proxy again.
import { privateFeedSignal } from '$lib/utils/privateFeed';
import { feedUrlKey } from '$lib/services/subscriptionDedup';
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
const PAGE_PREFIX = 'page:';
// First path segments on those platforms that aren't a writer: the app's own
// pages and links (substack.com/home/post/…, substack.com/redirect/…, the
// app-link a Substack email sends, medium.com/p/…, medium.com/m/…).
const GENERIC_SEGMENTS = new Set([
  'p',
  'm',
  'home',
  'inbox',
  'post',
  'feed',
  'notes',
  'tag',
  'tags',
  'topic',
  'topics',
  'redirect',
  'app-link',
  'browse',
  'discover',
  'chat',
  'profile',
  'search',
  'subscribe',
  'account',
  'sign-in',
  'signin',
  'library',
  'activity',
  'settings',
  'me',
  'read',
  'api',
]);

// Links that only pass through on the way to the page: shorteners, and the
// click tracking newsletters wrap every link in. A save made from an email
// often keeps the tracked link, so a hundred saves from a dozen newsletters
// would all share link.mail.beehiiv.com. Each is its own page, never a site.
const REDIRECT_HOSTS = new Set([
  't.co',
  'bit.ly',
  'buff.ly',
  'ow.ly',
  'lnkd.in',
  'tinyurl.com',
  'goo.gl',
  'trib.al',
  'dlvr.it',
  'ift.tt',
  'flip.it',
  'mailchi.mp',
  'l.facebook.com',
  'lm.facebook.com',
  'out.reddit.com',
  'news.google.com',
  'apple.news',
  'l.instagram.com',
  'hubs.ly',
  'amzn.to',
  'eepurl.com',
  'feedproxy.google.com',
]);
// Hosts whose every subdomain is a mail provider's tracking or a mail
// client's link wrapping.
const REDIRECT_SUFFIXES = [
  'mail.beehiiv.com',
  'list-manage.com',
  'awstrack.me',
  'sendgrid.net',
  'mailgun.org',
  'hubspotlinks.com',
  'convertkit-mail.com',
  'convertkit-mail2.com',
  'kit-mail.com',
  'mcsv.net',
  'exacttarget.com',
  'exct.net',
  'rs6.net',
  'safelinks.protection.outlook.com',
  'urldefense.com',
  'urldefense.proofpoint.com',
];
// Campaign Monitor's tracking hosts: <sender>.createsend1.com and so on.
const CREATESEND = /(^|\.)createsend\d*\.com$/;
// The first label of a sender's own tracking subdomain. Plain enough names
// (link., links., e., t.) are also real sites' (link.springer.com, a
// links.substack.com roundup), so a three-label host needs an unmistakable
// one (click.example.com); the looser ones count only deeper down
// (elink835.www.garbageday.email, email.mg1.substack.com), where the first
// label can't be the site's own name, even under a co.uk-style suffix.
const TRACKING_LABEL_STRICT = /^(?:clicks?\d*|elink\d*|email\d*|trk|track(?:ing)?|ablink)$/;
const TRACKING_LABEL_LOOSE =
  /^(?:e?links?\d*|clicks?\d*|email\d*|e\d*|em\d*|t|trk|track(?:ing)?|url\d*|r|lnk|ablink|mg\d*)$/;
// Second-level labels of country suffixes (mg.co.za, abc.net.au): a
// three-label host under one is a site's bare name.
const COUNTRY_SLD = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu', 'or', 'ne', 'go']);
// Click-tracking paths, whatever the host (SendGrid's /ss/c/, SES's /CL0/,
// /ls/click, /wf/click).
const TRACKING_PATH = /^\/(?:ss\/c|cl0|ls\/click|wf\/click|track\/click)\//i;

function isRedirect(host: string, url: URL): boolean {
  if (REDIRECT_HOSTS.has(host) || CREATESEND.test(host)) return true;
  if (REDIRECT_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return true;
  // Gmail's own wrapping: google.com/url?q=…
  if (host === 'google.com' && url.pathname === '/url') return true;
  const labels = host.split('.');
  const first = labels[0];
  if (labels.length >= 4 && TRACKING_LABEL_LOOSE.test(first)) return true;
  if (labels.length === 3 && !COUNTRY_SLD.has(labels[1]) && TRACKING_LABEL_STRICT.test(first)) {
    return true;
  }
  return TRACKING_PATH.test(url.pathname);
}

// Hosts where one page says nothing about the next: each video, repo, thread or
// post is a different channel or person's. A key there is the page itself, so
// what one page offered is never offered on another, and following one
// channel never reads as following the host.
const SHARED_HOSTS = new Set([
  'youtube.com',
  'm.youtube.com',
  'youtu.be',
  'github.com',
  'gist.github.com',
  'bsky.app',
  'reddit.com',
  'old.reddit.com',
  'news.ycombinator.com',
  'twitter.com',
  'x.com',
  'dev.to',
  'vimeo.com',
  'tiktok.com',
  'instagram.com',
  'facebook.com',
  'linkedin.com',
  'threads.net',
  'mastodon.social',
  'wikipedia.org',
  'en.wikipedia.org',
  'arxiv.org',
  'archive.org',
  'web.archive.org',
]);

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/**
 * The site a page belongs to, as a key: its host without `www.`, plus the first
 * path segment on a platform that hosts many writers under one host. On a host
 * where every page is someone else's (SHARED_HOSTS, or a platform's app link)
 * or one a link only passes through (a shortener, a newsletter's click
 * tracking) it is the page itself, which `isPageKey` tells apart. Null for anything that
 * isn't a web page (no URL, an upload, a mailto).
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
  const pageKey = `${PAGE_PREFIX}${host}${url.pathname}${url.search}`;
  if (SHARED_HOSTS.has(host) || isRedirect(host, url)) return pageKey;
  // Substack's share links name the publication in the path:
  // open.substack.com/pub/<name>/p/… is <name>.substack.com.
  if (host === 'open.substack.com') {
    const [pub, name] = url.pathname.split('/').filter(Boolean);
    return pub === 'pub' && name ? `${name.toLowerCase()}.substack.com` : pageKey;
  }
  if (PATH_PLATFORMS.includes(host)) {
    const first = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
    if (!first) return null;
    return GENERIC_SEGMENTS.has(first) ? pageKey : `${host}/${first}`;
  }
  return host;
}

/** A key for one page rather than a site: name the source, not the host. */
export function isPageKey(key: string): boolean {
  return key.startsWith(PAGE_PREFIX);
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
  const key = url ? followSiteKey(url) : null;
  return key && !isPageKey(key) ? key : null;
}

function sameFeed(a: string | undefined, b: string): boolean {
  return Boolean(a) && feedUrlKey(a!) === feedUrlKey(b);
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
    if (found?.feedUrl && sameFeed(s.feedUrl, found.feedUrl)) return true;
    if (isPageKey(siteKey)) return false;
    return urlSiteKey(s.siteUrl) === siteKey || urlSiteKey(s.feedUrl) === siteKey;
  });
}

/** The site keys of every source, for checking many sites at once. */
export function followedSiteKeys(subs: readonly Subscription[]): Set<string> {
  const keys = new Set<string>();
  for (const s of subs) {
    const site = urlSiteKey(s.siteUrl);
    const feed = urlSiteKey(s.feedUrl);
    if (site) keys.add(site);
    if (feed) keys.add(feed);
  }
  return keys;
}

/** Forget what discovery found on this device (sign-out). */
export function clearFoundSources(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    // No storage to clear.
  }
}

// --- Per-device memory of what discovery found -----------------------------

const CACHE_KEY = 'skyreader-follow-source:v1';
// A site that has a feed rarely loses it; one without rarely grows one. A
// lookup that failed (a site blocking automated readers, the proxy down) is
// tried again sooner, but not on every open.
export const FOUND_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const NONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const FAILED_TTL_MS = 6 * 60 * 60 * 1000;
// Sites remembered; the oldest go first.
export const MAX_ENTRIES = 300;

interface CacheEntry extends FoundSource {
  at: number;
  failed?: boolean;
}

type CacheMap = Record<string, CacheEntry>;

/** localStorage, or nothing where reading it throws (storage blocked). */
function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function readMap(storage: Storage | undefined): CacheMap {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(CACHE_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const map: CacheMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object' && typeof (v as CacheEntry).at === 'number') {
        map[k] = v as CacheEntry;
      }
    }
    return map;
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
  storage: Storage | undefined = deviceStorage()
): FoundSource | undefined {
  const entry = readMap(storage)[siteKey];
  if (!entry) return undefined;
  const ttl = entry.failed ? FAILED_TTL_MS : hasSomething(entry) ? FOUND_TTL_MS : NONE_TTL_MS;
  if (now - entry.at > ttl) return undefined;
  return { publication: entry.publication ?? null, feedUrl: entry.feedUrl ?? null };
}

/**
 * Remember what discovery found for a site (nothing found counts too), or that
 * it failed (`failed`, kept for less long).
 */
export function writeFoundSource(
  siteKey: string,
  found: FoundSource | 'failed',
  now: number = Date.now(),
  storage: Storage | undefined = deviceStorage()
): void {
  if (!storage) return;
  const map = readMap(storage);
  map[siteKey] =
    found === 'failed'
      ? { publication: null, feedUrl: null, failed: true, at: now }
      : { ...found, at: now };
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
