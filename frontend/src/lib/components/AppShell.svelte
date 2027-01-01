<script lang="ts">
  // The authenticated app shell. Everything heavy (the IndexedDB data layer via
  // appManager, the feed stores, @mention polling) lives here so it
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
  import { dialogsStore } from '$lib/stores/dialogs.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { keyboardStore, type Shortcut } from '$lib/stores/keyboard.svelte';
  import { highlightReviewStore } from '$lib/stores/highlightReview.svelte';
  import { savedSearchStore } from '$lib/stores/savedSearch.svelte';
  import { searchStore } from '$lib/stores/search.svelte';
  import { canUseSearch } from '$lib/utils/search';
  import { openPdfZoom } from '$lib/utils/pdfZoom';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { channelPath, FEEDS_PATH } from '$lib/utils/viewNav';
  import { PLACES, placeFor, type Place } from '$lib/utils/places';
  import { besideStore } from '$lib/stores/beside.svelte';
  import { filteredViewsStore } from '$lib/stores/filteredViews.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { syncAutoRuleChannels } from '$lib/stores/channelAutoUpdate.svelte';
  import { completeFollowsGrant } from '$lib/utils/followsChannel';
  import { shareComposerStore } from '$lib/stores/shareComposer.svelte';
  import { blueskyComposerStore } from '$lib/stores/blueskyComposer.svelte';
  import AddModal from '$lib/components/add/AddModal.svelte';
  import FilteredViewModal from '$lib/components/FilteredViewModal.svelte';
  import PlacesEnd from '$lib/components/PlacesEnd.svelte';
  import PlacesBar from '$lib/components/PlacesBar.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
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

  // Going to a place: `g` and its letter, which the bar shows.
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

    const views: Pick<Shortcut, 'key' | 'shift' | 'description' | 'action' | 'condition'>[] = [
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
    ];
    for (const view of views) {
      keyboardStore.register({
        ...view,
        afterG: true,
        category: 'Views',
        condition: () => auth.isAuthenticated && (view.condition?.() ?? true),
      });
    }
    keyboardStore.register({
      key: 'g',
      description: 'Go to a place',
      category: 'Navigation',
      action: keyboardStore.awaitPlace,
      // Not behind a dialog, which a list opened beside the page would leave standing.
      condition: () => auth.isAuthenticated && !document.querySelector('.modal-backdrop'),
    });
    return () => {
      keyboardStore.unregister('g');
      for (const { key, shift } of views) keyboardStore.unregister(key, shift, true);
    };
  });

  // `[` and `]`: the tab to the left or right across the top of Feeds.
  function stepAlong(direction: 1 | -1) {
    const open = $page.url.searchParams.get('view');
    const channels = filteredViewsStore.views;
    const paths = [FEEDS_PATH, ...channels.map(({ uuid }) => channelPath(uuid))];
    const at = channels.findIndex(({ uuid }) => uuid === open) + 1;
    void goto(paths[(at + direction + paths.length) % paths.length]);
  }

  // A channel made by a rule takes in the sources that come to match it.
  $effect(() => {
    void subscriptionsStore.subscriptions;
    void syncAutoRuleChannels();
  });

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

  const canStepAlong = () => auth.isAuthenticated && placeFor($page.url) === 'feeds';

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
      action: () => dialogsStore.toggleAddModal(),
      condition: () => auth.isAuthenticated,
    });

    // `/` is search. With full-text search (utils/search.ts) it opens the search
    // overlay from anywhere, focused — or refocuses it if it's already open. Without
    // it, `/` searches the saved list when the saved page is mounted, else it opens
    // the overlay over what's on this device. Registered once here rather than
    // re-registered per page, because the store keys shortcuts by key: a second
    // '/' registration would clobber this one and take the fallbacks with it.
    // An open page covers the saved list, so over one it's the overlay.
    // Gated on `available` (the saved page is mounted *now*) rather than on the
    // view filters, which keep their last value after that page unmounts.
    keyboardStore.register({
      key: '/',
      description: 'Search',
      category: 'Navigation',
      action: () => {
        const overSaves = savedSearchStore.available && !keyboardStore.isListCovered;
        if (overSaves && !canUseSearch(auth.user)) savedSearchStore.openSearch();
        else searchStore.open();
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
    if (mobileStore.isMobile) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Enter' && noteClicked(e);
    document.addEventListener('click', noteClicked, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('click', noteClicked, true);
      document.removeEventListener('keydown', onKey, true);
    };
  });

  // A phone's page names stop short of the buttons at the top right, which are
  // more for some readers (search).
  let endWidth = $state(0);
  $effect(() => {
    if (!endWidth) return;
    document.documentElement.style.setProperty('--places-end-width', `${endWidth}px`);
    return () => document.documentElement.style.removeProperty('--places-end-width');
  });

  // Own the @mention badge-polling lifecycle, tied to this shell's lifetime. Both
  // the bar's bell (PlacesEnd) is a pure consumer; if it owned start/stop, crossing
  // the breakpoint would tear polling down. start() is idempotent;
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

  // Flag the document for as long as this shell is mounted. Before the theme-color
  // effect below, which reads the ground this sets.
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
  // The app sits on --color-canvas, not on the body's white. Safari paints its
  // address bar (and an installed PWA's status bar) from theme-color, so app.html's
  // white/near-black pair would draw a mismatched band above the ground. On a phone
  // the page being read is Surface edge to edge, so the authored values are restored
  // there.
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
    const framed = window.matchMedia(SHELL_FRAMED_QUERY);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const tags = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const authored = tags.map((tag) => tag.content);
    const restore = () => tags.forEach((tag, i) => (tag.content = authored[i]));

    const sync = () => {
      const reading = document.body.classList.contains('reader-open');
      if (!framed.matches && reading) return restore();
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
<AddModal />
<FilteredViewModal
  open={dialogsStore.channelModalOpen}
  editingViewId={dialogsStore.editingChannelId}
  initialChannelType={dialogsStore.initialChannelType}
  onclose={() => dialogsStore.closeChannelModal()}
  oncreated={(id) => goto(channelPath(id))}
  ondeleted={() => goto(FEEDS_PATH)}
/>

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

  <div class="shell-frame">
    {#if mobileStore.isMobile}
      <div class="shell-end" bind:offsetWidth={endWidth}><PlacesEnd /></div>
    {:else}
      <div class="shell-places"><PlacesBar /></div>
    {/if}

    <main id={APP_SCROLL_ID} class="shell-scroll">
      <!-- The toolbar strip: the current page's own control bar, on the ground over
           the page. Pages move their bar in here with the `shellToolbar` action; the
           slot is empty until they do. -->
      <div class="shell-toolbar" id={SHELL_TOOLBAR_ID}></div>
      <SyncLimitBanner />
      <div class="shell-page">{@render children()}</div>
    </main>
  </div>
</div>

<style>
  /* ── The shell frame ─────────────────────────────────────────────
     In the framed layout (above 1000px, or above 850px with a mouse, see
     lib/utils/shellMedia.js) the app is pinned to the viewport: the bar of places
     floats at the top of the window, and the page, with its own control bar,
     scrolls away under it, on the ground (--color-canvas). <main> is the scroll
     container (#app-scroll).

     In the phone layout the window scrolls: pull-to-refresh depends on it, and an
     inner scroll container would also stop iOS collapsing its URL bar. See
     appScroll.ts. */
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

  .shell-scroll {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .shell-toolbar {
    --color-text-secondary: var(--ground-dim);
  }

  @media (--shell-framed) {
    .app-shell {
      height: 100vh;
      height: 100dvh;
      min-height: 0;
      background: var(--color-canvas);
      overflow: hidden;
    }

    /* The ground is painted on the document (app.css) so it bleeds under the
       browser chrome and the safe areas; this padding keeps the page out of them. */
    .shell-frame {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: var(--places-bar-height) minmax(0, 1fr);
      padding: var(--safe-area-top) var(--safe-area-right) 0 var(--safe-area-left);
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

    /* The padding is what sticky parts of a page stop under. It deliberately takes no
       z-index: a stacking context here would trap the reading overlay. */
    .shell-scroll {
      grid-area: 1 / 1 / -1 / -1;
      min-height: 0;
      height: 100%;
      overflow-y: auto;
      overscroll-behavior: contain;
      /* Symmetric gutters keep the reading column centred on the same axis as the
         bar above it, classic scrollbars or not. */
      scrollbar-gutter: stable both-edges;
      box-sizing: border-box;
      padding: calc(var(--places-bar-height) + 0.5rem) 0.5rem
        calc(var(--shell-gap) + var(--safe-area-bottom));
      scroll-padding-top: var(--places-bar-height);
    }

    /* Over the page, for what opens from it. */
    .shell-toolbar {
      flex: none;
      display: flex;
      flex-direction: column;
      min-width: 0;
      position: relative;
      z-index: 60;
    }

    /* Level with a name that stands in the page itself. */
    .shell-toolbar > :global(*) {
      margin-top: 0.5rem;
    }

    /* A page on a sheet of its own. */
    .shell-page {
      flex: 1 0 auto;
      box-sizing: border-box;
      min-width: 0;
      padding: 0.5rem;
      border: 1px solid var(--color-border);
      border-radius: var(--shell-radius);
      background: var(--color-bg);
    }

    /* As wide as Sites' cards get, so the tabs and the switch over a page stay
       put between views. */
    .shell-scroll > * {
      width: 100%;
      max-width: 1440px;
      margin-inline: auto;
    }

    /* One that lies on the ground itself. */
    .shell-page:has(:global(.lies-on-ground)) {
      max-width: none;
      padding: 0;
      border: 0;
      background: none;
    }

    /* A sheet is no wider than what's on it, and nor is a name over it. */
    .shell-scroll:not(:has(:global(.lies-on-ground))) > .shell-page,
    .shell-scroll:not(:has(:global(.lies-on-ground), :global(.feed-tabs))) > .shell-toolbar {
      max-width: 64rem;
    }

    /* The linkblog's is only its column, so its name is over its first line. */
    .shell-scroll:has(:global(.own-linkblog)) > .shell-page,
    .shell-scroll:has(:global(.own-linkblog)) > .shell-toolbar {
      max-width: 52rem;
    }
  }

  /* On a phone the page scrolls with its name, on the ground or as a sheet that
     comes up from the bottom, and the pill of places is over its foot
     (MobileBottomBar). */
  @media (--shell-mobile) {
    .shell-frame {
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

    /* A tablet's linkblog keeps to its column. */
    .shell-scroll:has(:global(.own-linkblog)) > .shell-toolbar {
      width: 100%;
      max-width: 800px;
      margin-inline: auto;
    }

    .shell-page {
      flex: 1;
      min-width: 0;
      padding-top: 0.5rem;
      border-radius: 18px 18px 0 0;
      background: var(--color-bg);
    }

    .shell-page:has(:global(.lies-on-ground)) {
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
