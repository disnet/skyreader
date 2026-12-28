import { api } from '$lib/services/api';
import { getMetadata, setMetadata } from '$lib/services/db';
import { syncQueue } from '$lib/services/sync-queue';
import { auth } from './auth.svelte';
import { subscriptionsStore } from './subscriptions.svelte';
import { syncStore } from './sync.svelte';
import { toastStore } from './toast.svelte';
import type { FeedDisplayItem } from './feedView.svelte';
import type { Article } from '$lib/types';
import { visiblePosts, type Room, type Site, type SitePost, type SiteRule } from '$lib/utils/sites';

/**
 * Feeds by site (utils/sites.ts): every site the reader follows with its latest
 * posts, as the server last sent them, with what the reader did since on top.
 * Kept in Dexie's `metadata`, so the page is there at once and offline.
 */

/** Older than this, the page is fetched again when it's looked at. */
const STALE_MS = 2 * 60 * 1000;

const cacheKey = (did: string) => `sites:${did}`;

interface SitePosts {
  posts: SitePost[];
  /** How many come before the next page; null at the end. */
  next: number | null;
}

/** Something the reader did, laid over a copy that may be from before it. */
interface Change {
  /** What it's about: a later change to the same thing takes its place. */
  of: string;
  apply: (site: Site) => Site;
  /** When the server had it, or null while it doesn't. */
  sentAt: number | null;
}

function withHidden<T extends { posts: SitePost[] }>(list: T, id: string, hidden: boolean): T {
  if (!list.posts.some((p) => p.id === id && p.hidden !== hidden)) return list;
  return { ...list, posts: list.posts.map((p) => (p.id === id ? { ...p, hidden } : p)) };
}

function createSitesStore() {
  let sites = $state.raw<Site[]>([]);
  // By rkey: all a site has posted, as far as its own page has asked.
  let ownPosts = $state.raw<Record<string, SitePosts>>({});
  let loaded = $state(false);
  let failed = $state(false);
  let arranging = $state(false);
  let fetchedAt = 0;
  let account: string | null = null;
  let changes: Change[] = [];
  let refreshing: Promise<boolean> | null = null;
  // Sites looked for and not there: sources that have no place here.
  let missing = $state.raw<ReadonlySet<string>>(new Set());

  // What this device has of a subscription is newer than the page: a rename or a
  // move to a folder shows at once, and a site unfollowed is gone.
  const followed = $derived.by(() => {
    const subs = new Map(subscriptionsStore.subscriptions.map((sub) => [sub.rkey, sub]));
    return sites.flatMap((site) => {
      const sub = subs.get(site.rkey);
      if (!sub) return [];
      return [{ ...site, title: sub.customTitle || site.title, folder: sub.category || null }];
    });
  });

  function forAccount(): string | null {
    const did = auth.user?.did ?? null;
    if (did !== account) {
      account = did;
      sites = [];
      ownPosts = {};
      loaded = failed = false;
      fetchedAt = 0;
      changes = [];
      refreshing = null;
      missing = new Set();
    }
    return did;
  }

  const withChanges = (list: Site[]) =>
    list.map((site) => changes.reduce((s, change) => change.apply(s), site));

  function keep(did: string) {
    void setMetadata(cacheKey(did), sites).catch(() => {
      // No room, or no database: the page is fetched next time.
    });
  }

  /** Show the page: what was kept, then the latest if that's old. */
  async function load(): Promise<void> {
    const did = forAccount();
    if (!did) return;
    if (!loaded) {
      const kept = await getMetadata<Site[]>(cacheKey(did)).catch(() => null);
      if (account !== did) return;
      if (kept && !loaded) {
        sites = withChanges(kept);
        loaded = true;
      }
    }
    if (Date.now() - fetchedAt > STALE_MS) await refresh();
  }

  /** Fetch the page again. False when that didn't work. */
  function refresh(): Promise<boolean> {
    const did = forAccount();
    if (!did || !syncStore.isOnline) {
      failed = !loaded;
      return Promise.resolve(false);
    }
    refreshing ??= (async () => {
      const startedAt = Date.now();
      try {
        const queued = await syncQueue.pendingHidden();
        const answer = await api.getSites();
        if (account !== did) return false;
        changes = changes.filter((c) => c.sentAt === null || c.sentAt >= startedAt);
        sites = withChanges(
          answer.sites.map((site) =>
            [...queued].reduce((s, [id, hidden]) => withHidden(s, id, hidden), site)
          )
        );
        loaded = true;
        failed = false;
        fetchedAt = startedAt;
        keep(did);
        return true;
      } catch (error) {
        console.error('Failed to load sites:', error);
        if (account === did) failed = true;
        return false;
      } finally {
        if (account === did) refreshing = null;
      }
    })();
    return refreshing;
  }

  /** Fetch the page as it is from now: one already on its way may be from before. */
  async function refreshAnew(): Promise<void> {
    await refreshing;
    await refresh();
  }

  /** One that may be too new for the page as it is: fetch that again, and note if it's still not there. */
  async function lookFor(rkey: string): Promise<void> {
    await load();
    const isThere = () => sites.some((site) => site.rkey === rkey);
    if (!isThere() && (await refresh()) && !isThere()) missing = new Set([...missing, rkey]);
  }

  /** A feed's post, for the reader to open: its text is fetched when it does. */
  function itemFor(id: string): FeedDisplayItem | null {
    for (const site of followed) {
      if (site.kind !== 'feed') continue;
      const post = [...site.posts, ...(ownPosts[site.rkey]?.posts ?? [])].find((p) => p.id === id);
      const sub = subscriptionsStore.getByRkey(site.rkey);
      if (!post || sub?.id === undefined) continue;
      const item: Article = {
        subscriptionId: sub.id,
        guid: post.id,
        url: post.url ?? '',
        title: post.title,
        author: post.author ?? undefined,
        summary: post.excerpt || undefined,
        imageUrl: post.image ?? undefined,
        publishedAt: new Date(post.publishedAt).toISOString(),
        fetchedAt: Date.now(),
        contentTruncated: true,
      };
      return { type: 'article', item, key: post.id };
    }
    return null;
  }

  function change(of: string, apply: Change['apply']): Change {
    const made: Change = { of, apply, sentAt: null };
    changes = [...changes.filter((c) => c.of !== of), made];
    sites = sites.map(apply);
    if (account) keep(account);
    return made;
  }

  /** Lay a site out differently. Needs a connection; put back, and false, if it doesn't land. */
  async function layOut(
    rkey: string,
    part: { room: Room } | { rules: SiteRule[] }
  ): Promise<boolean> {
    const before = sites.find((site) => site.rkey === rkey);
    if (!before) return false;
    const of = `${'room' in part ? 'room' : 'rules'}\n${rkey}`;
    const set = (next: Partial<Site>) => (site: Site) =>
      site.rkey === rkey ? { ...site, ...next } : site;
    const made = change(of, set(part));
    try {
      await api.layOutSite(rkey, part);
      made.sentAt = Date.now();
      // With rules, the server sends more of a site's posts, and how long each is.
      if ('rules' in part) void refreshAnew();
      return true;
    } catch (error) {
      console.error('Failed to change a site:', error);
      // The reader may have changed it again meanwhile.
      if (!changes.includes(made)) return false;
      changes = changes.filter((c) => c !== made);
      sites = sites.map(set('room' in part ? { room: before.room } : { rules: before.rules }));
      if (account) keep(account);
      toastStore.update(
        toastStore.add(''),
        'error',
        syncStore.isOnline ? "Couldn't change that. Try again." : "You're offline."
      );
      return false;
    }
  }

  /** Hide a post, or show it again. It waits in the queue while there's no connection. */
  async function setHidden(site: Site, id: string, hidden: boolean): Promise<void> {
    // Followed twice, as a writer and as their publication, a post is under both.
    const made = change(`hidden\n${id}`, (s) => withHidden(s, id, hidden));
    ownPosts = Object.fromEntries(
      Object.entries(ownPosts).map(([rkey, own]) => [rkey, withHidden(own, id, hidden)])
    );
    const itemType = site.kind === 'document' ? 'document' : 'article';
    const payload = { itemKey: id, itemType, label: 'hidden' } as const;
    const at = Date.now();
    try {
      if (!syncStore.isOnline) throw new Error('offline');
      // One still waiting would land after this and undo it.
      await syncQueue.cancelPending('label', `${id}\0hidden`);
      if (hidden) await api.addLabel({ ...payload, updatedAt: at });
      else await api.deleteLabel(id, 'hidden', at);
    } catch {
      await syncQueue.enqueue(hidden ? 'create' : 'delete', 'label', `${id}\0hidden`, payload);
      // From here on it's the queue that says so, until the server does.
      made.sentAt = Date.now();
      return;
    }
    made.sentAt = Date.now();
    // Few are sent for a site with none hidden: get more before it runs out.
    const now = sites.find((s) => s.rkey === site.rkey);
    if (now && now.posts.length > 3 && visiblePosts(now).length < 3) void refreshAnew();
  }

  /** A page of all a site has posted: its latest, or the one after what's there. */
  async function loadPosts(rkey: string, more = false): Promise<boolean> {
    const did = forAccount();
    const after = more ? ownPosts[rkey]?.next : 0;
    if (after == null) return true;
    try {
      const page = await api.getSitePosts(rkey, after);
      if (account !== did) return true;
      const site = sites.find((s) => s.rkey === rkey);
      const posts = site ? withChanges([{ ...site, posts: page.posts }])[0].posts : page.posts;
      const had = ownPosts[rkey];
      // Posts that arrived meanwhile push the rest along, so some come twice.
      const without = (list: SitePost[], others: SitePost[]) => {
        const ids = new Set(others.map((post) => post.id));
        return list.filter((post) => !ids.has(post.id));
      };
      let own: SitePosts = { posts, next: page.next };
      if (more) {
        if (had?.next !== after) return true;
        own.posts = [...had.posts, ...without(posts, had.posts)];
      } else if (had && without(posts, had.posts).length < posts.length) {
        // Newer ones go before those already there, unless some between are missing.
        own = { posts: [...posts, ...without(had.posts, posts)], next: had.next };
      }
      ownPosts = { ...ownPosts, [rkey]: own };
      return true;
    } catch (error) {
      console.error("Failed to load a site's posts:", error);
      return false;
    }
  }

  return {
    /** What the reader follows that has posts, in no order. */
    get sites() {
      return followed;
    },
    /** Whether there's anything to go by yet: the page as it was, or as it is. */
    get loaded() {
      return loaded;
    },
    /** The page folded to its sites by name, to say how much room each gets. */
    get arranging() {
      return arranging;
    },
    setArranging(to: boolean) {
      arranging = to;
    },
    /** The last fetch didn't work. */
    get failed() {
      return failed;
    },
    isMissing: (rkey: string) => missing.has(rkey) && !sites.some((s) => s.rkey === rkey),
    /** All a site has posted, as far as was asked; its latest until then. */
    postsOf: (site: Site): SitePosts => ownPosts[site.rkey] ?? { posts: site.posts, next: null },
    get: (rkey: string) => followed.find((site) => site.rkey === rkey) ?? null,
    itemFor,
    load,
    refresh,
    lookFor,
    loadPosts,
    setRoom: (rkey: string, room: Room) => layOut(rkey, { room }),
    setRules: (rkey: string, rules: SiteRule[]) => layOut(rkey, { rules }),
    setHidden,
  };
}

export const sitesStore = createSitesStore();
