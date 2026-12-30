<script lang="ts">
  import FeedPageHeader from './FeedPageHeader.svelte';
  import PageMenu from './PageMenu.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import MobileBottomBar from './MobileBottomBar.svelte';
  import MobileFeedSwitcher from './MobileFeedSwitcher.svelte';
  import { perfBegin, PERF_SHEET_OPEN } from '$lib/utils/perfMarks';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import NotificationList from '$lib/components/NotificationList.svelte';
  import { notificationsStore } from '$lib/stores/notifications.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { appScrollTo } from '$lib/utils/appScroll';

  // Navigation chrome for static (non-feed) pages like Settings, Sources, and
  // Discover. On desktop it renders the sticky FeedPageHeader (title + nav
  // dropdown, controls hidden); on mobile it renders the bottom bar whose feed
  // switcher is the only in-app way to navigate away (the installed PWA has no
  // browser back button). FeedPageHeader / MobileBottomBar each carry their own
  // breakpoint guards, so only one is ever visible.
  //
  // In the new design these pages lie on the ground: the name stands in the page,
  // over the start of the column it names. The page puts `static-page` and, in
  // the app, `lies-on-ground` on that column, and its width comes from here.
  interface Props {
    title: string;
    /** The column is Settings', with its sections beside it. */
    wide?: boolean;
    /** What's open has a way back of its own where the sections don't fit beside it. */
    hasWayBack?: boolean;
    /** True while a fullscreen reader is up. The reader carries its own bottom
     *  bar, so the page's one stands down — the same gate every feed surface
     *  applies (`FeedPage`, `HighlightsPage`). The desktop header stays, as it
     *  does there. */
    readerOpen?: boolean;
  }

  let { title, wide = false, hasWayBack = false, readerOpen = false }: Props = $props();

  let feedSwitcherOpen = $state(false);
  let notifSheetOpen = $state(false);
</script>

{#if newDesign.on}
  <div class="static-title" class:wide class:has-way-back={hasWayBack}>
    <PageTitle {title}>
      <!-- Says when the reader's offline. -->
      {#snippet menu()}<PageMenu />{/snippet}
    </PageTitle>
  </div>
{:else}
  <FeedPageHeader {title} hideControls />
{/if}

{#if mobileStore.isMobile && !readerOpen}
  <MobileBottomBar
    controlsVisible={true}
    currentTitle={title}
    onScrollToTop={() => appScrollTo({ top: 0, behavior: 'smooth' })}
    onOpenFeedSwitcher={() => {
      perfBegin(PERF_SHEET_OPEN);
      feedSwitcherOpen = true;
    }}
    onOpenFilterSheet={() => {}}
    onOpenNotifications={() => {
      notifSheetOpen = true;
      void notificationsStore.load();
    }}
    hasActiveFilters={false}
    hideFilterButton
  />

  <BottomSheet
    open={feedSwitcherOpen}
    onclose={() => (feedSwitcherOpen = false)}
    title="Switch Feed"
    keepMounted
  >
    <MobileFeedSwitcher
      open={feedSwitcherOpen}
      onclose={() => (feedSwitcherOpen = false)}
      currentTitle={title}
    />
  </BottomSheet>

  <BottomSheet
    open={notifSheetOpen}
    onclose={() => {
      notifSheetOpen = false;
      void notificationsStore.markAllSeen();
    }}
    title="Notifications"
  >
    <NotificationList onItemClick={() => (notifSheetOpen = false)} />
  </BottomSheet>
{/if}

<style>
  /* As wide as the page under it, so the name is over its edge. */
  .static-title,
  :global(html.new-design .static-page.lies-on-ground) {
    max-width: 720px;
    margin-inline: auto;
  }

  .static-title.wide,
  :global(html.new-design .static-page.lies-on-ground.wide) {
    max-width: 880px;
  }

  :global(html.new-design .static-page.lies-on-ground) {
    padding-top: 0.25rem;
  }

  @media (--shell-framed) {
    .static-title {
      padding-top: 0.5rem;
    }
  }

  /* Settings' sections and what's in one are apart here, a column each. */
  @media (max-width: 1000px) {
    .static-title.wide,
    :global(html.new-design .static-page.lies-on-ground.wide) {
      max-width: 720px;
    }

    .static-title.has-way-back {
      display: none;
    }
  }
</style>
