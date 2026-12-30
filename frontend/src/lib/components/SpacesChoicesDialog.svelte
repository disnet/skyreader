<script lang="ts">
  // Back from allowing the private space, once. It says what goes into the
  // space, and offers the feed list and the saves either way, private or
  // public, opening on what the reader has now, with the private space
  // recommended for the feed list. The backup starts once it's closed (closing
  // keeps things as they are). Making the saves public asks on the
  // Shelf's Everything after. See stores/spacesPermission.svelte.ts.
  import Modal from '$lib/components/common/Modal.svelte';
  import { spacesPermission } from '$lib/stores/spacesPermission.svelte';
  import { integrationLabel } from '$lib/types';
  import {
    currentChoices,
    dialogGroups,
    grantedSpaces,
    joinSpaces,
    publicChoices,
    switchedToPrivate,
    switchedToPublic,
    type SpacesChoices,
  } from '$lib/utils/spacesIntro';

  const intro = $derived(spacesPermission.choosing);
  let choices = $state<SpacesChoices>({ feedList: 'private', saves: 'private' });
  // Each time it opens, on what the reader has now.
  $effect(() => {
    if (intro) choices = currentChoices(intro);
  });
  const current = $derived(intro ? publicChoices(intro) : { feedList: false, saves: false });
  const groups = $derived(intro ? dialogGroups(intro) : { feedList: false, saves: false });
  const anyPublic = $derived(current.feedList || current.saves);
  const granted = $derived(intro ? joinSpaces(grantedSpaces(intro)) : '');
  const switching = $derived(
    intro
      ? switchedToPrivate(intro, choices).length + switchedToPublic(intro, choices).length > 0
      : false
  );
  const backingName = $derived(
    intro && intro.backingProvider !== 'skyreader' ? integrationLabel(intro.backingProvider) : ''
  );
</script>

{#snippet currentTag()}
  <span class="tag muted-tag">Current</span>
{/snippet}

<Modal
  open={!!intro}
  onclose={() => spacesPermission.choose(null)}
  title="Your private space"
  icon="lock"
  maxWidth="440px"
>
  {#if intro}
    <div class="intro">
      <p>
        Your private space is ready: a part of your Atmosphere account that only you, and apps you
        allow, can read. Skyreader copies your {granted} into it, and keeps its own copy too.
      </p>
      <p>
        {#if anyPublic}
          Some of your library is public today. Keep it that way, or move it to your private space.
        {:else}
          Your library is private today. Keep it that way, or make some of it public.
        {/if}
      </p>

      {#if groups.feedList}
        <fieldset class="choice">
          <legend>Your feed list</legend>
          <p class="now">
            {current.feedList ? 'Now: public. Anyone can look it up.' : 'Now: private.'}
          </p>
          <label class="option" class:selected={choices.feedList === 'private'}>
            <input type="radio" value="private" bind:group={choices.feedList} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name"
                >Private space <span class="tag">Recommended</span
                >{#if !current.feedList}{@render currentTag()}{/if}</span
              >
              <span class="option-meta">
                {#if current.feedList}
                  Only you can see it. The copy already public on your account stays there.
                {:else}
                  Only you can see it.
                {/if}
              </span>
            </span>
          </label>
          <label class="option" class:selected={choices.feedList === 'public'}>
            <input type="radio" value="public" bind:group={choices.feedList} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              {#if current.feedList}
                <span class="option-name">Keep it public {@render currentTag()}</span>
              {:else}
                <span class="option-name">Make it public</span>
                <span class="option-meta">
                  Anyone can look it up, and any Atmospheric app can use it. Feeds that look
                  private, like newsletters, stay private.
                </span>
              {/if}
            </span>
          </label>
        </fieldset>
      {/if}

      {#if groups.saves}
        <fieldset class="choice">
          <legend>Your saves</legend>
          <p class="now">
            {current.saves ? `Now: public, as a collection in ${backingName}.` : 'Now: private.'}
          </p>
          <label class="option" class:selected={choices.saves === 'private'}>
            <input type="radio" value="private" bind:group={choices.saves} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              <span class="option-name"
                >Private space{#if !current.saves}{@render currentTag()}{/if}</span
              >
              <span class="option-meta">
                {#if current.saves}
                  Your saves, the ones in {backingName} included, go into your private space, and new
                  ones stay private. The {backingName} collection keeps what it has.
                {:else}
                  Only you can see them.
                {/if}
              </span>
            </span>
          </label>
          <label class="option" class:selected={choices.saves === 'public'}>
            <input type="radio" value="public" bind:group={choices.saves} />
            <span class="radio" aria-hidden="true"></span>
            <span class="option-text">
              {#if current.saves}
                <span class="option-name">Keep them in {backingName} {@render currentTag()}</span>
              {:else}
                <span class="option-name">Make them public</span>
                <span class="option-meta">
                  They're kept on Semble or Margin, where anyone can see them, in place of your
                  private space. You'll be asked again before that happens.
                </span>
              {/if}
            </span>
          </label>
        </fieldset>
      {/if}

      <p class="muted">Copying starts once you're done.</p>
    </div>
  {/if}

  {#snippet footer()}
    <button
      class="btn btn-primary"
      disabled={spacesPermission.saving}
      onclick={() => spacesPermission.choose(choices)}
    >
      {switching ? 'Save' : 'Done'}
    </button>
  {/snippet}
</Modal>

<style>
  .intro p {
    margin: 0 0 0.75rem;
    line-height: 1.5;
  }

  .intro p:last-child {
    margin-bottom: 0;
  }

  .muted {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }

  .choice {
    margin: 0 0 1rem;
    padding: 0;
    border: 0;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }

  .choice legend {
    padding: 0;
    margin-bottom: 0.15rem;
    font-weight: 600;
  }

  .intro .now {
    margin: 0 0 0.25rem;
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }

  .option {
    position: relative;
    display: flex;
    align-items: flex-start;
    gap: 0.65rem;
    padding: 0.55rem 0.7rem;
    background: var(--color-bg);
    border: 1.5px solid var(--color-border);
    border-radius: 8px;
    cursor: pointer;
  }

  .option:hover,
  .option.selected {
    border-color: var(--color-primary);
  }

  .option.selected {
    background: var(--color-sidebar-active);
  }

  /* The native radio stays for keyboard and group semantics, drawn as .radio. */
  .option input[type='radio'] {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }

  .option:has(input:focus-visible) {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .radio {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    margin-top: 0.1rem;
    border: 1.5px solid var(--color-border);
    border-radius: 50%;
  }

  .radio::after {
    content: '';
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--color-primary);
    transform: scale(0);
    transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .option.selected .radio {
    border-color: var(--color-primary);
  }

  .option.selected .radio::after {
    transform: scale(1);
  }

  .option-text {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }

  .option-name {
    font-weight: 500;
  }

  .option-meta {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
    line-height: 1.4;
  }

  .tag {
    margin-left: 0.35rem;
    color: var(--color-primary);
    font-size: 0.75rem;
    font-weight: 600;
  }

  .muted-tag {
    color: var(--color-text-secondary);
  }

  @media (prefers-reduced-motion: reduce) {
    .radio::after {
      transition: none;
    }
  }
</style>
