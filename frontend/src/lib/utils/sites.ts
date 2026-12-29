// Feeds by site: the page is made of the sites the reader follows, each with its
// latest few posts, rather than of posts (docs in frontend/.claude/rules/feeds-by-site.md). What
// `GET /api/sites` sends (backend/src/services/sites.ts), and the rules for what
// shows: the iPhone app has the same ones, in SkyreaderKit's Feeds.swift.

/** Keeps posts off the page: words in the title, or fewer words than this. */
export type SiteRule = { title: string } | { under: number };

export interface SitePost {
  /** What its labels go under: a feed item's guid, or a document's record uri. */
  id: string;
  url: string | null;
  title: string;
  author: string | null;
  /** Its first lines, as text. */
  excerpt: string;
  image: string | null;
  /** Epoch ms. */
  publishedAt: number;
  /** Null when not known. */
  words: number | null;
  read: boolean;
  /** By hand. */
  hidden: boolean;
  /** What's in it that the reader asked to be warned of. */
  warning: string | null;
}

/** How much space a site has: none (off the page), a line, some, or lots. */
export type Room = 0 | 1 | 2 | 3;

export interface Site {
  /** The subscription's. */
  rkey: string;
  kind: 'feed' | 'document';
  title: string;
  siteUrl: string | null;
  icon: string | null;
  folder: string | null;
  room: Room;
  rules: SiteRule[];
  /** Its latest, newest first. */
  posts: SitePost[];
}

/** What the server takes. */
export const MAX_RULES = 20;
const MAX_RULE_TITLE = 100;

/** How many of a site's posts are on the page. */
export function postsInRoom(room: Room): number {
  return room === 0 ? 0 : room === 1 ? 1 : 3;
}

/** The rule for what the reader typed, or null for nothing. */
export function titleRule(typed: string): SiteRule | null {
  const title = typed.trim().slice(0, MAX_RULE_TITLE).trim();
  return title ? { title } : null;
}

export function ruleHides(rule: SiteRule, post: SitePost): boolean {
  if ('title' in rule) return post.title.toLowerCase().includes(rule.title.toLowerCase());
  // One of unknown length may be a long one.
  return post.words !== null && post.words < rule.under;
}

export function ruleName(rule: SiteRule): string {
  return 'title' in rule
    ? `Title has “${rule.title}”`
    : `Under ${rule.under.toLocaleString()} words`;
}

export function sameRule(a: SiteRule, b: SiteRule): boolean {
  return 'title' in a
    ? 'title' in b && a.title.toLowerCase() === b.title.toLowerCase()
    : 'under' in b && a.under === b.under;
}

/** Why a post isn't on the page, or null when it is. */
export function hiddenBy(site: Pick<Site, 'rules'>, post: SitePost): 'hand' | SiteRule | null {
  if (post.hidden) return 'hand';
  return site.rules.find((rule) => ruleHides(rule, post)) ?? null;
}

export function visiblePosts(site: Site): SitePost[] {
  return site.posts.filter((post) => hiddenBy(site, post) === null);
}

/**
 * How a post's title starts, if others of its site's do too and none has those
 * words further on: "Open thread:". Hiding every one like it then hides no more
 * than it says.
 */
export function sharedOpening(site: Site, post: SitePost): string | null {
  const colon = post.title.indexOf(':');
  if (site.rules.length >= MAX_RULES || colon < 4 || colon > 30) return null;
  const opening = post.title.slice(0, colon + 1);
  const alike = site.posts.filter((p) => p.id !== post.id && ruleHides({ title: opening }, p));
  return alike.length > 0 && alike.every((p) => p.title.startsWith(opening)) ? opening : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export interface SiteGroup {
  title: string;
  sites: Site[];
}

/**
 * The sites with room on the page and something to show, the one with the newest
 * post first, divided by when that was: since the last visit ended (`marker`),
 * this week, or before.
 */
export function groupSites(
  sites: readonly Site[],
  marker: number | null,
  now = Date.now()
): SiteGroup[] {
  const shown = sites
    .flatMap((site) => {
      const latest = site.room === 0 ? undefined : visiblePosts(site)[0];
      return latest ? [{ site, at: latest.publishedAt }] : [];
    })
    .sort((a, b) => b.at - a.at || (a.site.rkey < b.site.rkey ? -1 : 1));
  const since = marker ?? Infinity;
  const week = now - 7 * DAY_MS;
  const groups: SiteGroup[] = [];
  const add = (title: string, entries: typeof shown) => {
    if (entries.length > 0) groups.push({ title, sites: entries.map((e) => e.site) });
  };
  add(
    marker === null ? '' : `Since ${visitTime(marker, now) ?? 'you were last here'}`,
    shown.filter((e) => e.at > since)
  );
  const rest = shown.filter((e) => e.at <= since);
  add(
    groups.length === 0 ? 'This week' : 'Earlier this week',
    rest.filter((e) => e.at > week)
  );
  add(
    'A while ago',
    rest.filter((e) => e.at <= week)
  );
  return groups;
}

/** How one would say when the last visit was. Null if that's a week ago or more. */
function visitTime(at: number, now: number): string | null {
  const midnight = (time: number) => {
    const day = new Date(time);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  };
  // Rounded: a day is 23 or 25 hours long when the clocks change.
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  const hour = new Date(at).getHours();
  if (days <= 0) return hour < 4 ? 'last night' : 'earlier today';
  if (days === 1) return hour >= 18 ? 'last night' : 'yesterday';
  if (days < 7) return new Date(at).toLocaleDateString('en-US', { weekday: 'long' });
  return null;
}

/** By name, as on a shelf: "The" doesn't count. */
export function sitesByName(sites: readonly Site[]): Site[] {
  const name = (site: Site) => site.title.replace(/^the\s+/i, '');
  return [...sites].sort((a, b) =>
    name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' })
  );
}

/** In as little room as there is: "5m", "3h", "2d", and then the day. */
export function postAge(at: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;
  const day = new Date(at);
  return day.toLocaleDateString(
    'en-US',
    day.getFullYear() === new Date(now).getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', year: 'numeric' }
  );
}

/** By `Room`. */
export const ROOM_NAMES = ['None', 'A line', 'Some', 'Lots'];

/** What each shows, in words: by `Room`, and as `postsInRoom` and SiteCard have it. */
export const ROOM_MEANINGS = [
  'Nothing. You still follow it, and List still shows its posts.',
  'Its newest title.',
  'Its three newest titles.',
  'Its newest post with its picture and opening lines, then two more titles.',
];
