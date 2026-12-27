import { api } from '$lib/services/api';
import { getMetadata, setMetadata } from '$lib/services/db';
import { syncQueue } from '$lib/services/sync-queue';
import { auth } from './auth.svelte';
import { subscriptionsStore } from './subscriptions.svelte';
import { syncStore } from './sync.svelte';
import { toastStore } from './toast.svelte';
import type { FeedDisplayItem } from './feedView.svelte';
import type { Article } from '$lib/types';
import type { Room, Site, SitePost, SiteRule } from '$lib/utils/sites';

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

function createSitesStore() {
  let sites = $state.raw<Site[]>([]);
  // By rkey: all a site has posted, as far as its own page has asked.
  let ownPosts = $state.raw<Record<string, SitePosts>>({});
  let loaded = $state(false);
  let failed = $state(false);
  let fetchedAt = 0;
  let account: string | null = null;
  let changes: Change[] = [];
  let refreshing: Promise<void> | null = null;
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

  function refresh(): Promise<void> {
    const did = forAccount();
    if (!did || !syncStore.isOnline) {
      failed = !loaded;
      return Promise.resolve();
    }
    refreshing ??= (async () => {
      const startedAt = Date.now();
      try {
        const answer = await api.getSites();
        if (account !== did) return;
        changes = changes.filter((c) => c.sentAt === null || c.sentAt >= startedAt);
        sites = withChanges(answer.sites);
        loaded = true;
        failed = false;
        fetchedAt = startedAt;
        keep(did);
      } catch (error) {
        console.error('Failed to load sites:', error);
        if (account === did) failed = true;
      } finally {
        if (account === did) refreshing = null;
      }
    })();
    return refreshing;
  }

  /** One that may be too new for the page as it is: fetch that again, and note if it's still not there. */
  async function lookFor(rkey: string): Promise<void> {
    await load();
    const isThere = () => sites.some((site) => site.rkey === rkey);
    if (!isThere()) await refresh();
    if (!isThere() && !failed) missing = new Set([...missing, rkey]);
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

  /** Lay a site out differently. Needs a connection; put back if it doesn't land. */
  async function layOut(rkey: string, part: { room: Room } | { rules: SiteRule[] }): Promise<void> {
    const before = sites.find((site) => site.rkey === rkey);
    if (!before) return;
    const of = `${'room' in part ? 'room' : 'rules'}\n${rkey}`;
    const set = (next: Partial<Site>) => (site: Site) =>
      site.rkey === rkey ? { ...site, ...next } : site;
    const made = change(of, set(part));
    try {
      await api.layOutSite(rkey, part);
      made.sentAt = Date.now();
      // With rules, the server sends more of a site's posts, and how long each is.
      if ('rules' in part) void refresh();
    } catch (error) {
      console.error('Failed to change a site:', error);
      // The reader may have changed it again meanwhile.
      if (!changes.includes(made)) return;
      changes = changes.filter((c) => c !== made);
      sites = sites.map(set('room' in part ? { room: before.room } : { rules: before.rules }));
      if (account) keep(account);
      toastStore.update(
        toastStore.add(''),
        'error',
        syncStore.isOnline ? "Couldn't change that. Try again." : "You're offline."
      );
    }
  }

  /** Hide a post, or show it again. It waits in the queue while there's no connection. */
  async function setHidden(site: Site, id: string, hidden: boolean): Promise<void> {
    const mark = (posts: SitePost[]) =>
      posts.some((p) => p.id === id && p.hidden !== hidden)
        ? posts.map((p) => (p.id === id ? { ...p, hidden } : p))
        : posts;
    // Followed twice, as a writer and as their publication, a post is under both.
    const made = change(`hidden\n${id}`, (s) => {
      const posts = mark(s.posts);
      return posts === s.posts ? s : { ...s, posts };
    });
    ownPosts = Object.fromEntries(
      Object.entries(ownPosts).map(([rkey, own]) => [rkey, { ...own, posts: mark(own.posts) }])
    );
    const itemType = site.kind === 'document' ? 'document' : 'article';
    const payload = { itemKey: id, itemType, label: 'hidden' } as const;
    const at = Date.now();
    try {
      if (!syncStore.isOnline) throw new Error('offline');
      if (hidden) await api.addLabel({ ...payload, updatedAt: at });
      else await api.deleteLabel(id, 'hidden', at);
    } catch {
      await syncQueue.enqueue(hidden ? 'create' : 'delete', 'label', `${id}\0hidden`, payload);
      return;
    }
    made.sentAt = Date.now();
  }

  /** A page of all a site has posted: its first, or the one after what's there. */
  async function loadPosts(rkey: string, more = false): Promise<boolean> {
    const did = forAccount();
    const before = ownPosts[rkey];
    if (more && before?.next == null) return true;
    try {
      const page = await api.getSitePosts(rkey, more ? before.next! : 0);
      if (account !== did) return true;
      const site = sites.find((s) => s.rkey === rkey);
      const posts = site ? withChanges([{ ...site, posts: page.posts }])[0].posts : page.posts;
      const had = more ? before.posts : [];
      const ids = new Set(had.map((post) => post.id));
      ownPosts = {
        ...ownPosts,
        // Posts that arrived meanwhile push the rest along, so some come twice.
        [rkey]: { posts: [...had, ...posts.filter((p) => !ids.has(p.id))], next: page.next },
      };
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
    /** The last fetch didn't work. */
    get failed() {
      return failed;
    },
    isMissing: (rkey: string) => missing.has(rkey),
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
