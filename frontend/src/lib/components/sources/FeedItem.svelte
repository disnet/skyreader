<script lang="ts">
  import { getFaviconUrl } from '$lib/utils/favicon';
  import type { Subscription } from '$lib/types';
  import type { ErrorDetails } from '$lib/stores/feedStatus.svelte';
  import FeedErrorPopover from './FeedErrorPopover.svelte';
  import Icon from '../Icon.svelte';
  import { getSourceDisplay } from '$lib/utils/sourceDisplay';

  interface Props {
    subscription: Subscription;
    unreadCount: number;
    /** Something in it came since the last visit: the quiet stand-in for a count. */
    isNew?: boolean;
    isActive: boolean;
    // Per-feed state is binary: the crawler either reports this feed as broken or
    // it doesn't. There is no per-feed "loading" — a refresh is one archive-wide
    // timeline request, not a fetch of this feed. See feedStatus.svelte.ts.
    hasError?: boolean;
    errorMessage?: string;
    errorDetails?: ErrorDetails | null;
    onSelect: () => void;
    onContextMenu: (e: MouseEvent) => void;
    onTouchStart: (e: TouchEvent) => void;
    onTouchEnd: (e: TouchEvent) => void;
    onTouchMove: () => void;
    onRetry: () => void | Promise<unknown>;
    onMoreClick: (e: MouseEvent) => void;
  }

  const MIN_SPINNER_TIME = 600;

  let {
    subscription,
    unreadCount,
    isNew = false,
    isActive,
    hasError = false,
    errorMessage = '',
    errorDetails = null,
    onSelect,
    onContextMenu,
    onTouchStart,
    onTouchEnd,
    onTouchMove,
    onRetry,
    onMoreClick,
  }: Props = $props();

  let isAtProto = $derived(subscription.sourceType?.startsWith('atproto.') ?? false);
  let sourceDisplay = $derived(
    getSourceDisplay(subscription.sourceType, subscription.feedUrl, subscription.siteUrl)
  );

  let faviconUrl = $derived(
    subscription.customIconUrl ||
      (isAtProto
        ? subscription.siteUrl
          ? getFaviconUrl(subscription.siteUrl)
          : '/icons/icon-192.svg'
        : getFaviconUrl(subscription.siteUrl || subscription.feedUrl || ''))
  );
  let faviconLoaded = $state(false);

  function handleFaviconLoad() {
    faviconLoaded = true;
  }

  function handleFaviconError() {
    faviconLoaded = true; // Show broken state rather than staying hidden
  }

  let showErrorPopover = $state(false);
  let errorIconRef: HTMLSpanElement | null = $state(null);
  let popoverPosition = $state({ top: 0, left: 0 });
  let hideTimeout: ReturnType<typeof setTimeout> | null = null;

  function handleErrorIconMouseEnter() {
    if (hideTimeout) {
      clearTimeout(hideTimeout);
      hideTimeout = null;
    }
    if (errorIconRef) {
      const rect = errorIconRef.getBoundingClientRect();
      popoverPosition = {
        top: rect.bottom + 4,
        left: rect.left,
      };
    }
    showErrorPopover = true;
  }

  function handleErrorIconMouseLeave() {
    hideTimeout = setTimeout(() => {
      showErrorPopover = false;
    }, 150);
  }

  function handlePopoverMouseEnter() {
    if (hideTimeout) {
      clearTimeout(hideTimeout);
      hideTimeout = null;
    }
  }

  function handlePopoverMouseLeave() {
    hideTimeout = setTimeout(() => {
      showErrorPopover = false;
    }, 150);
  }

  let retrying = $state(false);

  async function handleRetry() {
    if (retrying) return;
    retrying = true;

    const minTimePromise = new Promise((resolve) => setTimeout(resolve, MIN_SPINNER_TIME));
    const retryPromise = Promise.resolve(onRetry());

    await Promise.all([minTimePromise, retryPromise]);
    retrying = false;
  }
</script>

<div class="feed-item-wrapper">
  <button
    class="nav-item sub-item feed-item {sourceDisplay.pillClass}"
    class:active={isActive}
    class:has-error={hasError}
    onclick={onSelect}
    oncontextmenu={onContextMenu}
    ontouchstart={onTouchStart}
    ontouchend={onTouchEnd}
    ontouchmove={onTouchMove}
  >
    {#if hasError}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <span
        bind:this={errorIconRef}
        class="feed-error-icon"
        class:permanent={errorDetails?.isPermanent}
        onmouseenter={handleErrorIconMouseEnter}
        onmouseleave={handleErrorIconMouseLeave}>!</span
      >
    {:else if faviconUrl}
      <img
        src={faviconUrl}
        alt=""
        class="feed-favicon"
        class:favicon-loaded={faviconLoaded}
        onload={handleFaviconLoad}
        onerror={handleFaviconError}
      />
    {:else}
      <span class="feed-favicon-placeholder"></span>
    {/if}
    <span class="nav-label">{subscription.customTitle || subscription.title}</span>
    <span
      class="more-btn"
      role="button"
      tabindex="0"
      onclick={(e) => {
        e.stopPropagation();
        onMoreClick(e);
      }}
      onkeydown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onMoreClick(e as unknown as MouseEvent);
        }
      }}
      title="More options"
    >
      <Icon name="more-horizontal" size={14} />
    </span>
    {#if hasError}
      <span
        class="retry-btn"
        class:retrying
        role="button"
        tabindex="0"
        onclick={(e) => {
          e.stopPropagation();
          handleRetry();
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            handleRetry();
          }
        }}
        title="Retry"
      >
        {#if retrying}
          <span class="retry-spinner"></span>
        {:else}
          <Icon name="refresh-cw" size={12} />
        {/if}
      </span>
    {:else if unreadCount > 0}
      <span class="nav-count">{unreadCount}</span>
    {:else if isNew}
      <span class="new-dot" role="img" aria-label="New since your last visit"></span>
    {/if}
    <span class="source-type-icon" title={sourceDisplay.label} aria-label={sourceDisplay.label}>
      <Icon name={sourceDisplay.iconName as any} size={13} strokeWidth={2} />
    </span>
  </button>

  {#if showErrorPopover && errorDetails}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="error-popover-container"
      style="top: {popoverPosition.top}px; left: {popoverPosition.left}px;"
      onmouseenter={handlePopoverMouseEnter}
      onmouseleave={handlePopoverMouseLeave}
    >
      <FeedErrorPopover {errorDetails} />
    </div>
  {/if}
</div>

<style>
  .nav-item {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.5rem 0.75rem;
    background: none;
    border: none;
    border-radius: 12px;
    cursor: pointer;
    text-align: left;
    font: inherit;
    color: var(--color-text);
    transition: background-color 0.15s;
  }

  @media (hover: hover) {
    .nav-item:hover {
      background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.05));
    }
  }

  .nav-item.active {
    background-color: var(--color-sidebar-active, rgba(0, 102, 204, 0.1));
    color: var(--color-primary);
  }

  .nav-item.sub-item {
    padding-left: 0.75rem;
  }

  .nav-item.has-error {
    color: var(--color-error);
  }

  .nav-label {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--text-md);
  }

  .nav-count {
    flex-shrink: 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .new-dot {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-primary);
  }

  .nav-item.active .nav-count {
    color: var(--color-primary);
  }

  .feed-item-wrapper {
    position: relative;
  }

  .feed-item {
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
  }

  .feed-item.pill-rss,
  .feed-item.pill-newsletter {
    --source-accent: #9a6a3a;
  }

  .feed-item.pill-shares {
    --source-accent: #4f7f61;
  }

  .feed-item.pill-documents {
    --source-accent: #74609a;
  }

  .feed-item.pill-publication {
    --source-accent: #9a694b;
  }

  .feed-item.pill-linkblog {
    --source-accent: var(--color-primary);
  }

  .feed-item.pill-collection {
    --source-accent: #557f89;
  }

  .source-type-icon {
    flex-shrink: 0;
    width: 1.125rem;
    height: 1.125rem;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 999px;
    color: color-mix(in srgb, var(--source-accent) 72%, var(--color-text-secondary));
    background: color-mix(in srgb, var(--source-accent) 7%, transparent);
    border: 1px solid color-mix(in srgb, var(--source-accent) 12%, transparent);
  }

  .feed-favicon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    border-radius: 2px;
    opacity: 0;
    transition: opacity 0.2s ease;
  }

  .feed-favicon.favicon-loaded {
    opacity: 1;
  }

  .feed-favicon-placeholder {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    background: var(--color-border);
    border-radius: 2px;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .feed-error-icon {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-warning, #ff9800);
    color: white;
    border-radius: 50%;
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    cursor: help;
  }

  .feed-error-icon.permanent {
    background: var(--color-error);
  }

  .error-popover-container {
    position: fixed;
    z-index: 1000;
  }

  .retry-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 1.25rem;
    height: 1.25rem;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--color-text-secondary);
    font-size: var(--text-base);
    padding: 0;
    line-height: var(--leading-none);
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }

  .retry-btn.retrying {
    cursor: default;
    pointer-events: none;
  }

  .retry-spinner {
    width: 12px;
    height: 12px;
    border: 2px solid var(--color-border);
    border-top-color: var(--color-primary);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @media (hover: hover) {
    .retry-btn:hover {
      color: var(--color-primary);
    }
  }

  .more-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 1.25rem;
    height: 1.25rem;
    background: none;
    border: none;
    cursor: pointer;
    color: var(--color-text-secondary);
    font-size: var(--text-base);
    padding: 0;
    line-height: var(--leading-none);
    opacity: 1;
    transition: opacity 0.15s;
    flex-shrink: 0;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }

  @media (hover: hover) {
    .more-btn {
      opacity: 0;
    }

    .feed-item:hover .more-btn,
    .more-btn:focus {
      opacity: 1;
    }

    .more-btn:hover {
      color: var(--color-text);
      background-color: var(--color-bg-hover, rgba(0, 0, 0, 0.1));
      border-radius: 4px;
    }
  }

  @media (hover: hover) and (prefers-color-scheme: dark) {
    .nav-item:hover {
      background-color: var(--color-bg-hover, rgba(255, 255, 255, 0.05));
    }
  }
</style>
