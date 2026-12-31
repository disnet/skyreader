<script lang="ts">
  // The authenticated app shell. Everything heavy (the IndexedDB data layer via
  // appManager, the Sidebar, the feed stores, @mention polling) lives here so it
  // can be code-split: the root layout imports this component dynamically, only
  // once the user is authenticated. A logged-out visitor never downloads any of it.
  import { browser } from '$app/environment';
  import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
  import { SCOPE_FEATURE_LABELS } from '$lib/types';
  import { page } from '$app/stores';
  import { onMount, tick, untrack } from 'svelte';
  import type { Snippet } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { appManager } from '$lib/stores/app.svelte';
  import { viewTitleStore } from '$lib/stores/viewTitle.svelte';
  import { sidebarStore, RAIL_MIN_WIDTH, RAIL_MAX_WIDTH } from '$lib/stores/sidebar.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { keyboardStore, type Shortcut } from '$lib/stores/keyboard.svelte';
  import { highlightReviewStore } from '$lib/stores/highlightReview.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { canUseSearch } from '$lib/utils/search';
  import { openPdfZoom } from '$lib/utils/pdfZoom';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { channelPath, feedPath, FEEDS_PATH, SAVED_PATH } from '$lib/utils/viewNav';
  import { PLACES, placeFor, type Place } from '$lib/utils/newDesign';
  import { sourcesByFolder } from '$lib/utils/sourceFolders';
  import { besideStore } from '$lib/stores/beside.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { completeFollowsGrant } from '$lib/utils/followsChannel';
  import { shareComposerStore } from '$lib/stores/shareComposer.svelte';
  import { blueskyComposerStore } from '$lib/stores/blueskyComposer.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import PlacesEnd from '$lib/components/PlacesEnd.svelte';
  import PlacesBar from '$lib/components/PlacesBar.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { noteClicked } from '$lib/utils/pageGrow';
  import { APP_SCROLL_ID, appScrollElement } from '$lib/utils/appScroll';
  import { SHELL_FRAMED_QUERY } from '$lib/utils/shellMedia.js';
  import { SHELL_TOOLBAR_ID } from '$lib/actions/shell-toolbar';
  import KeyboardShortcutsModal from '$lib/components/KeyboardShortcutsModal.svelte';
  import RefreshProgressBar from '$lib/components/RefreshProgressBar.svelte';
  import ShareComposer from '$lib/components/feed/ShareComposer.svelte';
  import BlueskyComposer from '$lib/components/feed/BlueskyComposer.svelte';
  import IntegrationSaveDialog from '$lib/components/feed/IntegrationSaveDialog.svelte';
  import ShelfCollectionPicker from '$lib/components/shelf/ShelfCollectionPicker.svelte';
  import ResurfacePicker from '$lib/components/library/ResurfacePicker.svelte';
  import EditSavedDetails from '$lib/components/feed/EditSavedDetails.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { maybeImportMarginHighlights } from '$lib/services/marginHighlightImport';
  import SembleConnectionDialog from '$lib/components/feed/SembleConnectionDialog.svelte';
  import SyncLimitBanner from '$lib/components/SyncLimitBanner.svelte';
  import SearchOverlay from '$lib/components/search/SearchOverlay.svelte';
  import GlobalFileDrop from '$lib/components/GlobalFileDrop.svelte';
  import { spacesPermission } from '$lib/stores/spacesPermission.svelte';
  import SpacesChoicesDialog from '$lib/components/SpacesChoicesDialog.svelte';
  import { docsUrl } from '$lib/constants/docs';

  let { children }: { children: Snippet } = $props();

  let pageTitle = $derived.by(() => {
    // An open article names the tab (and so the history entry and any link
    // preview) on its own — no unread count in front of what you're reading.
    const override = viewTitleStore.override;
    if (override) return `${override} - Skyreader`;
    const count = viewTitleStore.unreadCount;
    const view = viewTitleStore.current;
    const suffix = view ? `${view} - Skyreader` : 'Skyreader';
    return count > 0 ? `(${count}) ${suffix}` : suffix;
  });

  // Scroll restoration for the shell pane.
  //
  // Above the breakpoint `<main id="app-scroll">` is the scroller and it lives
  // in the layout, so it survives every client-side navigation with its
  // scrollTop intact. SvelteKit's own restoration only moves `window.scrollY`,
  // which is inert there — without this, leaving a feed halfway down lands you
  // halfway down the next page, and Back never returns you to your place.
  // Shallow routing (the reader overlay) doesn't reach these hooks, so the
  // reader keeps its own save/restore in useReaderStack.
  //
  // Mirrors what the router does for the window: forward navigation starts at
  // the top, Back/Forward returns to where that entry was left.
  const paneScrollTops = new Map<string, number>();

  beforeNavigate(({ from }) => {
    const pane = appScrollElement();
    if (pane && from) paneScrollTops.set(from.url.href, pane.scrollTop);
  });

  afterNavigate(({ to, type }) => {
    const pane = appScrollElement();
    if (!pane) return;
    const restored = type === 'popstate' && to ? paneScrollTops.get(to.url.href) : undefined;
    pane.scrollTop = restored ?? 0;
  });

  // The toolbar strip is one element, since pages put their bars in it
  // (shell-toolbar.ts). In the new design it goes to the top of the page itself,
  // to scroll away with it under the bar of places.
  let toolbarEl = $state<HTMLElement>();
  let scrollEl = $state<HTMLElement>();
  let railEl = $state<HTMLElement>();
  $effect.pre(() => {
    if (!toolbarEl || !scrollEl || !railEl) return;
    if (newDesign.on) scrollEl.prepend(toolbarEl);
    else railEl.before(toolbarEl);
  });

  // Going to a place: `g` and its letter in the new design, whose bar shows the letters;
  // a number in the old one, where `g` is the switcher.
  async function goToPlace(place: Place, href: string) {
    if (place === 'home' || !besideStore.makeRoom()) return void goto(href);
    // While reading, it opens beside the page, as it does from the bar, and has the
    // keys. Pressed again from there, it closes.
    const list = () => document.querySelector<HTMLElement>('.place-list');
    if (besideStore.place === place && list()?.contains(document.activeElement)) {
      return besideStore.close();
    }
    if (besideStore.place !== place) besideStore.open(place);
    await tick();
    // Its rows may still be on their way: the list takes the keys all the same.
    (list()?.querySelector<HTMLElement>(".row[aria-current='true']") ?? list())?.focus();
  }

  $effect(() => {
    const linkblog = () => !preferences.linkblogDisabled;
    // Gated on the corpus like every other way to Look back: a new account would
    // otherwise land on a page with nothing to deal.
    const lookBack = () => highlightReviewStore.hasHighlights;
    const to = (path: string) => () => void goto(path);

    const views: Pick<Shortcut, 'key' | 'shift' | 'description' | 'action' | 'condition'>[] =
      newDesign.on
        ? [
            ...PLACES.map(({ place, label, href, key }) => ({
              key,
              description: label,
              action: () => void goToPlace(place, href),
            })),
            { key: 'H', shift: true, description: 'Highlights', action: to('/highlights') },
            {
              key: 'r',
              description: 'Look back',
              action: to('/highlights/review'),
              condition: lookBack,
            },
            { key: 'l', description: 'Linkblog', action: to('/linkblog'), condition: linkblog },
            { key: 'd', description: 'Discover', action: to('/discover') },
            { key: 'm', description: 'Manage Sources', action: to('/sources') },
            { key: ',', description: 'Settings', action: to('/settings') },
          ]
        : [
            { key: '0', description: 'Home', action: to('/home') },
            { key: '1', description: 'Feeds', action: to(FEEDS_PATH) },
            { key: '2', description: 'Queue', action: to(SAVED_PATH) },
            { key: '3', description: 'Linkblog', action: to('/linkblog'), condition: linkblog },
            { key: '4', description: 'Highlights', action: to('/highlights') },
            { key: '5', description: 'Discover', action: to('/discover') },
            { key: '6', description: 'Manage Sources', action: to('/sources') },
            { key: '7', description: 'Settings', action: to('/settings') },
            {
              key: '8',
              description: 'Look back at highlights',
              action: to('/highlights/review'),
              condition: lookBack,
            },
          ];
    const afterG = newDesign.on;
    for (const view of views) {
      keyboardStore.register({
        ...view,
        afterG,
        category: 'Views',
        condition: () => auth.isAuthenticated && (view.condition?.() ?? true),
      });
    }
    keyboardStore.register({
      key: 'g',
      description: newDesign.on ? 'Go to a place' : 'Open switcher',
      category: 'Navigation',
      action: newDesign.on
        ? keyboardStore.awaitPlace
        : () => sidebarStore.toggleNavigationDropdown(),
      // Not behind a dialog, which a list opened beside the page would leave standing.
      condition: () =>
        auth.isAuthenticated && !(newDesign.on && document.querySelector('.modal-backdrop')),
    });
    return () => {
      keyboardStore.unregister('g');
      for (const { key, shift } of views) keyboardStore.unregister(key, shift, afterG);
    };
  });

  // `[` and `]`: the tab to the left or right across the top of Feeds, or in the old
  // design the source above or below in the sidebar.
  function stepAlong(direction: 1 | -1) {
    const params = $page.url.searchParams;
    let paths: string[];
    let at: number;
    if (newDesign.on) {
      const channels = filteredViewsStore.views;
      paths = [FEEDS_PATH, ...channels.map(({ uuid }) => channelPath(uuid))];
      at = channels.findIndex(({ uuid }) => uuid === params.get('view')) + 1;
    } else {
      const { folders, loose } = sourcesByFolder(subscriptionsStore.subscriptions);
      const ids = [...folders.flatMap((f) => f.sources), ...loose].flatMap((s) => s.id ?? []);
      paths = ids.map(feedPath);
      at = ids.indexOf(Number(params.get('feed')));
      if (at < 0 && direction < 0) at = 0;
    }
    if (paths.length > 0) void goto(paths[(at + direction + paths.length) % paths.length]);
  }

  // Initialize app data (cache-first hydrate + background refresh).
  // The appManager has an internal phase guard so re-entry is a no-op.
  // Skip on /dev/* — those routes are isolated visual harnesses that run on
  // mock data and must not hit the API (so they're noise-free even when a dev
  // session is present).
  $effect(() => {
    if (browser && !$page.url.pathname.startsWith('/dev')) {
      appManager.initialize();
    }
  });

  // Back from granting the follows permission: make the follows channel, once
  // the channel sync has had its say (see completeFollowsGrant).
  let followsGrantChecked = false;
  $effect(() => {
    if (followsGrantChecked || !auth.isAuthenticated) return;
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    followsGrantChecked = true;
    void completeFollowsGrant().catch(() => {});
  });

  // The private backups' permission ribbon: checked once per account per app
  // start, after the boot sync, and finishing a grant it sent the reader off to.
  $effect(() => {
    const did = auth.user?.did;
    if (!browser || !did || !auth.isAuthenticated) return;
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    // The path is tracked so leaving /auth checks again; check() is a no-op
    // once this account has been checked.
    void spacesPermission.check(did, $page.url.pathname).catch(() => {});
  });

  // Shelf collections: once the app is up, per account (shelfStore.load is a
  // no-op on a second call for the same DID). Membership puts a save on the
  // Shelf, so the Saved list's "Add to Shelf" state needs them too.
  $effect(() => {
    const did = auth.user?.did;
    if (!did || $page.url.pathname.startsWith('/dev')) return;
    if (appManager.phase !== 'ready' && appManager.phase !== 'error') return;
    void shelfStore.load();
  });

  // Labels and highlights changed elsewhere, on coming back to the tab. FeedPage
  // does this too (with a full refresh when stale); here it's for the pages
  // without one, Home and Highlights among them. The gate keeps the two to one pull.
  $effect(() => {
    if (!auth.isAuthenticated || appManager.phase !== 'ready') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void itemLabelsStore.pullDelta(60_000);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  // Margin highlight sync, app-wide: a highlight made, edited or deleted on Margin
  // should reach the reader as well, not only once /highlights is opened. Again
  // whenever the tab comes back. The service is interval-gated and shares one
  // poll between callers, so asking often costs nothing.
  let marginStoresReady = $derived(!itemLabelsStore.isLoading && !savesStore.loading);
  $effect(() => {
    if (!auth.isAuthenticated) return;
    if (!marginStoresReady || appManager.phase !== 'ready') return;
    // Untracked: the poll reads the highlight stores, which must not re-run this.
    const poll = () => void untrack(() => maybeImportMarginHighlights()).catch(() => {});
    poll();
    const onVisible = () => {
      if (document.visibilityState === 'visible') poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  // Back from a permission grant asked for in the share drawer or the highlight
  // post dialog: reopen what was being written.
  let shareGrantChecked = false;
  $effect(() => {
    const did = auth.user?.did;
    if (shareGrantChecked || !did) return;
    shareGrantChecked = true;
    void shareComposerStore.resumeAfterGrant(did).catch(() => {});
    blueskyComposerStore.resumeAfterGrant(did);
  });

  const canStepAlong = () =>
    auth.isAuthenticated && (!newDesign.on || placeFor($page.url) === 'feeds');

  // Register global keyboard shortcuts on mount. keyboardStore.register() keys by
  // shortcut, so re-registering on remount (e.g. logout → login) just overwrites.
  // The auth conditions are redundant here (this component only mounts inside the
  // app) but kept to preserve the original gating semantics.
  onMount(() => {
    // The signed-in user (tier, limits, `searchEnabled`) is cached in
    // localStorage at sign-in, so without this a plan change or a newly
    // switched-on feature wouldn't reach an open session until the reader
    // visited Settings. One background refresh per boot; verifySession only
    // signs out on a confirmed 401, never on a network blip.
    if (auth.isAuthenticated) void auth.verifySession();

    keyboardStore.register({
      key: '[',
      listOnly: true,
      description: 'The one before',
      category: 'Feed',
      action: () => stepAlong(-1),
      condition: canStepAlong,
    });

    keyboardStore.register({
      key: ']',
      listOnly: true,
      description: 'The one after',
      category: 'Feed',
      action: () => stepAlong(1),
      condition: canStepAlong,
    });

    // Add modal shortcut (add/AddModal.svelte)
    keyboardStore.register({
      key: 'a',
      description: 'Add a source or save a link',
      category: 'Other',
      action: () => sidebarStore.toggleAddModal(),
      condition: () => auth.isAuthenticated,
    });

    // `/` is search. With full-text search (utils/search.ts) it opens the search
    // overlay from anywhere, focused — or refocuses it if it's already open. Without
    // it, `/` searches the saved list when the saved page is mounted, else it opens
    // the overlay over what's on this device, or the old design's switcher. Registered once here rather than
    // re-registered per page, because the store keys shortcuts by key: a second
    // '/' registration would clobber this one and take the fallbacks with it.
    // An open page covers the saved list, so over one it's the overlay (the new design).
    // Gated on `available` (the saved page is mounted *now*) rather than on the
    // view filters, which keep their last value after that page unmounts.
    keyboardStore.register({
      key: '/',
      description: 'Search',
      category: 'Navigation',
      action: () => {
        if (canUseSearch(auth.user)) {
          searchStore.open();
        } else if (savedSearchStore.available && !(newDesign.on && keyboardStore.isListCovered)) {
          savedSearchStore.openSearch();
        } else if (newDesign.on) {
          searchStore.open();
        } else {
          sidebarStore.toggleNavigationDropdown();
        }
      },
      condition: () => auth.isAuthenticated,
    });

    // Font size shortcuts (use resulting character from Shift+key). With a PDF
    // open in its Original view, they zoom its pages instead.
    keyboardStore.register({
      key: '+',
      shift: true,
      description: 'Increase font size / zoom in PDF',
      category: 'Article',
      action: () => {
        const pdf = openPdfZoom();
        if (pdf) pdf.step(1);
        else preferences.increaseFontSize();
      },
      condition: () => auth.isAuthenticated,
    });

    keyboardStore.register({
      key: '_',
      shift: true,
      description: 'Decrease font size / zoom out PDF',
      category: 'Article',
      action: () => {
        const pdf = openPdfZoom();
        if (pdf) pdf.step(-1);
        else preferences.decreaseFontSize();
      },
      condition: () => auth.isAuthenticated,
    });

    keyboardStore.register({
      key: ')',
      shift: true,
      description: 'Reset font size / PDF zoom',
      category: 'Article',
      action: () => {
        const pdf = openPdfZoom();
        if (pdf) pdf.reset();
        else preferences.resetFontSize();
      },
      condition: () => auth.isAuthenticated,
    });
  });

  // Which card was clicked, for the page it opens to grow from.
  $effect(() => {
    if (!newDesign.active) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Enter' && noteClicked(e);
    document.addEventListener('click', noteClicked, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('click', noteClicked, true);
      document.removeEventListener('keydown', onKey, true);
    };
  });

  // Before the theme-color effect below, which reads the ground this sets.
  $effect(() => {
    document.documentElement.classList.toggle('new-design', newDesign.on);
    return () => document.documentElement.classList.remove('new-design');
  });

  // A phone's page names stop short of the buttons at the top right, which are
  // more for some readers (search).
  let endWidth = $state(0);
  $effect(() => {
    if (!endWidth) return;
    document.documentElement.style.setProperty('--places-end-width', `${endWidth}px`);
    return () => document.documentElement.style.removeProperty('--places-end-width');
  });

  // ── Resizing the navigation rail ─────────────────────────────────────
  //
  // The rail's width is a user setting (persisted in the sidebar store), applied
  // as --sidebar-width on the document. That's the same token the frame's grid
  // sizes its first column from, so one variable moves the rail, the toolbar's
  // first segment, and everything else that insets by the rail (the share
  // composer drawer, the sources bulk bar) together.
  //
  // Written on the document rather than on .app-shell so the fixed-position
  // consumers, which are not inside it, still see it. The /dev harness sets its
  // own value on <body>, which is nearer, so it keeps winning.
  $effect(() => {
    if (!browser) return;
    const width = newDesign.active ? 0 : sidebarStore.railWidth;
    document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
    return () => document.documentElement.style.removeProperty('--sidebar-width');
  });

  function startRailResize(event: PointerEvent) {
    if (event.button !== 0) return;
    const handle = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startWidth = sidebarStore.railWidth;

    // Capture so the drag survives the pointer crossing into the card (or off
    // the window entirely) — without it the rail would stick the moment the
    // cursor outran it.
    handle.setPointerCapture(event.pointerId);
    // Suppresses the rail's own width transition and holds the resize cursor
    // for the whole gesture, wherever the pointer is. See app.css.
    document.documentElement.classList.add('is-rail-resizing');
    event.preventDefault();

    const move = (e: PointerEvent) => sidebarStore.setRailWidth(startWidth + e.clientX - startX);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      document.documentElement.classList.remove('is-rail-resizing');
      sidebarStore.commitRailWidth();
    };

    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  // The standard window-splitter keys, so the rail is reachable without a
  // pointer. Stopped from propagating because the same arrows turn pages in the
  // reader and step the review deck, both of which listen on the window.
  function handleRailKeydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 48 : 16;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = sidebarStore.railWidth - step;
    else if (event.key === 'ArrowRight') next = sidebarStore.railWidth + step;
    else if (event.key === 'Home') next = RAIL_MIN_WIDTH;
    else if (event.key === 'End') next = RAIL_MAX_WIDTH;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    sidebarStore.setRailWidth(next);
    sidebarStore.commitRailWidth();
  }

  // Own the @mention badge-polling lifecycle, tied to this shell's lifetime. Both
  // the desktop sidebar bell and the mobile bottom-bar bell are pure consumers; if
  // either component owned start/stop, unmounting it (e.g. the mobile bar when the
  // reader opens) would tear down polling for the other. start() is idempotent;
  // stop() also clears per-account state, so it doubles as logout cleanup.
  $effect(() => {
    if (!browser || !auth.isAuthenticated) return;
    notificationsStore.start();
    return () => notificationsStore.stop();
  });

  // Apply article font preference to document
  $effect(() => {
    if (browser) {
      document.documentElement.setAttribute('data-article-font', preferences.articleFont);
    }
  });

  // Apply article font size preference to document. It's now an arbitrary px
  // value (not a fixed xs…xl scale), so drive the CSS var directly.
  $effect(() => {
    if (browser) {
      document.documentElement.style.setProperty(
        '--article-font-size',
        `${preferences.articleFontSize}px`
      );
    }
  });

  // Flag the document for as long as this shell is mounted.
  //
  // The framed layout's outermost half has to live on html/body — only they can
  // stop the *document* scrolling, and only the document's background bleeds
  // under the browser chrome and into the overscroll gutter. But app.css is
  // shared with the logged-out marketing pages, /terms, /privacy and the /dev
  // harness, which are ordinary window-scrolling documents. This class is what
  // keeps those rules to the app. See "The framed shell is pinned" in app.css.
  $effect(() => {
    if (!browser) return;
    document.documentElement.classList.add('has-app-shell');
    return () => document.documentElement.classList.remove('has-app-shell');
  });

  // Carry the frame's ground colour into `theme-color`.
  //
  // Above the breakpoint the app sits on --color-canvas, not on the body's
  // white. Safari paints its address bar — and an installed PWA's status bar —
  // from theme-color, so app.html's white/near-black pair draws a mismatched
  // band above a grey frame, and the ground stops at the shell instead of
  // running full bleed. Below the breakpoint the app really is Surface edge to
  // edge and the authored values are the right ones, so they're restored.
  //
  // Retint the existing tags rather than appending one: a browser takes the
  // FIRST theme-color whose media matches, and app.html's light/dark pair
  // already matches, so an appended tag would never win. All of them get the
  // same value — the token has already resolved for whichever scheme the
  // browser is in, which is the same scheme it picks the tag by. Reading the
  // live token rather than restating the hex keeps this from drifting off
  // app.css. A theme pinned in Settings re-resolves the token, so it re-syncs
  // too (applyColorScheme points the tags' media at the pinned scheme).
  $effect(() => {
    if (!browser) return;
    void preferences.colorScheme;
    void newDesign.on;
    const framed = window.matchMedia(SHELL_FRAMED_QUERY);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const tags = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const authored = tags.map((tag) => tag.content);
    const restore = () => tags.forEach((tag, i) => (tag.content = authored[i]));

    const sync = () => {
      // On a phone the new design is on the ground too, but not what's read on it.
      const reading = document.body.classList.contains('reader-open');
      if (!framed.matches && (!newDesign.on || reading)) return restore();
      const canvas = getComputedStyle(document.documentElement)
        .getPropertyValue('--color-canvas')
        .trim();
      if (canvas) tags.forEach((tag) => (tag.content = canvas));
    };

    sync();
    framed.addEventListener('change', sync);
    scheme.addEventListener('change', sync);
    const reader = new MutationObserver(sync);
    reader.observe(document.body, { attributeFilter: ['class'] });
    return () => {
      framed.removeEventListener('change', sync);
      scheme.removeEventListener('change', sync);
      reader.disconnect();
      restore();
    };
  });
</script>

<svelte:window
  onkeydowncapture={keyboardStore.handlePlaceKey}
  onkeydown={keyboardStore.handleKeydown}
/>

<svelte:head>
  <title>{pageTitle}</title>
</svelte:head>

<KeyboardShortcutsModal />
<RefreshProgressBar />
<ShareComposer />
<BlueskyComposer />
<IntegrationSaveDialog />
<ShelfCollectionPicker />
<ResurfacePicker />
<EditSavedDetails />
<SembleConnectionDialog />
<GlobalFileDrop />
<SpacesChoicesDialog />

{#if searchStore.isOpen}
  <SearchOverlay />
{/if}

<div class="app-shell">
  {#if auth.scopeUpgradeRequired}
    {@const feature = auth.scopeUpgradeFeature}
    <div class="scope-upgrade-banner">
      <span
        >{feature
          ? `${SCOPE_FEATURE_LABELS[feature]} needs your permission to continue.`
          : 'Your sign-in needs refreshing.'}
        <button
          class="reauth-link"
          disabled={auth.grantingPermissions}
          onclick={() => auth.grantPermissions(feature ? [feature] : [])}
          >{feature ? 'Allow access' : 'Refresh access'}</button
        ></span
      >
      <button class="dismiss-btn" onclick={() => auth.dismissScopeUpgrade()}>Dismiss</button>
    </div>
  {/if}

  {#if spacesPermission.visible && !auth.scopeUpgradeRequired}
    <div class="scope-upgrade-banner" role="region" aria-label="Your private space">
      <span
        >Skyreader can now keep your library in a private space in your own account.
        <a class="reauth-link" href={docsUrl('privateSpace')} target="_blank" rel="noopener"
          >Learn more</a
        >
        <span aria-hidden="true">·</span>
        <button
          class="reauth-link"
          disabled={spacesPermission.busy || auth.grantingPermissions}
          onclick={() => spacesPermission.allow()}>Allow access</button
        ></span
      >
      <button class="dismiss-btn" onclick={() => spacesPermission.dismiss()}>Dismiss</button>
    </div>
  {/if}

  {#if !newDesign.on}<SyncLimitBanner />{/if}

  <div class="shell-frame" class:places={newDesign.on}>
    {#if newDesign.active}
      <div class="shell-places"><PlacesBar /></div>
    {:else if newDesign.on}
      <div class="shell-end" bind:offsetWidth={endWidth}><PlacesEnd /></div>
    {/if}

    <!-- The toolbar strip: the current page's own control bar, on the ground
         above the card. Pages move their bar in here with the `shellToolbar`
         action; the slot is empty until they do. Over the rail the strip is the
         rail's own top — the account row heads it (see .shell-rail). -->
    <div class="shell-toolbar" id={SHELL_TOOLBAR_ID} bind:this={toolbarEl}></div>

    <div class="shell-rail" bind:this={railEl}>
      <Sidebar />
    </div>

    <!-- The rail's drag handle. It lives in the frame's column gap rather than
         on either edge, so neither the rail nor the card owns it.
         A focusable `separator` is the ARIA window-splitter pattern and *is*
         interactive; the linter's table only knows the static kind. -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="shell-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={sidebarStore.railWidth}
      aria-valuemin={RAIL_MIN_WIDTH}
      aria-valuemax={RAIL_MAX_WIDTH}
      tabindex="0"
      title="Drag to resize (double-click to reset)"
      onpointerdown={startRailResize}
      onkeydown={handleRailKeydown}
      ondblclick={() => sidebarStore.resetRailWidth()}
    ></div>

    <button
      class="mobile-menu-btn"
      onclick={() => sidebarStore.toggleMobile()}
      aria-label="Open menu"
    >
      &#x2630;
    </button>

    <div class="shell-card">
      <main id={APP_SCROLL_ID} class="shell-scroll" bind:this={scrollEl}>
        {#if newDesign.on}<SyncLimitBanner />{/if}
        <div class="shell-page">{@render children()}</div>
      </main>
    </div>
  </div>
</div>

<style>
  /* ── The shell frame ─────────────────────────────────────────────
     In the framed layout (above 1000px, or above 850px with a mouse —
     see lib/utils/shellMedia.js) the app is a framed workspace: a recessed ground
     (--color-canvas) carrying a navigation rail and a toolbar strip,
     with the content in a white card pinned to the viewport. The card
     is the scroll container (#app-scroll), so its edges never move —
     which is the whole point of the frame, and the reason the toolbar
     lives out here on the ground instead of inside the card.

     In the phone layout this all switches off: block flow, window
     scroll, no frame. The mobile bottom bar and pull-to-refresh both
     depend on the window scrolling, and an inner scroll container
     would also stop iOS collapsing its URL bar. See appScroll.ts. */
  .app-shell {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
  }

  .shell-frame {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* Toolbar strip and rail handle exist only in the framed layout. */
  .shell-toolbar,
  .shell-resizer {
    display: none;
  }

  .shell-scroll {
    flex: 1;
    width: 100%;
    padding: 0.5rem;
  }

  .mobile-menu-btn {
    display: none;
    position: fixed;
    top: 1rem;
    left: 1rem;
    z-index: 45;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 6px;
    font-size: var(--text-2xl);
    cursor: pointer;
    padding: 0.5rem 0.75rem;
    color: var(--color-text);
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
  }

  @media (--shell-framed) {
    .app-shell {
      height: 100vh;
      height: 100dvh;
      min-height: 0;
      background: var(--color-canvas);
      overflow: hidden;
    }

    /* One grid owns both rows: the toolbar strip and the workspace
       beneath it share the same two columns, so the page's control bar
       lands in exactly the column its content occupies.

       The ground is painted on the document (app.css) so it bleeds under the
       browser chrome and the safe areas; this padding is what keeps the toolbar
       and the card out of them. The top edge takes no --shell-gap of its own —
       the strip sits on the viewport's top edge, inset only by the status bar. */
    .shell-frame {
      display: grid;
      /* A rail widened on a big screen gives way in a narrow window (the frame
         now runs down to 851px with a mouse), so the card keeps ~520px. */
      grid-template-columns: min(var(--sidebar-width), calc(100vw - 540px)) minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      column-gap: var(--shell-gap);
      padding: var(--safe-area-top) calc(var(--shell-gap) + var(--safe-area-right))
        calc(var(--shell-gap) + var(--safe-area-bottom))
        calc(var(--shell-gap) + var(--safe-area-left));
    }

    /* Above the sidebar (z-index 50) so the page bar's navigation dropdown
       opens over the rail; below the reading overlay (z-index 100), which
       is meant to cover the whole frame. The card deliberately takes no
       z-index — a stacking context here would trap that overlay. */
    .shell-toolbar {
      grid-area: 1 / 2;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      min-height: var(--shell-bar-height);
      min-width: 0;
      position: relative;
      z-index: 60;
    }

    /* The rail spans the toolbar row as well as the workspace row, so its own
       first item — the account row — heads the frame where the wordmark used to,
       level with the page's control bar beside it. Both rows are at least
       --shell-bar-height and centre their contents, which is what keeps the two
       on one line even when the page's bar grows a second row. */
    .shell-rail {
      grid-area: 1 / 1 / 3 / 2;
      min-height: 0;
      min-width: 0;
    }

    /* Sized to the gap but drawn wider than it, centred on it: the gap is
       8px, which is a line to look at and not a target to hit. The overhang
       lands on the card's scrollbar gutter and the rail's padding, so it
       covers nothing clickable — but it does have to sit above the rail
       (z-index 50) to receive the press, and below the toolbar (60). */
    .shell-resizer {
      display: block;
      grid-area: 1 / 1 / 3 / 2;
      justify-self: end;
      position: relative;
      z-index: 55;
      width: 15px;
      margin-right: calc(-7px - var(--shell-gap) / 2);
      cursor: col-resize;
      touch-action: none;
    }

    /* Nothing at rest — the gap already separates rail from card. The line
       appears only once the handle is addressed, so the frame stays quiet.
       Border tone is too close to the ground to read here (#e0e0e0 on #f1f1f1),
       so it's the secondary text tone held back by opacity: visible enough to
       be an affordance, faint enough not to become a divider. */
    .shell-resizer::before {
      content: '';
      position: absolute;
      inset-block: 0;
      left: 50%;
      transform: translateX(-50%);
      width: 2px;
      border-radius: 1px;
      background: var(--color-text-secondary);
      opacity: 0;
      transition:
        opacity 0.15s ease,
        background-color 0.15s ease;
    }

    .shell-resizer:hover::before {
      opacity: 0.4;
    }

    /* Being dragged, or focused by keyboard: the handle is now the thing being
       operated, so it takes One Blue at full strength. Pointer capture holds
       :active for the whole gesture, and the drag class covers the case where
       it doesn't. */
    .shell-resizer:active::before,
    .shell-resizer:focus-visible::before,
    :global(html.is-rail-resizing) .shell-resizer::before {
      background: var(--color-primary);
      opacity: 1;
    }

    /* The line is the focus indicator — a ring around a 15px strip in an 8px
       gap would only bleed onto the rail and the card. */
    .shell-resizer:focus-visible {
      outline: none;
    }

    @media (prefers-reduced-motion: reduce) {
      .shell-resizer::before {
        transition: none;
      }
    }

    .shell-card {
      grid-area: 2 / 2;
      min-width: 0;
      min-height: 0;
      background: var(--color-bg);
      border: 1px solid var(--color-border);
      border-radius: var(--shell-radius);
      overflow: hidden;
    }

    .shell-scroll {
      height: 100%;
      overflow-y: auto;
      overscroll-behavior: contain;
      /* Symmetric gutters keep the 800px reading column centred on the same
         axis as the toolbar above it, classic scrollbars or not. */
      scrollbar-gutter: stable both-edges;
    }
  }

  .shell-page {
    display: contents;
  }

  /* The new design: the bar of places floats at the top of the window, and the
     page, with its own control bar, scrolls away under it. */
  @media (--shell-framed) {
    .shell-frame.places {
      grid-template-rows: var(--places-bar-height) minmax(0, 1fr);
      grid-template-columns: minmax(0, 1fr);
      padding: var(--safe-area-top) var(--safe-area-right) 0 var(--safe-area-left);
    }

    .places .shell-toolbar {
      --color-text-secondary: var(--ground-dim);
    }

    /* Only what's in it takes the pointer: the page shows on either side. */
    .shell-places {
      grid-area: 1 / 1 / 2 / -1;
      position: relative;
      z-index: 61;
      pointer-events: none;
      --color-text-secondary: var(--ground-dim);
    }

    /* Over the ground the reader lays (SavedReader), which stops below the bar. */
    :global(body.reader-on-ground) .shell-places {
      z-index: 65;
    }

    /* Reading in full screen (ReaderPages). */
    :global(body.reader-full) .shell-places {
      visibility: hidden;
    }

    /* No rail: what it lists is in the bar and at the top of Feeds. */
    .places .shell-rail,
    .places .shell-resizer {
      display: none;
    }

    .places .shell-card {
      grid-area: 1 / 1 / -1 / -1;
      border: 0;
      border-radius: 0;
      background: none;
    }

    /* The padding is what sticky parts of a page stop under. */
    .places .shell-scroll {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      padding: calc(var(--places-bar-height) + 0.5rem) 0.5rem
        calc(var(--shell-gap) + var(--safe-area-bottom));
      scroll-padding-top: var(--places-bar-height);
    }

    .places .shell-toolbar {
      flex: none;
      min-height: 0;
    }

    /* Level with a name that stands in the page itself. */
    .places .shell-toolbar > :global(*) {
      margin-top: 0.5rem;
    }

    /* A page on a sheet of its own. */
    .places .shell-page {
      display: block;
      flex: 1 0 auto;
      box-sizing: border-box;
      min-width: 0;
      padding: 0.5rem;
      border: 1px solid var(--color-border);
      border-radius: var(--shell-radius);
      background: var(--color-bg);
    }

    /* One that lies on the ground itself. */
    .places .shell-page:has(:global(.lies-on-ground)) {
      padding: 0;
      border: 0;
      background: none;
    }

    /* As wide as Sites' cards get, so the tabs and the switch over a page stay
       put between views. */
    .places .shell-scroll > * {
      width: 100%;
      max-width: 1440px;
      margin-inline: auto;
    }

    .places .shell-page:has(:global(.lies-on-ground)) {
      max-width: none;
    }

    /* A sheet is no wider than what's on it, and nor is a name over it. The strip is
       put in the scroller by script, hence its :global: Svelte would drop the rule. */
    .places .shell-scroll:not(:has(:global(.lies-on-ground))) > .shell-page,
    .places
      .shell-scroll:not(:has(:global(.lies-on-ground), :global(.feed-tabs)))
      > :global(.shell-toolbar) {
      max-width: 64rem;
    }

    /* The linkblog's is only its column, so its name is over its first line. */
    .places .shell-scroll:has(:global(.own-linkblog)) > .shell-page,
    .places .shell-scroll:has(:global(.own-linkblog)) > :global(.shell-toolbar) {
      max-width: 52rem;
    }
  }

  /* The same on a phone: the page scrolls with its name, on the ground or as a
     sheet that comes up from the bottom, and the pill of places is over its foot
     (MobileBottomBar). */
  @media (--shell-mobile) {
    .shell-frame.places {
      position: relative;
      padding-top: var(--safe-area-top);
    }

    /* Level with the page's name, and scrolls away with it. */
    .shell-end {
      position: absolute;
      top: calc(var(--safe-area-top) + 0.75rem);
      right: 0.75rem;
      /* Its menu goes over the pill (10). */
      z-index: 11;
      --color-text-secondary: var(--ground-dim);
    }

    :global(body.reader-open) .shell-end {
      visibility: hidden;
    }

    /* No drawer: the bar and Feeds' name have what it lists. */
    .places .shell-rail {
      display: none;
    }

    .places .shell-card,
    .places .shell-scroll {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 0;
      padding: 0;
    }

    .places .shell-toolbar {
      display: block;
      --color-text-secondary: var(--ground-dim);
    }

    /* A tablet's linkblog keeps to its column. */
    .places .shell-scroll:has(:global(.own-linkblog)) > :global(.shell-toolbar) {
      width: 100%;
      max-width: 800px;
      margin-inline: auto;
    }

    .places .shell-page {
      flex: 1;
      display: block;
      min-width: 0;
      padding-top: 0.5rem;
      border-radius: 18px 18px 0 0;
      background: var(--color-bg);
    }

    .places .shell-page:has(:global(.lies-on-ground)) {
      padding-top: 0;
      border-radius: 0;
      background: none;
    }
  }

  .scope-upgrade-banner {
    background: var(--color-warning-bg, #fff3cd);
    color: var(--color-warning-text, #856404);
    border-bottom: 1px solid var(--color-warning-border, #ffc107);
    padding: 0.625rem 1rem;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    font-size: var(--text-md);
    text-align: center;
    position: sticky;
    top: 0;
    z-index: 11;
    flex-shrink: 0;
  }

  .scope-upgrade-banner .reauth-link {
    color: inherit;
    font-weight: var(--weight-semibold);
    text-decoration: underline;
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-size: inherit;
    cursor: pointer;
  }

  .scope-upgrade-banner .dismiss-btn {
    background: none;
    border: 1px solid var(--color-warning-text, #856404);
    color: inherit;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    cursor: pointer;
    font-size: var(--text-xs);
    white-space: nowrap;
  }

  .scope-upgrade-banner .dismiss-btn:hover {
    background: rgba(0, 0, 0, 0.05);
  }
</style>
