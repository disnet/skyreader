<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { safeHref } from '$lib/utils/sanitize';

  // Svelte's transitions don't read the OS setting themselves.
  const reduceMotion =
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motion = (ms: number) => (reduceMotion ? 0 : ms);
</script>

<!-- Always mounted: a live region only announces what changes inside it after
     it exists, so one created together with its first toast stays silent. -->
<div class="toast-container" role="status" aria-live="polite">
  {#each toastStore.toasts as toast (toast.id)}
    <div
      class="toast toast-{toast.state}"
      out:fade={{ duration: motion(150) }}
      animate:flip={{ duration: motion(200) }}
    >
      {#if toast.state === 'pending'}
        <span class="spinner"></span>
      {:else if toast.state === 'success'}
        <span class="icon">&#10003;</span>
      {:else}
        <span class="icon">&#10007;</span>
      {/if}
      <span>{toast.message}</span>
      {#if toast.action?.also}
        {@const also = toast.action.also}
        <button
          class="toast-action toast-action-btn"
          type="button"
          onclick={() => {
            toastStore.remove(toast.id);
            also.run();
          }}>{also.label}</button
        >
      {/if}
      {#if toast.action?.run}
        {@const run = toast.action.run}
        <button
          class="toast-action toast-action-btn"
          type="button"
          onclick={() => {
            toastStore.remove(toast.id);
            run();
          }}>{toast.action.label}</button
        >
      {:else if toast.action?.href}
        {#if toast.action.href.startsWith('/') && !toast.action.href.startsWith('//')}
          <!-- An in-app route. safeHref deliberately rejects relative URLs (it
                 guards links authored elsewhere), and a toast action's href is
                 ours, so it is resolved here instead — and stays in the app
                 rather than opening a second tab onto it. The `//` exclusion
                 matters: a protocol-relative URL also starts with `/` but is a
                 link off-site, and some action hrefs come from external data
                 (Semble card URLs), so those go through safeHref below. -->
          <a class="toast-action" href={toast.action.href}>{toast.action.label}</a>
        {:else}
          <a class="toast-action" href={safeHref(toast.action.href)} target="_blank" rel="noopener"
            >{toast.action.label}</a
          >
        {/if}
      {/if}
    </div>
  {/each}
</div>

<style>
  .toast-container {
    position: fixed;
    bottom: 1rem;
    right: 1rem;
    z-index: 300;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    pointer-events: none;
  }

  .toast {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem 0.75rem;
    border-radius: 8px;
    font-size: var(--text-sm);
    background: var(--color-bg, #fff);
    border: 1px solid var(--color-border, #e5e7eb);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
    color: var(--color-text);
    animation: slide-in 0.2s ease-out;
  }

  /* The container is click-through so a toast never eats the page underneath;
     a link has to opt itself back in. */
  .toast-action {
    pointer-events: auto;
    margin-left: 0.25rem;
    flex-shrink: 0;
    font-weight: var(--weight-medium);
    color: var(--color-primary);
    text-decoration: none;
  }

  .toast-action-btn {
    background: none;
    border: none;
    padding: 0;
    font: inherit;
    font-weight: var(--weight-medium);
    cursor: pointer;
  }

  .toast-action:hover {
    text-decoration: underline;
  }

  .toast-success {
    border-color: #22c55e;
  }

  .toast-error {
    border-color: #ef4444;
  }

  .icon {
    font-size: var(--text-md);
    line-height: var(--leading-none);
  }

  .toast-success .icon {
    color: #22c55e;
  }

  .toast-error .icon {
    color: #ef4444;
  }

  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid var(--color-border, #e5e7eb);
    border-top-color: var(--color-primary, #0066cc);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @keyframes slide-in {
    from {
      opacity: 0;
      transform: translateY(0.5rem);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .toast {
      animation: none;
    }

    /* Still a sign of work in progress, just not a fast one. */
    .spinner {
      animation-duration: 1.5s;
    }
  }

  @media (--shell-mobile) {
    .toast-container {
      bottom: calc(var(--bottom-bar-height) + var(--safe-area-bottom) + 1rem);
      right: 1rem;
      left: 1rem;
      align-items: center;
    }

    .toast {
      flex-wrap: wrap;
    }
  }

  @media (prefers-color-scheme: dark) {
    .toast {
      background: var(--color-bg, #1a1a1a);
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
    }
  }
</style>
