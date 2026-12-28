<script lang="ts">
  // The end of a piece in the new desktop design: what there is to do with it now
  // it's read, so it needn't all stand over the page the whole way there.
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import ShareMenu, { type ShareMenuItem } from './ShareMenu.svelte';

  interface Props {
    /** The one thing to do with it: the first button. */
    main?: { label: string; icon: IconName; disabled?: boolean; onclick: () => void };
    share: ShareMenuItem[];
    /** Absent when it can't be recommended. */
    recommend?: { on: boolean; onclick: () => void };
    /** Its menu's keys are its own: the reader leaves them alone while it's open. */
    shareOpen?: boolean;
    /** Under the buttons: coming back to it. */
    children?: Snippet;
  }

  let { main, share, recommend, shareOpen = $bindable(false), children }: Props = $props();

  let shareEl = $state<HTMLButtonElement | null>(null);
</script>

<div class="reader-end" role="group" aria-label="Done reading">
  <div class="buttons">
    {#if main}
      <button type="button" class="btn btn-primary" disabled={main.disabled} onclick={main.onclick}>
        <Icon name={main.icon} size={16} />
        {main.label}
      </button>
    {/if}
    {#if share.length}
      <button
        type="button"
        class="btn btn-secondary"
        aria-haspopup="menu"
        aria-expanded={shareOpen}
        onclick={() => (shareOpen = !shareOpen)}
        bind:this={shareEl}
      >
        <Icon name="share" size={16} />
        Share
      </button>
    {/if}
    {#if recommend}
      <button
        type="button"
        class="btn btn-secondary"
        aria-pressed={recommend.on}
        onclick={recommend.onclick}
        title={recommend.on
          ? 'You recommended this publicly. Choose to take it back'
          : 'Recommend publicly. Anyone can see it'}
      >
        <Icon name="thumbs-up" size={16} />
        {recommend.on ? 'Recommended' : 'Recommend'}
      </button>
    {/if}
  </div>
  {@render children?.()}
  {#if shareOpen}
    <ShareMenu items={share} anchorEl={shareEl} onClose={() => (shareOpen = false)} />
  {/if}
</div>

<style>
  .reader-end {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .btn[aria-pressed='true'] {
    color: var(--color-primary);
  }
</style>
