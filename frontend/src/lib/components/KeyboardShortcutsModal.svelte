<script lang="ts">
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { page } from '$app/stores';
  import { shortcutPage, shortcutSections, type ShortcutSection } from '$lib/utils/shortcutList';
  import { canUseSearch } from '$lib/utils/search';

  // The old design's keys. Derived, not a const: the modal is mounted once for the app's lifetime, so a
  // plain array would be built before `linkblogDisabled` is hydrated from the
  // server and would keep listing linkblog keys for a deleted one.
  const shortcuts = $derived([
    // Navigation
    ...(canUseSearch(auth.user)
      ? [{ category: 'Navigation', key: '/', description: 'Search everything' }]
      : [
          {
            category: 'Navigation',
            key: '/',
            description: 'Search saved / open switcher',
          },
        ]),
    { category: 'Navigation', key: 'g', description: 'Open switcher' },
    { category: 'Navigation', key: 'j', description: 'Next item (next paragraph in the reader)' },
    {
      category: 'Navigation',
      key: 'k',
      description: 'Previous item (previous paragraph in the reader)',
    },
    { category: 'Navigation', key: 'Enter', description: 'Toggle expand' },
    { category: 'Navigation', key: 'o', description: 'Open in new tab' },
    { category: 'Navigation', key: 'f', description: 'Open in the reader' },

    // Views
    { category: 'Views', key: '0', description: 'Home' },
    { category: 'Views', key: '1', description: 'Feeds' },
    { category: 'Views', key: '2', description: 'Queue' },
    ...(!preferences.linkblogDisabled
      ? [{ category: 'Views', key: '3', description: 'Linkblog' }]
      : []),
    { category: 'Views', key: '4', description: 'Highlights' },
    { category: 'Views', key: '5', description: 'Discover' },
    { category: 'Views', key: '6', description: 'Manage Sources' },
    { category: 'Views', key: '7', description: 'Settings' },
    { category: 'Views', key: '8', description: 'Look back at highlights' },

    // Feed cycling
    { category: 'Feed', key: '[', description: 'Previous feed' },
    { category: 'Feed', key: ']', description: 'Next feed' },

    // Article actions
    { category: 'Article', key: 's', description: 'Toggle save' },
    ...(!preferences.linkblogDisabled
      ? [{ category: 'Article', key: 'S', description: 'Share/unshare' }]
      : []),
    { category: 'Article', key: 'm', description: 'Mark read/unread' },
    { category: 'Article', key: 'A', description: 'Mark all as read' },
    { category: 'Article', key: 't', description: 'Tag item' },
    { category: 'Article', key: 'l', description: 'Add to a collection, while reading' },
    { category: 'Article', key: 'F', description: 'Fetch full article' },
    { category: 'Article', key: 'e', description: 'Done with a save, or back in the Queue' },
    { category: 'Article', key: 'h', description: 'Highlight the selection, or toggle paragraph' },
    {
      category: 'Article',
      key: 'e',
      description: 'With text selected: grow to sentence, paragraph',
    },
    { category: 'Article', key: 'E', description: 'With text selected: shrink back' },
    { category: 'Article', key: 'c', description: 'Table of contents (in the reader)' },
    { category: 'Article', key: 'H', description: "The article's highlights (in the reader)" },
    { category: 'Article', key: '`', description: 'Flip to the piece open before this one' },
    { category: 'Article', key: '+', description: 'Increase font size / zoom in PDF' },
    { category: 'Article', key: '_', description: 'Decrease font size / zoom out PDF' },
    { category: 'Article', key: ')', description: 'Reset font size / PDF zoom' },

    // Other
    { category: 'Other', key: 'u', description: 'Toggle unread filter' },
    { category: 'Other', key: 'a', description: 'Toggle add menu' },
    { category: 'Other', key: '?', description: 'Show shortcuts' },
    { category: 'Other', key: 'Esc', description: 'Close modal / Deselect' },
  ]);

  // The new design's, for the page it's asked on.
  const list = $derived(
    keyboardStore.isHelpOpen && newDesign.on
      ? shortcutSections(
          shortcutPage(
            $page.url,
            document.body.classList.contains('reader-open'),
            document.querySelector('.feed-page-body.by-site') !== null
          ),
          { linkblog: !preferences.linkblogDisabled }
        )
      : null
  );

  const categories = ['Navigation', 'Views', 'Feed', 'Article', 'Other'];
</script>

{#snippet keysOf({ title, rows }: ShortcutSection)}
  <section class="category">
    <h3>{title}</h3>
    <div class="shortcut-list">
      {#each rows as { keys, or, does } (does)}
        <div class="shortcut">
          <span class="keys">
            {#each keys as key, i (key)}
              {#if i > 0}<small>{or ? 'or' : 'then'}</small>{/if}<kbd>{key}</kbd>
            {/each}
          </span>
          <span>{does}</span>
        </div>
      {/each}
    </div>
  </section>
{/snippet}

<Modal
  open={keyboardStore.isHelpOpen}
  onclose={() => keyboardStore.closeHelp()}
  title="Keyboard shortcuts"
  maxWidth={newDesign.on ? '720px' : '600px'}
  zIndex={200}
>
  {#if list}
    <div class="shortcuts-top">
      {#each list.columns as column, i (i)}
        <div>
          {#each column as section (section.title)}{@render keysOf(section)}{/each}
        </div>
      {/each}
    </div>
    <div class="shortcuts-columns">
      {#each list.others as section (section.title)}{@render keysOf(section)}{/each}
    </div>
  {:else if !newDesign.on}
    <div class="shortcuts-grid">
      {#each categories as category}
        {@const categoryShortcuts = shortcuts.filter((s) => s.category === category)}
        <div class="category">
          <h3>{category}</h3>
          <div class="shortcut-list">
            {#each categoryShortcuts as shortcut}
              <div class="shortcut">
                <kbd>{shortcut.key}</kbd>
                <span>{shortcut.description}</span>
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</Modal>

<style>
  .shortcuts-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 1.5rem;
  }

  .shortcuts-top {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2rem;
  }

  .shortcuts-columns {
    columns: 2;
    column-gap: 2rem;
  }

  section.category {
    break-inside: avoid;
    margin-bottom: 1.75rem;
  }

  section.category .shortcut {
    align-items: baseline;
  }

  .keys {
    display: flex;
    flex: none;
    align-items: center;
    gap: 0.25rem;
    width: 5.5rem;
  }

  .keys small {
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
  }

  .category h3 {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    color: var(--color-text-secondary);
    margin: 0 0 0.75rem 0;
    text-transform: uppercase;
    letter-spacing: var(--tracking-wider);
  }

  section.category h3 {
    letter-spacing: normal;
    text-transform: none;
    color: var(--color-text);
  }

  .shortcut-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .shortcut {
    display: flex;
    align-items: center;
    gap: 0.75rem;
  }

  .shortcut kbd {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.75rem;
    height: 1.5rem;
    padding: 0 0.375rem;
    font-family: var(--font-mono, monospace);
    font-size: var(--text-xs);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: 4px;
    box-shadow: 0 1px 0 var(--color-border);
  }

  .shortcut span {
    font-size: var(--text-md);
    color: var(--color-text);
  }

  @media (max-width: 600px) {
    .shortcuts-top {
      grid-template-columns: 1fr;
      gap: 0;
    }

    .shortcuts-columns {
      columns: 1;
    }
  }

  @media (max-width: 480px) {
    .shortcuts-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
