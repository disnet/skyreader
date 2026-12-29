<script lang="ts">
  // The end of a piece: what there is to do with it now it's read, so it needn't
  // all stand over the page the whole way there. All of it in the new desktop
  // design; on a phone, where the rest is on the ground, only the first button.
  import type { Snippet } from 'svelte';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';

  interface Props {
    /** The one thing to do with it: the first button. */
    main?: {
      label: string;
      icon: IconName;
      active?: boolean;
      disabled?: boolean;
      onclick: (e: MouseEvent) => void;
    };
    /** Absent with nowhere to share it. The reader has the menu: in pages, the
     *  text is moved about, and would take a menu inside it along. */
    onshare?: () => void;
    shareOpen?: boolean;
    shareEl?: HTMLButtonElement | null;
    /** Absent when it can't be recommended. */
    recommend?: { on: boolean; onclick: () => void };
    /** Under the buttons: coming back to it. */
    children?: Snippet;
  }

  let {
    main,
    onshare,
    shareOpen = false,
    shareEl = $bindable(null),
    recommend,
    children,
  }: Props = $props();
</script>

<div class="reader-end" role="group" aria-label="Done reading">
  <div class="buttons">
    {#if main}
      <button
        type="button"
        class={['btn', main.active ? 'btn-secondary' : 'btn-primary']}
        disabled={main.disabled}
        onclick={main.onclick}
      >
        <Icon name={main.icon} size={16} />
        {main.label}
      </button>
    {/if}
    {#if onshare}
      <button
        type="button"
        class="btn btn-secondary"
        aria-haspopup="menu"
        aria-expanded={shareOpen}
        onclick={onshare}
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
