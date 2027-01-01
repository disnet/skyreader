<script lang="ts">
  import PageMenu from './PageMenu.svelte';
  import PageTitle from '$lib/components/common/PageTitle.svelte';
  import MobileBottomBar from './MobileBottomBar.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { appScrollTo } from '$lib/utils/appScroll';

  // The name, and a phone's bar, of pages without a list, like Settings, Sources and
  // Discover. They lie on the ground: the name stands in the page, over the start of
  // the column it names. The page puts `static-page` and, in the app, `lies-on-ground`
  // on that column, and its width comes from here.
  interface Props {
    title: string;
    /** The column is Settings', with its sections beside it. */
    wide?: boolean;
    /** What's open has a way back of its own where the sections don't fit beside it. */
    hasWayBack?: boolean;
    /** True while a fullscreen reader is up. The reader carries its own bottom
     *  bar, so the page's one stands down — the same gate every feed surface
     *  applies (`FeedPage`, `HighlightsPage`). */
    readerOpen?: boolean;
  }

  let { title, wide = false, hasWayBack = false, readerOpen = false }: Props = $props();
</script>

<div class="static-title" class:wide class:has-way-back={hasWayBack}>
  <PageTitle {title}>
    <!-- Says when the reader's offline. -->
    {#snippet menu()}<PageMenu />{/snippet}
  </PageTitle>
</div>

{#if mobileStore.isMobile && !readerOpen}
  <MobileBottomBar
    controlsVisible={true}
    onScrollToTop={() => appScrollTo({ top: 0, behavior: 'smooth' })}
  />
{/if}

<style>
  /* As wide as the page under it, so the name is over its edge. `html.has-app-shell`
     is there to outrank each page's own rule for its column. */
  .static-title,
  :global(html.has-app-shell .static-page.lies-on-ground) {
    max-width: 720px;
    margin-inline: auto;
  }

  .static-title.wide,
  :global(html.has-app-shell .static-page.lies-on-ground.wide) {
    max-width: 880px;
  }

  :global(html.has-app-shell .static-page.lies-on-ground) {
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
    :global(html.has-app-shell .static-page.lies-on-ground.wide) {
      max-width: 720px;
    }

    .static-title.has-way-back {
      display: none;
    }
  }
</style>
