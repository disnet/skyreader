<script lang="ts">
  // Home for an account with nothing in it yet: no sources, no saves. It leads
  // with saving, since a link pasted in is something everyone already knows how
  // to do, and the reader then follows the sites they keep saving from (the
  // Follow button in the reader's title area). What your Bluesky follows are
  // sharing comes second, as more to save. Bringing feeds over from another
  // reader folds away under one line: it's the right first step only for people
  // who already use one. The lanes take over as soon as there is a library.
  import { browser } from '$app/environment';
  import Icon from '$lib/components/Icon.svelte';
  import ImportOPMLModal from '$lib/components/ImportOPMLModal.svelte';
  import SaveLinkPanel from '$lib/components/add/SaveLinkPanel.svelte';
  import SourcesDiscovery from '$lib/components/sources/SourcesDiscovery.svelte';
  import HomeFollowsStart from './HomeFollowsStart.svelte';
  import {
    CHROME_EXTENSION_URL,
    FIREFOX_EXTENSION_URL,
    saveAnywhereUrl,
  } from '$lib/utils/saveAnywhere';
  import type { FollowLink } from '$lib/types';

  interface Props {
    /** False when the reader hid "Shared by people you follow" in Customize. */
    showFollows: boolean;
    onOpenFollowLink: (link: FollowLink) => void;
    onAddFeed: () => void;
    onAddHandle: () => void;
    /** Opens the welcome piece in the reader. */
    onOpenWelcome: () => void;
  }

  let { showFollows, onOpenFollowLink, onAddFeed, onAddHandle, onOpenWelcome }: Props = $props();

  let showImportModal = $state(false);

  // The one other way to save that fits this device: the extension on a desktop
  // browser that has one, the share sheet (set up in Settings) anywhere else.
  const saveAnywhereHref = browser
    ? saveAnywhereUrl(navigator.userAgent)
    : '/settings#save-anywhere';
  const saveAnywhereIsExtension =
    saveAnywhereHref === CHROME_EXTENSION_URL || saveAnywhereHref === FIREFOX_EXTENSION_URL;
  const isPhone = browser && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
</script>

<div class="first-run">
  <button
    type="button"
    class="welcome"
    aria-describedby="first-run-welcome-sub"
    onclick={onOpenWelcome}
  >
    <span class="welcome-icon"><Icon name="book-open" size={20} /></span>
    <span class="welcome-text">
      <span class="welcome-title">New here? Start with a two-minute tour</span>
      <span class="welcome-sub" id="first-run-welcome-sub"
        >What Skyreader does, and a few good articles to try saving.</span
      >
    </span>
    <Icon name="chevron-right" size={18} />
  </button>

  <section class="save-first" aria-labelledby="first-run-save-title">
    <h2 id="first-run-save-title">Save something to read</h2>
    <p class="lede">Paste a link to any article to read it later.</p>
    <SaveLinkPanel inline />
    <p class="save-anywhere">
      {#if saveAnywhereIsExtension}
        Easily save from anywhere with the
        <a href={saveAnywhereHref} target="_blank" rel="noopener noreferrer"
          >{saveAnywhereHref === FIREFOX_EXTENSION_URL ? 'Firefox' : 'Chrome'} extension</a
        >.
      {:else if isPhone}
        Easily save from any app with <a href={saveAnywhereHref}>its share menu</a>.
      {:else}
        <a href={saveAnywhereHref}>Easily save from anywhere</a>.
      {/if}
      Coming from Pocket or Instapaper? <a href="/settings#saved">Import your saves</a>.
    </p>
  </section>

  {#if showFollows}
    <div class="read-now">
      <HomeFollowsStart onOpen={onOpenFollowLink} limit={4} quiet />
    </div>
  {/if}

  <details class="feed-reader">
    <summary>
      <span>Coming from another feed reader?</span>
      <Icon name="chevron-down" size={16} />
    </summary>
    <p class="lede">
      Follow sites, blogs, and Atmosphere publications, and their new posts come to you in Feeds.
      You can also follow a site from any article you save.
    </p>

    <div class="add-actions">
      <button type="button" class="add-action" onclick={onAddFeed}>
        <Icon name="rss" size={16} />
        <span class="label">Follow a site or RSS feed</span>
        <Icon name="chevron-right" size={16} />
      </button>
      <button type="button" class="add-action" onclick={onAddHandle}>
        <Icon name="at-sign" size={16} />
        <span class="label">Follow an Atmosphere publication</span>
        <Icon name="chevron-right" size={16} />
      </button>
      <button type="button" class="add-action" onclick={() => (showImportModal = true)}>
        <Icon name="file-text" size={16} />
        <span class="label">Import OPML</span>
        <Icon name="chevron-right" size={16} />
      </button>
    </div>

    <div class="discovery">
      <SourcesDiscovery />
    </div>

    <p class="ownership">
      What you follow stays private on Skyreader. Atmospheric sync makes it portable across the
      Atmosphere, and public. <a href="/settings#subscriptions">Turn it on in Settings</a>
    </p>
  </details>
</div>

<ImportOPMLModal open={showImportModal} onclose={() => (showImportModal = false)} />

<style>
  /* One column, in order of how likely each is to be a new reader's first
     step: save, then what follows share, then (folded) bringing feeds over. */
  .first-run {
    display: flex;
    flex-direction: column;
    gap: 2.5rem;
    max-width: 44rem;
    padding: 0.75rem 0.25rem 1rem;
  }

  .read-now {
    min-width: 0;
    padding-top: 2rem;
    border-top: 1px solid var(--color-border);
  }

  /* The first thing on the page for someone new: a whole-row button in a
     hairline box, flat, with the one blue on its title. */
  .welcome {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    width: 100%;
    max-width: 36rem;
    margin: 0;
    padding: 0.875rem 1rem;
    font: inherit;
    text-align: left;
    color: var(--color-text-secondary);
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  @media (hover: hover) {
    .welcome:hover {
      background: var(--color-bg-secondary);
    }
  }

  .welcome:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
  }

  .welcome-icon {
    display: inline-flex;
    flex: none;
    color: var(--color-primary);
  }

  .welcome-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.125rem;
    min-width: 0;
  }

  .welcome-title {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    color: var(--color-primary);
  }

  .welcome-sub {
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
  }

  h2 {
    margin: 0 0 0.375rem;
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-snug);
    color: var(--color-text);
  }

  .lede {
    margin: 0 0 1rem;
    max-width: 52ch;
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  .save-anywhere {
    margin: 0.875rem 0 0;
    max-width: 60ch;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  .save-anywhere a,
  .ownership a {
    color: var(--color-primary);
    text-underline-offset: 2px;
  }

  /* Folded: a single quiet line under a hairline, like a section that's there
     when it's wanted. */
  .feed-reader {
    padding-top: 1.25rem;
    border-top: 1px solid var(--color-border);
  }

  .feed-reader summary {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    width: fit-content;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    cursor: pointer;
    list-style: none;
  }

  .feed-reader summary::-webkit-details-marker {
    display: none;
  }

  .feed-reader summary:hover {
    color: var(--color-text);
  }

  .feed-reader summary:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }

  .feed-reader summary :global(.icon) {
    transition: transform 0.15s ease;
  }

  .feed-reader[open] summary :global(.icon) {
    transform: rotate(180deg);
  }

  .feed-reader[open] summary {
    margin-bottom: 0.75rem;
    color: var(--color-text);
  }

  .add-actions {
    display: flex;
    flex-direction: column;
    max-width: 28rem;
    border: 1px solid var(--color-border);
    border-radius: 8px;
    overflow: hidden;
  }

  .add-action {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    width: 100%;
    padding: 0.7rem 0.875rem;
    font: inherit;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    line-height: var(--leading-snug);
    text-align: left;
    color: var(--color-text);
    background: var(--color-bg);
    border: none;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  .add-action + .add-action {
    border-top: 1px solid var(--color-border);
  }

  .add-action .label {
    flex: 1;
  }

  .add-action :global(.icon:first-child) {
    color: var(--color-primary);
  }

  .add-action :global(.icon:last-child) {
    color: var(--color-text-secondary);
  }

  .add-action:hover {
    background: var(--color-bg-secondary);
  }

  .add-action:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .discovery {
    margin-top: 2rem;
  }

  .ownership {
    margin: 2rem 0 0;
    max-width: 48ch;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  @media (prefers-reduced-motion: reduce) {
    .welcome,
    .add-action,
    .feed-reader summary :global(.icon) {
      transition: none;
    }
  }
</style>
