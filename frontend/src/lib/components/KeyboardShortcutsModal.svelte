<script lang="ts">
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { page } from '$app/stores';
  import { shortcutPage, shortcutSections, type ShortcutSection } from '$lib/utils/shortcutList';

  // For the page it's asked on.
  const list = $derived(
    keyboardStore.isHelpOpen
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
  maxWidth="720px"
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
  {/if}
</Modal>

<style>
  .shortcuts-top {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2rem;
  }

  .shortcuts-columns {
    columns: 2;
    column-gap: 2rem;
  }

  .category {
    break-inside: avoid;
    margin-bottom: 1.75rem;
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
    color: var(--color-text);
    margin: 0 0 0.75rem 0;
  }

  .shortcut-list {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .shortcut {
    display: flex;
    align-items: baseline;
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
</style>
