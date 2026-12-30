// The fullscreen reader as a navigation stack, shared by the feed, saved, home,
// linkblog and highlights surfaces so they all behave identically — including
// opening a curated Collection piece on top of the edition reader.
//
// A piece opened from an edition pushes onto the stack, so Back returns to the
// edition (not the list). Each level pushes a history entry tagged with its depth
// (`page.state.readerDepth`); Back regresses the depth and the effect pops the
// stack to match, restoring the list scroll position once it empties.
//
// **The URL contract.** Each level is shallow-routed: the pushed entry keeps the
// host surface's path and query and adds `?read=<item key>` (see `readerLink.ts`).
// It is still an overlay, not a route — nothing navigates, the list never
// unmounts — but the address bar now names what you're reading, so a reload,
// bookmark or shared link reopens it and Forward reopens what Back closed.
// Within a session `page.state.readerDepth` remains the single driver; the `read`
// param is only read on a cold load (no depth state at all) and on Forward, where
// state alone can't rebuild the stack. On a cold load the current entry is first
// rewritten to the bare list URL, so the one close path (`history.back()`) still
// lands on the container list.
//
// Call once at the top of a component's <script> (during init, so the internal
// $effect binds to that component's lifecycle). Read `readerItem` in markup; it's
// reactive. Selection-driven opens read `feedViewStore`, which both views share.
//
// **The search overlay** hosts a stack of its own (`searchOverlay: true`) over
// whatever page is up. Its entries carry `page.state.searchOpen` so the overlay
// stays mounted beneath the reader, and while that flag is set every page stack
// leaves the `read` param alone — it belongs to the overlay's reader. The
// overlay's stack never restores from the URL: a reload drops the overlay (no
// state survives it), so the page's stack picks the `read` param up instead.
import { pushState, replaceState } from '$app/navigation';
import { page } from '$app/state';
import { appManager } from '$lib/stores/app.svelte';
import { articlesStore } from '$lib/stores/articles.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { searchChannelsStore } from '$lib/stores/searchChannels.svelte';
import { sitesStore } from '$lib/stores/sites.svelte';
import { socialStore } from '$lib/stores/social.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { viewTitleStore } from '$lib/stores/viewTitle.svelte';
import { feedViewStore, type FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
import { deskStore } from '$lib/stores/desk.svelte';
import { newDesign } from '$lib/stores/newDesign.svelte';
import { registerPageReaderStack } from '$lib/utils/openInReader';
import { openFollowLink } from '$lib/utils/followLinks';
import { getItemTitle } from '$lib/utils/displayItem';
import {
  READ_PARAM,
  fetchReaderDocument,
  readerUrl,
  resolveReaderItem,
} from '$lib/utils/readerLink';
import type { ReaderCollectionItem } from '$lib/types';
import { appScrollTo, appScrollTop } from '$lib/utils/appScroll';

/** One level of the stack: a piece, open or opened over. */
export interface ReaderLevel {
  /** Which reader shows it. In the new desktop design each level has its own, so
   *  two can be on screen; elsewhere one reader goes from piece to piece. */
  id: number;
  item: FeedDisplayItem;
  /** Opened from a link in the level beneath: it stands beside it. */
  linked: boolean;
  /** Its history entry still names another piece. */
  moved?: boolean;
}

let levelIds = 0;

export function useReaderStack(
  config: { onReaderChange?: (open: boolean) => void; searchOverlay?: boolean } = {}
) {
  let levels = $state<ReaderLevel[]>([]);
  let savedScrollY = 0;
  let readerItem = $derived(levels.at(-1)?.item ?? null);
  // The level whose page the reader is in: the last, unless they went to the
  // older of two pages open side by side.
  let chosen = $state(0);
  let current = $derived(levels.slice(-2).find((l) => l.id === chosen) ?? levels.at(-1) ?? null);
  // The next Back closes the older of the two pages, not the last opened.
  let closingOlder = false;
  // Come back to from another place, only the top level opens: how many beneath
  // it didn't. They do once Back gets to them.
  let unopened = 0;
  /** The depth in history of what's open. */
  const openDepth = () => unopened + levels.length;
  // On the way back from a history entry that has nothing new to show.
  let turnedBack = false;

  function level(item: FeedDisplayItem, linked = false): ReaderLevel {
    const top = levels.at(-1);
    chosen = 0;
    return { id: top && !newDesign.active ? top.id : ++levelIds, item, linked };
  }

  /** What's left once history is back at `depth`. */
  function levelsAt(depth: number): ReaderLevel[] {
    const top = levels.at(-1);
    return closingOlder && top && depth > 0 && depth === openDepth() - 1
      ? [...levels.slice(0, -2), { ...top, moved: true }]
      : levels.slice(0, Math.max(0, depth - unopened));
  }

  // A key we've given up on: the stores were hydrated and the network fallback
  // came back empty. Without it, a permanently unknown key would re-enter the
  // restore effect on every store tick.
  let abandonedKey: string | null = null;
  // The key an async resolution is in flight for, so the effect doesn't start a
  // second one while it waits.
  let resolvingKey: string | null = null;
  // The last Desk switch this stack acted on (`page.state.readerSwap`).
  let handledSwap: number | undefined;

  // So a push from inside the page knows a stack is here to take it.
  if (!config.searchOverlay) $effect(() => registerPageReaderStack());

  /** What the address bar actually says right now — see the restore effect. */
  function currentUrl(): URL {
    return new URL(location.href);
  }

  $effect(() => {
    const depth = page.state.readerDepth ?? 0;
    if (levels.length > 0 && depth < openDepth()) {
      levels = levelsAt(depth);
      closingOlder = false;
      if (levels.length === 0) unopened = 0;
      const top = levels.at(-1);
      if (top?.moved) {
        top.moved = false;
        replaceState(readerUrl(currentUrl(), top.item.key), page.state);
      }
      if (depth === 0) {
        config.onReaderChange?.(false);
        requestAnimationFrame(() => {
          appScrollTo({ top: savedScrollY });
        });
      }
    }
  });

  // Name the history entry (and any shared link's preview) after what's open, and
  // hand the tab title back to the host page on close. An override rather than a
  // plain set: the host's own title effect re-runs on unrelated changes (unread
  // counts), and must not win while the reader is up.
  $effect(() => {
    const item = readerItem;
    if (!item) return;
    viewTitleStore.setOverride(getItemTitle(item));
    return () => viewTitleStore.setOverride(null);
  });

  // Restore the reader from the URL. Runs on a cold load (`?read=` with no depth
  // state — a reload, bookmark or shared link) and on Forward-reopen (a
  // depth-tagged entry whose stack we already popped). Reading the stores here is
  // what makes it re-run as Dexie hydration fills them, so it waits out a slow
  // cold start rather than racing it.
  $effect(() => {
    // `page.state` is the reactive trigger — SvelteKit replaces it on every
    // push, pop and real navigation — while the live location is the truth.
    // `page.url` is neither: a shallow push moves the address bar without
    // touching it, and a pop back to an entry we rewrote restores a `page.url`
    // still carrying the param the address bar no longer shows, so reading it
    // here would reopen a reader the user just closed.
    const depth = page.state.readerDepth ?? 0;
    const swap = page.state.readerSwap;
    // A Desk switch swaps the open piece for another at the same depth. It
    // belongs to whichever stack the open reader is on: the search overlay's
    // while that's up, else the page's.
    if (
      swap !== undefined &&
      swap !== handledSwap &&
      Boolean(config.searchOverlay) === Boolean(page.state.searchOpen) &&
      depth > 0 &&
      levels.length > 0 &&
      depth === openDepth()
    ) {
      handledSwap = swap;
      const swapKey = currentUrl().searchParams.get(READ_PARAM);
      if (swapKey && swapKey !== levels.at(-1)!.item.key) void swapTop(swapKey, swap);
      return;
    }
    if (config.searchOverlay || page.state.searchOpen) return;
    const key = currentUrl().searchParams.get(READ_PARAM);
    if (!key || key === abandonedKey || key === resolvingKey) return;

    const isColdLoad = depth === 0 && levels.length === 0;
    if (!isColdLoad && depth <= openDepth()) {
      turnedBack = false;
      return;
    }
    // Forward, after the older of two pages was closed, names the one that's open.
    if (levels.at(-1)?.item.key === key) {
      if (!turnedBack) history.back();
      turnedBack = true;
      return;
    }

    const item = resolveLocal(key);
    if (item) {
      restoreItem(item, isColdLoad);
      return;
    }
    // A saved search's match may be one this device never synced: wait for its page.
    if (
      feedViewStore.isSearchChannel &&
      !searchChannelsStore.loaded &&
      !searchChannelsStore.error
    ) {
      return;
    }

    // Nothing local yet. Hydration is still the likely explanation, so only reach
    // for the network (and only then give up) once the stores have settled.
    //
    // Settled means the *refresh* finished, not `isInitialized` — that flag is
    // already true throughout `phase === 'refreshing'`, which is exactly the
    // window in which the backend sync fills `articlesStore`. Giving up there
    // would abandon a feed article's key seconds before the sync that supplies
    // it, on precisely the devices that need the wait: a newly signed-in one, or
    // one whose IndexedDB was evicted.
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    resolvingKey = key;
    void fetchReaderDocument(key, fetchCollectionDoc).then((fetched) => {
      resolvingKey = null;
      // The user can close, navigate or open something else while the fetch is out.
      if (currentUrl().searchParams.get(READ_PARAM) !== key) return;
      const currentDepth = page.state.readerDepth ?? 0;
      const stillColdLoad = currentDepth === 0 && levels.length === 0;
      if (!stillColdLoad && currentDepth <= openDepth()) return;
      if (fetched) {
        restoreItem(fetched, stillColdLoad);
        return;
      }
      // A save or feed item that's personal to someone else, or one that aged out
      // of this reader's cache. Say so once and drop the param — no failure state.
      abandonedKey = key;
      toastStore.update(toastStore.add('Article unavailable'), 'error');
      // Opened over a page: back to that.
      if (levels.length > 0) history.back();
      else replaceState(readerUrl(currentUrl(), null), {});
    });
  });

  function resolveLocal(key: string): FeedDisplayItem | null {
    return (
      resolveReaderItem(key, {
        saves: savesStore.articles,
        getArticle: (guid) => articlesStore.getByGuid(guid),
        documents: socialStore.documents,
      }) ??
      feedViewStore.searchRowFor(key) ??
      sitesStore.itemFor(key) ??
      deskStore.itemFor(key) ??
      null
    );
  }

  // Swap the top level for the piece `key` names (a Desk switch already put it in
  // the URL). Locally when this device has it, else from the network; if neither
  // finds it, say so and put the URL back to what's still open.
  async function swapTop(key: string, swap: number) {
    // The piece is already open lower down (opened over, then flipped back to):
    // go back to it rather than stacking it twice, so Back still closes.
    const top = levels.length - 1;
    const below = levels.findIndex((l, n) => n < top && l.item.key === key);
    const pair = page.state.readerPair;
    if (below >= 0 && pair !== 'link') {
      // Put this entry's URL back first, so Forward reopens what was on top.
      const { readerSwap: _, ...state } = page.state;
      replaceState(readerUrl(currentUrl(), levels[top].item.key), state);
      history.go(below - top);
      return;
    }
    let item = resolveLocal(key);
    if (!item) {
      try {
        item = await fetchReaderDocument(key, fetchCollectionDoc);
      } catch {
        item = null;
      }
    }
    // Another switch, a close or a Back can land while the fetch is out.
    if (page.state.readerSwap !== swap || currentUrl().searchParams.get(READ_PARAM) !== key) {
      return;
    }
    const open = levels.at(-1);
    if (!open) return;
    if (!item) {
      toastStore.update(toastStore.add('Article unavailable'), 'error');
      replaceState(readerUrl(currentUrl(), open.item.key), page.state);
      return;
    }
    if (pair === 'keep' && levels.length > 1) {
      // It stands beside the last one opened, which moves down a level.
      levels = [...levels.slice(0, -2), { ...open, moved: true }, level(item)];
    } else {
      chosen = 0;
      const next = pair === 'link' ? level(item, true) : { id: open.id, item, linked: false };
      levels = [...levels.slice(0, -1), next];
    }
  }

  // Put `item` on the stack for a URL that already names it. A cold load has no
  // entry beneath to go back to, so synthesize one: rewrite the current entry to
  // the bare list URL, then push the reader's. Back then closes the reader and
  // lands on the list — from an external link that costs a second press to leave
  // the app, which beats Back exiting mid-read.
  function restoreItem(item: FeedDisplayItem, synthesizeBase: boolean) {
    if (synthesizeBase) {
      const here = currentUrl();
      const bare = readerUrl(here, null);
      const withItem = readerUrl(here, item.key);
      savedScrollY = 0;
      replaceState(bare, {});
      levels = [level(item)];
      pushState(withItem, { readerDepth: 1 });
    } else {
      if (levels.length === 0) unopened = (page.state.readerDepth ?? 1) - 1;
      levels = [...levels, level(item, page.state.readerPair === 'link')];
    }
    config.onReaderChange?.(true);
  }

  function openReader(item: FeedDisplayItem) {
    if (levels.length === 0) savedScrollY = appScrollTop();
    const url = readerUrl(currentUrl(), item.key);
    levels = [...levels, level(item)];
    pushState(url, {
      readerDepth: openDepth(),
      ...(config.searchOverlay ? { searchOpen: true } : {}),
    });
    config.onReaderChange?.(true);
  }

  /** Go on to another piece in place of the open page of `key`, so Back still closes the reader. */
  function replaceReader(item: FeedDisplayItem, key: string) {
    const top = levels.at(-1);
    if (!top) return openReader(item);
    // The older of two side by side: the address is the newer one's.
    if (top.item.key !== key && levels.at(-2)?.item.key === key) {
      levels = levels.map((l, i) => (i === levels.length - 2 ? { ...l, item } : l));
      return;
    }
    chosen = 0;
    levels = [...levels.slice(0, -1), { id: top.id, item, linked: false }];
    replaceState(readerUrl(currentUrl(), item.key), page.state);
  }

  // Pop one level; the popstate-driven effect updates the stack (and restores the
  // list scroll position once it empties). Back also restores the entry beneath's
  // URL, so the `read` param follows the stack for free.
  function closeReader() {
    history.back();
  }

  /** Go back to where the reader was opened from, past every piece opened over another. */
  function leaveReader() {
    history.go(-(page.state.readerDepth ?? 1));
  }

  /** Close the page `item` is open in, which may be the older of the two. */
  function closeItem(item: FeedDisplayItem) {
    const n = levels.length - 1;
    if (levels[n]?.item.key === item.key) closeReader();
    else if (levels[n - 1]?.item.key === item.key) {
      closingOlder = true;
      closeReader();
    }
  }

  function openSelectedReader() {
    const key = feedViewStore.selectedKey;
    if (key === null) return;
    const item = feedViewStore.currentItems.find((i) => i.key === key);
    if (!item) return;
    // A follows link has no body to open: extract the page, then push that.
    if (item.type === 'link') void openFollowLink(item.item, { openReader });
    else openReader(item);
  }

  // Open a curated Collection piece in the reader. The piece is a resolved preview
  // (title/URL, no body), so fetch its full document on demand, then push it.
  // Falls back to the browser if it can't be fetched.
  async function openCollectionPiece(item: ReaderCollectionItem) {
    try {
      const doc = await fetchCollectionDoc(item.document);
      if (doc) {
        openReader({ type: 'document', item: doc, key: doc.recordUri });
        return;
      }
    } catch (e) {
      console.error('Failed to fetch collection piece:', e);
    }
    if (item.canonicalUrl) window.open(item.canonicalUrl, '_blank', 'noopener');
  }

  return {
    get readerItem() {
      return readerItem;
    },
    get isOpen() {
      return levels.length > 0;
    },
    get levels(): readonly ReaderLevel[] {
      return levels;
    },
    /** The piece whose page the reader is in. */
    get currentItem() {
      return current?.item ?? null;
    },
    get currentId() {
      return current?.id ?? 0;
    },
    /** Go to one of the two pages open side by side. */
    choose(id: number) {
      chosen = id;
    },
    /** Whether going back to where history is now closes the reader. */
    get closing(): boolean {
      const depth = page.state.readerDepth ?? 0;
      return depth < openDepth() && levelsAt(depth).length === 0;
    },
    openReader,
    replaceReader,
    closeReader,
    leaveReader,
    closeItem,
    openSelectedReader,
    openCollectionPiece,
  };
}
