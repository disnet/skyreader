import { pushState } from '$app/navigation';
import { page } from '$app/state';
import { api, ApiError, type SearchHit, type SearchKind } from '$lib/services/api';
import { searchDevice } from '$lib/services/deviceSearch';
import { auth } from '$lib/stores/auth.svelte';
import { newDesign } from '$lib/stores/newDesign.svelte';
import { syncStore } from '$lib/stores/sync.svelte';
import { readerUrl } from '$lib/utils/readerLink';
import { readSearches, withSearch, writeSearches } from '$lib/utils/recentSearches';
import { canUseSearch } from '$lib/utils/search';

// Full-text search over everything the reader has read, saved and highlighted
// (Supporter). The index lives on the server, one per reader — see
// docs/plans/FULL_TEXT_SEARCH.md. Without it, or without a connection, the same
// overlay searches the saves and highlights on this device (deviceSearch.ts).
//
// Search is an overlay over whatever page you're on (SearchOverlay, mounted by
// AppShell), not a page of its own. Open is a shallow history entry tagged
// `page.state.searchOpen`, so Back (or the phone's back gesture) closes it and
// the page underneath never unmounts. The query outlives a close, so reopening
// picks up where you left off.

const DEBOUNCE_MS = 250;
const PAGE_SIZE = 20;
// While the index is still building (a first sync of a long history), re-ask
// every few seconds so results fill in without the reader retyping.
const BUILDING_POLL_MS = 4_000;
const BUILDING_POLL_MAX = 30;

function createSearchStore() {
  let query = $state('');
  let kind = $state<SearchKind | null>(null);
  let results = $state<SearchHit[]>([]);
  let terms = $state<string[]>([]);
  let total = $state(0);
  let totalCapped = $state(false);
  let building = $state(false);
  let indexedItems = $state(0);
  let loading = $state(false);
  let loadingMore = $state(false);
  let error = $state<string | null>(null);
  /** The query the shown results answer, so the page can tell "no hits" from "not asked yet". */
  let answeredQuery = $state('');
  /** Bumped to ask the input to take focus (every `open`, including while open). */
  let focusRequest = $state(0);
  /** The search overlay is mounted; polling stops when it isn't. */
  let surfaceActive = false;
  /** What this reader last searched for here (utils/recentSearches.ts). */
  let recent = $state<string[]>([]);

  /** The server's index is out of reach, so this device's saves and highlights are searched. */
  let onDevice = $derived(!canUseSearch(auth.user) || !syncStore.isOnline);

  /** The results shown came from this device, whichever is in reach now. */
  let answeredOnDevice = false;
  /** How many of this device's results were asked for, so asking again gives as many. */
  let deviceLimit = PAGE_SIZE;

  const owner = () => auth.user?.did ?? 'guest';

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polls = 0;
  let controller: AbortController | null = null;
  // Every request takes a ticket; a response whose ticket isn't the latest is
  // stale (the reader kept typing) and is dropped.
  let ticket = 0;

  function clearTimers() {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (pollTimer) clearTimeout(pollTimer);
    debounceTimer = null;
    pollTimer = null;
  }

  function reset() {
    controller?.abort();
    controller = null;
    results = [];
    terms = [];
    total = 0;
    totalCapped = false;
    loading = false;
    error = null;
    answeredQuery = '';
  }

  /** On this device there's no index to read, so nothing is a page at a time but the drawing. */
  async function runOnDevice(q: string, limit: number) {
    const mine = ++ticket;
    deviceLimit = limit;
    controller?.abort();
    building = false;
    loading = true;
    error = null;
    try {
      const found = await searchDevice(q, kind, limit, () => mine !== ticket);
      if (!found || mine !== ticket) return;
      results = found.results;
      total = found.total;
      totalCapped = false;
      answeredQuery = q;
      answeredOnDevice = true;
    } catch (e) {
      console.error('Search on this device failed', e);
      if (mine === ticket) error = 'Search isn’t available right now.';
    } finally {
      if (mine === ticket) loading = false;
    }
  }

  async function run(opts: { poll?: boolean } = {}) {
    const q = query.trim();
    if (!q) {
      reset();
      return;
    }
    if (onDevice) return runOnDevice(q, PAGE_SIZE);
    if (!opts.poll) polls = 0;
    const mine = ++ticket;
    controller?.abort();
    controller = new AbortController();
    loading = !opts.poll;
    error = null;
    try {
      const response = await api.search({
        q,
        kinds: kind ? [kind] : undefined,
        limit: PAGE_SIZE,
        signal: controller.signal,
      });
      if (mine !== ticket) return;
      results = response.results;
      terms = response.terms;
      total = response.total;
      totalCapped = response.totalCapped;
      building = response.index.building;
      indexedItems = response.index.items;
      answeredOnDevice = false;
      answeredQuery = q;
      schedulePoll();
    } catch (e) {
      if (mine !== ticket || (e instanceof DOMException && e.name === 'AbortError')) return;
      // The server's 400 for a query with nothing searchable left ("-only")
      // isn't an error worth showing: it's simply no results.
      if (e instanceof ApiError && e.status === 400) {
        results = [];
        total = 0;
        totalCapped = false;
        answeredQuery = q;
      } else {
        error = 'Search isn’t available right now.';
      }
    } finally {
      if (mine === ticket) loading = false;
    }
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (!building || !surfaceActive || polls >= BUILDING_POLL_MAX) return;
    pollTimer = setTimeout(() => {
      polls++;
      void run({ poll: true });
    }, BUILDING_POLL_MS);
  }

  return {
    get query() {
      return query;
    },
    get kind() {
      return kind;
    },
    get results() {
      return results;
    },
    get terms() {
      return terms;
    },
    get total() {
      return total;
    },
    get totalCapped() {
      return totalCapped;
    },
    get building() {
      return building;
    },
    get indexedItems() {
      return indexedItems;
    },
    get loading() {
      return loading;
    },
    get loadingMore() {
      return loadingMore;
    },
    get error() {
      return error;
    },
    get answeredQuery() {
      return answeredQuery;
    },
    get onDevice() {
      return onDevice;
    },
    get recent() {
      return recent;
    },
    get focusRequest() {
      return focusRequest;
    },
    get hasMore() {
      return results.length > 0 && results.length < total;
    },
    get isOpen() {
      return Boolean(page.state.searchOpen);
    },

    /**
     * Open the overlay over the current page (or go back to it if it's up). The
     * entry drops any `?read=`: a reader open underneath closes, and Back
     * reopens it.
     */
    open(opts: { query?: string; kind?: SearchKind | null } = {}) {
      if (opts.kind !== undefined && opts.kind !== kind) {
        kind = opts.kind;
        if (!opts.query) this.submit();
      }
      if (opts.query) {
        query = opts.query;
        this.submit();
      }
      if (!page.state.searchOpen) {
        pushState(readerUrl(new URL(location.href), null), { searchOpen: true });
      } else if (page.state.readerDepth) {
        // A result is open over the results: back to them.
        history.go(-page.state.readerDepth);
      }
      focusRequest++;
    },

    close() {
      if (page.state.searchOpen) history.back();
    },

    /** Debounced: typing fires one request once the reader pauses. */
    setQuery(next: string) {
      query = next;
      clearTimers();
      if (!next.trim()) {
        reset();
        return;
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void run();
      }, DEBOUNCE_MS);
    },

    /**
     * Ask again for what's shown, as much of it as is shown: what's on this device
     * changed, or the server's index is in reach again. Nothing to do for its own results.
     */
    refresh() {
      const q = query.trim();
      if (onDevice && kind === 'read') kind = null;
      // Still typing: that asks by itself in a moment.
      if (!q || debounceTimer || !(onDevice || answeredOnDevice)) return;
      if (!onDevice) return void run();
      void runOnDevice(q, answeredQuery === q ? deviceLimit : PAGE_SIZE);
    },

    /** Immediate, for Enter and for a query restored from the URL. */
    submit() {
      clearTimers();
      void run();
    },

    setKind(next: SearchKind | null) {
      if (kind === next) return;
      kind = next;
      clearTimers();
      void run();
    },

    async loadMore() {
      const q = query.trim();
      if (!q || loadingMore || results.length >= total) return;
      if (onDevice) return runOnDevice(q, results.length + PAGE_SIZE);
      const mine = ticket;
      loadingMore = true;
      try {
        const response = await api.search({
          q,
          kinds: kind ? [kind] : undefined,
          limit: PAGE_SIZE,
          offset: results.length,
        });
        if (mine !== ticket) return;
        const seen = new Set(results.map((r) => r.itemKey));
        results = [...results, ...response.results.filter((r) => !seen.has(r.itemKey))];
      } catch {
        // Keep what's shown; the button stays for another try.
      } finally {
        loadingMore = false;
      }
    },

    setSurfaceActive(active: boolean) {
      surfaceActive = active;
      if (active) recent = readSearches(owner());
      if (!active && pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      } else if (active) {
        schedulePoll();
      }
    },

    /** This search was meant: Enter, or something found was opened. */
    remember() {
      if (!newDesign.on) return;
      // As stored, since another tab may have searched too.
      recent = withSearch(readSearches(owner()), query);
      writeSearches(owner(), recent);
    },

    forgetRecent() {
      recent = [];
      writeSearches(owner(), recent);
    },

    clear() {
      query = '';
      clearTimers();
      reset();
    },
  };
}

export const searchStore = createSearchStore();
