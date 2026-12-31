<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import { plansStore } from '$lib/stores/plans.svelte';
  import type { LimitKind } from '$lib/utils/limitCopy';
  import { supporterLimits } from '$lib/constants/tierLimits';

  /**
   * The one upgrade prompt for plan limits. It supplies the frame and the
   * upsell; the caller supplies the sentence, because only the call site knows
   * whether the reader was blocked, warned, or told about feeds already parked.
   *
   * Deliberately not a modal. Hitting a limit interrupts enough on its own; a
   * paywall interstitial would be the SaaS chrome /supporter refuses. Nor a box:
   * it's mostly in a dialog or a card already, and only gets a card of its own
   * where it lies on the ground.
   *
   * A Supporter who reaches their own (much higher) ceiling gets the sentence
   * and no upsell, so this is safe to render unconditionally at any limit.
   */
  interface Props {
    kind: LimitKind;
    /** The free way out: where feeds are parked. Not for a page that has it already. */
    sources?: boolean;
    children: Snippet;
  }

  let { kind, sources = false, children }: Props = $props();

  // The supporter tier's numbers, not auth.user.limits, which only ever carries
  // the *current* plan's, never the one being sold.
  const RAISED: Record<LimitKind, string> = {
    feeds: `Supporters get ${supporterLimits.feeds} active feeds`,
    saves: `Supporters get ${supporterLimits.saves} saves a month`,
    mirror: `Supporters get room for ${supporterLimits.mirrored} feeds in all`,
    both: `Supporters get ${supporterLimits.feeds} active feeds, and room for ${supporterLimits.mirrored} in all`,
  };

  const isSupporter = $derived(auth.user?.tier === 'supporter');

  onMount(() => {
    if (!isSupporter) plansStore.load();
  });
</script>

<div class="limit-notice">
  <div class="limit-body">{@render children()}</div>
  {#if !isSupporter}
    <p class="limit-upsell">
      {RAISED[kind]}{plansStore.from ? `, from ${plansStore.from}` : ''}.
    </p>
  {/if}
  {#if !isSupporter || sources}
    <p class="limit-ways">
      {#if !isSupporter}<a href="/supporter">Become a Supporter</a>{/if}
      {#if sources}<a href="/sources">Manage Sources</a>{/if}
    </p>
  {/if}
</div>

<style>
  .limit-notice {
    font-size: var(--text-md);
    line-height: var(--leading-normal);
    color: var(--color-text);
  }

  :global(.lies-on-ground) .limit-notice {
    padding: 0.875rem 1rem;
    border-radius: 12px;
    background: var(--color-bg);
  }

  /* On a card already (Settings). */
  :global(.lies-on-ground .panel) .limit-notice {
    padding: 0;
  }

  .limit-upsell,
  .limit-ways {
    margin: 0.5rem 0 0;
  }

  .limit-upsell {
    color: var(--color-text-secondary);
  }

  .limit-ways {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1.25rem;
  }

  .limit-ways a {
    color: var(--color-primary);
    text-decoration: none;
    font-weight: var(--weight-medium);
  }

  .limit-ways a:hover {
    text-decoration: underline;
  }

  @media (hover: none) and (pointer: coarse) {
    .limit-ways a {
      padding: 0.5rem 0;
    }
  }

  /* Call sites hand in plain paragraphs; normalize their spacing here so each
     one doesn't have to restate it. */
  .limit-body :global(p) {
    margin: 0;
  }

  .limit-body :global(p + p) {
    margin-top: 0.5rem;
  }
</style>
