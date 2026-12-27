<script lang="ts">
  // Makes a rule that keeps some of a site's posts off the page. They're
  // crossed out as it's made, so it's plain what it does.
  import { onMount } from 'svelte';
  import Modal from '$lib/components/common/Modal.svelte';
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { decodeEntities } from '$lib/utils/entities';
  import { hiddenBy, ruleHides, titleRule, type Site, type SiteRule } from '$lib/utils/sites';

  interface Props {
    site: Site;
    onhide: (rules: SiteRule[]) => void;
    onclose: () => void;
  }

  let { site, onhide, onclose }: Props = $props();

  const LENGTHS = [
    { under: 0, label: 'Any' },
    { under: 100, label: 'Under 100 words' },
    { under: 300, label: 'Under 300' },
    { under: 1000, label: 'Under 1,000' },
  ];

  let words = $state('');
  let under = $state(0);

  onMount(() => {
    // For how long each is.
    void sitesStore.loadPosts(site.rkey);
    // The page's j and k would take the focus out from under this.
    return keyboardStore.suspend();
  });

  let rules = $derived(
    [titleRule(words), under ? { under } : null].filter((rule) => rule !== null)
  );
  let posts = $derived(
    sitesStore.postsOf(site).posts.filter((post) => hiddenBy(site, post) === null)
  );
  let hidden = $derived(
    new Set(posts.filter((p) => rules.some((rule) => ruleHides(rule, p))).map((p) => p.id))
  );

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (hidden.size > 0) onhide(rules);
  }
</script>

<Modal open {onclose} title="Hide some posts" description="From {site.title}">
  <form id="hide-posts" onsubmit={submit}>
    <label class="label" for="hide-posts-words">Words in the title</label>
    <!-- svelte-ignore a11y_autofocus -->
    <input
      id="hide-posts-words"
      type="text"
      maxlength="100"
      autocomplete="off"
      autofocus
      bind:value={words}
    />
    <fieldset>
      <legend class="label">Length</legend>
      {#each LENGTHS as length (length.under)}
        <label class="length" class:chosen={under === length.under}>
          <input type="radio" name="length" value={length.under} bind:group={under} />
          {length.label}
        </label>
      {/each}
    </fieldset>
  </form>
  <p class="note">They stay on this site’s own page, crossed out, with the reason.</p>
  <ul>
    {#each posts as post (post.id)}
      <li class:hidden={hidden.has(post.id)}>
        <span class="title">
          {#if hidden.has(post.id)}<s>{decodeEntities(post.title)}</s>{:else}{decodeEntities(
              post.title
            )}{/if}
        </span>
        {#if post.words !== null}
          <span class="words">{post.words.toLocaleString()} words</span>
        {/if}
      </li>
    {/each}
  </ul>
  {#snippet footer()}
    <button type="submit" form="hide-posts" class="btn btn-primary" disabled={hidden.size === 0}>
      {hidden.size === 0
        ? 'Nothing matches yet'
        : hidden.size === 1
          ? 'Hide this one, and any like it'
          : `Hide these ${hidden.size}, and any like them`}
    </button>
  {/snippet}
</Modal>

<style>
  .label {
    display: block;
    margin-bottom: 0.375rem;
    padding: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  input[type='text'] {
    width: 100%;
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 6px;
    background: var(--color-bg);
    color: var(--color-text);
    font: inherit;
  }

  input[type='text']:focus {
    outline: none;
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px var(--color-sidebar-active);
  }

  fieldset {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    margin: 1rem 0 0;
    padding: 0;
    border: none;
  }

  .length {
    position: relative;
    padding: 0.25rem 0.75rem;
    border: 1px solid var(--color-border);
    border-radius: 999px;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .length input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  .length:focus-within {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .length.chosen {
    border-color: var(--color-primary);
    background: var(--color-sidebar-active);
    color: var(--color-text);
  }

  ul {
    margin: 0.5rem 0 0;
    padding: 0;
    list-style: none;
  }

  li {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.4375rem 0;
    font-size: var(--text-md);
    line-height: var(--leading-snug);
  }

  li.hidden {
    color: var(--color-text-secondary);
  }

  .title {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .words {
    flex-shrink: 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .note {
    margin: 0.75rem 0 0;
    font-size: var(--text-sm);
    line-height: var(--leading-normal);
    color: var(--color-text-secondary);
  }

  /* iOS zooms in on a smaller one. */
  @media (hover: none) and (pointer: coarse) {
    input[type='text'] {
      font-size: 1rem;
    }
  }
</style>
