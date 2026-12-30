<script lang="ts">
  // The linkblog's masthead, as an info box. The address leads, because that's the
  // thing you actually do something with (hand it to someone); the explanation
  // follows as quiet reassurance. Boxing it is what separates it from the stream:
  // it is a standing fact about the page, not the first item on it.
  import Icon from '$lib/components/Icon.svelte';
  import { myLinkblogStore } from '$lib/stores/myLinkblog.svelte';

  // The Skyreader page can be turned off while links keep going to a connected
  // publication. The publication's `url` still describes where that page would
  // be, so it stays populated — but the page itself 404s, and there's nothing
  // to hand anyone.
  let pageHidden = $derived(myLinkblogStore.publication?.pageHidden === true);
  let publicUrl = $derived(pageHidden ? null : myLinkblogStore.publicUrl());
  let publicLabel = $derived(
    publicUrl ? publicUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') : ''
  );

  let copied = $state(false);
  async function copyPublicUrl() {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // Clipboard can be unavailable (insecure context); the visible link is the fallback.
    }
  }
</script>

<section class="masthead">
  {#if publicUrl}
    <div class="address-row">
      <a href={publicUrl} target="_blank" rel="noopener" class="address" title={publicUrl}>
        <Icon name="globe" size={15} />
        <span class="address-text">{publicLabel}</span>
        <Icon name="external-link" size={13} />
      </a>
      <button class="address-copy" onclick={copyPublicUrl} title="Copy the address of your page">
        {#if copied}
          <Icon name="check" size={14} /> Copied
        {:else}
          <Icon name="copy" size={14} /> Copy
        {/if}
      </button>
    </div>
  {/if}

  <p class="masthead-note">
    {#if pageHidden}
      Your public page is off. Everything you share still posts to your
      <strong>standard.site</strong> publication and stays readable in any Atmospheric app.
    {:else}
      Every article you share becomes a post in your own <strong>standard.site</strong> publication, stored
      in your PDS and readable in any Atmospheric app.
    {/if}
  </p>
</section>

<style>
  /* A flat info box: tinted panel, hairline, no shadow — it sits in the page, it
     doesn't float over it. Sized to hold the address at its natural weight. */
  .masthead {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.875rem 1rem;
    margin: 0 var(--sheet-gutter, 0) 1.5rem;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 10px;
  }

  /* One line, always. The address plus its Copy button is a single fact about
     the page — wrapping it into two rows makes the box look like it holds two
     things. The address gives up width instead; the button never does. */
  .address-row {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    flex-wrap: nowrap;
    min-width: 0;
    /* The address and the copy button carry their own padding so they can take a
       hover tint. Pulling the row back by that padding puts the address text on
       the box's own left edge, in line with the note under it. */
    margin-left: -0.5rem;
  }

  /* The address is the page's headline. Held to the Title step rather than a
     hero size: this is app chrome, and the entries below are the content. */
  .address {
    display: inline-flex;
    align-items: center;
    gap: 0.4375rem;
    min-width: 0;
    padding: 0.25rem 0.5rem;
    border-radius: 6px;
    color: var(--color-primary);
    font-size: var(--text-lg);
    font-weight: var(--weight-semibold);
    letter-spacing: var(--tracking-tight);
    text-decoration: none;
    transition: background-color 0.15s;
  }

  .address:hover {
    background: var(--color-sidebar-active);
  }

  .address:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .address-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The globe and the external-link glyph hold their size; only the text
     truncates, so a clipped address still reads as a link that opens. */
  .address :global(.icon) {
    flex-shrink: 0;
  }

  @media (max-width: 640px) {
    /* Still one line at phone width. A truncated address is recoverable — the
       link opens it and Copy puts the whole thing on the clipboard — where a
       two-line address turns the box into a paragraph. */
    .address,
    .address-copy {
      min-height: 40px;
    }
  }

  .address-copy {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    gap: 0.3rem;
    padding: 0.25rem 0.5rem;
    background: none;
    border: none;
    border-radius: 6px;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    cursor: pointer;
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  .address-copy:hover {
    background: var(--color-sidebar-active);
    color: var(--color-text);
  }

  .address-copy:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .masthead-note {
    max-width: 60ch;
    margin: 0;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  .masthead-note strong {
    color: var(--color-text);
    font-weight: var(--weight-semibold);
  }

  @media (prefers-reduced-motion: reduce) {
    .address,
    .address-copy {
      transition: none;
    }
  }

  /* In the new design the page is a sheet as wide as this, so it heads the sheet
     rather than being a box in it. */
  :global(html.new-design) .masthead {
    margin-bottom: 0;
    padding: 0.5rem 0 1.25rem;
    border-width: 0 0 1px;
    border-radius: 0;
    background: none;
  }
</style>
