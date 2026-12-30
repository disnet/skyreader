<script lang="ts">
  import { fade } from 'svelte/transition';
  import { flip } from 'svelte/animate';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { page } from '$app/state';
  import { bottomBarInset } from '$lib/stores/bottomBarInset.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import type { Place } from '$lib/utils/newDesign';
  import { safeHref } from '$lib/utils/sanitize';
  import Icon from './Icon.svelte';

  // Svelte's transitions don't read the OS setting themselves.
  const reduceMotion =
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const motion = (ms: number) => (reduceMotion ? 0 : ms);

  // In the new design a message hangs from the bar of places, under the place
  // it's about (over it on a phone, where the bar is at the bottom). With no bar
  // in sight it lies in the bottom corner, or on a phone low in the middle. Also
  // while reading, where the page's own buttons are right under the bar.
  const EDGE = 12;
  const NIB = 12;
  let width = $state(0);
  let widths = $state<Record<number, number>>({});
  /** `under`: how far down the bar ends, where it's at the top. `x`: the middle of the place. */
  let bar = $state<{ under: number | null; x: number | null }>({ under: null, x: null });

  const middle = (box: DOMRect) => box.left + box.width / 2;

  function inSight(el: Element): boolean {
    const box = el.getBoundingClientRect();
    if (!box.width) return false;
    const top = document.elementFromPoint(middle(box), box.top + box.height / 2);
    return !!top && el.contains(top);
  }

  function findBar(about?: Place): typeof bar {
    const none = { under: null, x: null };
    const nav = [...document.querySelectorAll('nav[aria-label="Places"]')].find(
      (el) => el.getBoundingClientRect().width > 0
    );
    if (!nav) return none;
    if (document.body.classList.contains('reader-open')) return none;
    const phone = mobileStore.isMobile;
    // A phone's bar slides away, and says so by its claim on the edge. The one at
    // the top can be covered by a dialog.
    if (phone ? !bottomBarInset.height : !inSight(nav)) return none;
    const place = about && nav.querySelector(`[data-place="${about}"]`);
    // The top bar scrolls sideways when it's short of room.
    const x = place && (phone || inSight(place)) ? middle(place.getBoundingClientRect()) : null;
    return { under: phone ? null : nav.getBoundingClientRect().bottom, x };
  }

  let up = $derived(toastStore.toasts.length > 0);
  $effect(() => {
    if (!up) return;
    const newest = toastStore.toasts.at(-1);
    void [newest?.state, page.url, width, newDesign.on, bottomBarInset.height];
    const find = () => {
      // Not read back from `bar`, or this effect would set itself off again.
      const found = findBar(newest?.place);
      bar = found;
      toastStore.hangsFrom = found.x === null ? undefined : newest?.place;
    };
    find();
    // The reader opening, or a dialog closing.
    const seen = new MutationObserver(find);
    seen.observe(document.body, { attributeFilter: ['class'], childList: true });
    return () => {
      seen.disconnect();
      toastStore.hangsFrom = undefined;
    };
  });

  let x = $derived(bar.x ?? (bar.under === null && !mobileStore.isMobile ? width : width / 2));
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
  const left = (id: number) => {
    const w = widths[id] ?? 0;
    return clamp(x - w / 2, EDGE, Math.max(EDGE, width - EDGE - w));
  };
</script>

<!-- Always mounted: a live region only announces what changes inside it after
     it exists, so one created together with its first toast stays silent. -->
<div
  class="toast-container"
  class:under-bar={bar.under !== null}
  style:top={bar.under === null ? undefined : `${bar.under + 10}px`}
  style:--bar-inset="{bottomBarInset.height}px"
  class:over-bar={bottomBarInset.height > 0}
  role="status"
  aria-live="polite"
  bind:clientWidth={width}
>
  {#each toastStore.toasts as toast (toast.id)}
    <div
      class="toast toast-{toast.state}"
      style:margin-left="{left(toast.id)}px"
      bind:offsetWidth={widths[toast.id]}
      out:fade={{ duration: motion(150) }}
      animate:flip={{ duration: motion(200) }}
    >
      {#if toast.state === 'pending'}
        <span class="spinner"></span>
      {:else if toast.state === 'success'}
        <span class="mark"><Icon name="check" size={17} /></span>
      {:else}
        <span class="mark"><Icon name="alert-circle" size={17} /></span>
      {/if}
      <span class="message">{toast.message}</span>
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
      {#if bar.x !== null && toast.id === toastStore.toasts.at(-1)?.id}
        <span
          class="nib"
          style:left="{clamp(
            bar.x - left(toast.id) - NIB / 2,
            14,
            (widths[toast.id] ?? 0) - 14 - NIB
          )}px"
        ></span>
      {/if}
    </div>
  {/each}
</div>

<style>
  .toast-container {
    position: fixed;
    right: 0;
    bottom: calc(var(--safe-area-bottom, 0px) + 1.25rem);
    left: 0;
    z-index: 300;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.5rem;
    pointer-events: none;
    --line: color-mix(in srgb, var(--ground-dim) 25%, transparent);
    --action: var(--color-primary);
  }

  /* The inset counts the safe area already. */
  .toast-container.over-bar {
    bottom: calc(var(--bar-inset) + 0.625rem);
  }

  /* The newest is always the one next to the bar. */
  .toast-container.under-bar {
    bottom: auto;
    flex-direction: column-reverse;
  }

  .toast {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.625rem;
    box-sizing: border-box;
    /* Its margin places it, and mustn't narrow it. */
    width: max-content;
    max-width: min(26rem, calc(100vw - 1.5rem));
    min-height: 44px;
    padding: 0.25rem 1.125rem 0.25rem 1rem;
    border-radius: 16px;
    font-size: var(--text-md);
    font-weight: var(--weight-medium);
    line-height: 1.35;
    color: var(--color-text);
    background: var(--ground-float);
    box-shadow:
      0 8px 28px rgba(15, 31, 46, 0.18),
      0 0 0 1px var(--line);
    animation: from-below 0.24s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .under-bar .toast {
    animation-name: from-above;
  }

  .toast:has(.toast-action) {
    padding-right: 0.375rem;
  }

  .message {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .mark {
    display: flex;
    flex-shrink: 0;
    color: var(--ground-dim);
  }

  .toast-error .mark {
    color: var(--ground-danger);
  }

  /* The container is click-through so a toast never eats the page underneath;
     a link has to opt itself back in. */
  .toast-action {
    pointer-events: auto;
    display: flex;
    flex-shrink: 0;
    align-items: center;
    min-height: 36px;
    padding: 0 0.625rem;
    border-radius: 11px;
    font-weight: var(--weight-semibold);
    color: var(--action);
    text-decoration: none;
    white-space: nowrap;
  }

  .toast-action + .toast-action {
    margin-left: -0.625rem;
  }

  .toast-action-btn {
    background: none;
    border: none;
    font: inherit;
    font-weight: var(--weight-semibold);
    cursor: pointer;
  }

  .toast-action:hover {
    background: var(--color-sidebar-active);
  }

  .toast-action:focus-visible {
    outline: 2px solid var(--action);
    outline-offset: -2px;
  }

  .nib {
    position: absolute;
    bottom: -6px;
    width: 12px;
    height: 12px;
    border: solid var(--line);
    border-width: 0 1px 1px 0;
    border-radius: 0 0 3px;
    background: var(--ground-float);
    transform: rotate(45deg);
  }

  .under-bar .nib {
    top: -6px;
    bottom: auto;
    border-width: 1px 0 0 1px;
    border-radius: 3px 0 0;
  }

  .spinner {
    flex-shrink: 0;
    width: 14px;
    height: 14px;
    border: 2px solid var(--line);
    border-top-color: var(--color-primary);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @keyframes from-below {
    from {
      opacity: 0;
      transform: translateY(0.625rem);
    }
  }

  @keyframes from-above {
    from {
      opacity: 0;
      transform: translateY(-0.75rem) scale(0.96);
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
    .toast-action {
      min-height: 44px;
    }

    .toast {
      padding-block: 0;
    }

    .message {
      padding-block: 0.5rem;
    }
  }

  @media (prefers-color-scheme: dark) {
    .toast-container {
      /* The primary, lifted to stay readable on a lighter surface. */
      --action: color-mix(in srgb, var(--color-primary) 85%, white);
    }

    .toast {
      box-shadow:
        0 8px 28px rgba(0, 0, 0, 0.5),
        0 0 0 1px var(--line);
    }
  }
</style>
