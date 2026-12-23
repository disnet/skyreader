<script lang="ts">
  /**
   * The top line of a card: what it is, in the same icon and colour as the
   * library, and an optional muted note on the right (usually when). A site's
   * favicon can stand in for the icon.
   */
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import KindSwap from './KindSwap.svelte';
  import { KIND_STYLE, type StyledKind } from '../lib/kinds';

  let {
    kind,
    favicon,
    aside,
    asideHref,
    end,
    children,
  }: {
    kind: StyledKind;
    favicon?: string;
    aside?: string;
    /** Makes the note on the right a link. */
    asideHref?: string;
    /** Something richer than text on the right, such as a badge. */
    end?: Snippet;
    children: Snippet;
  } = $props();
  const s = $derived(KIND_STYLE[kind]);
  let failed = $state<string | null>(null);
</script>

<div class="kind-tag" style:--kind-color={s.color}>
  <KindSwap>
    {#if favicon && favicon !== failed}
      <img class="favicon" src={favicon} alt="" draggable="false" referrerpolicy="no-referrer" onerror={() => (failed = favicon ?? null)} />
    {:else}
      <Icon name={s.icon} size={12} />
    {/if}
    <span class="label">{@render children()}</span>
  </KindSwap>
  <span class="gap"></span>
  {#if end}
    {@render end()}
  {:else if aside && asideHref}
    <a class="aside" href={asideHref} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{aside}</a>
  {:else if aside}
    <span class="aside">{aside}</span>
  {/if}
</div>

<style>
  .kind-tag {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    line-height: 14px;
    color: var(--kind-color);
    margin-bottom: 5px;
    min-width: 0;
  }
  .kind-tag > :global(svg),
  .favicon {
    flex: none;
  }
  .favicon {
    width: 12px;
    height: 12px;
    border-radius: 2px;
  }
  .gap {
    flex: 1;
    margin-left: -5px;
  }
  .label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .aside {
    flex: none;
    font-weight: 400;
    text-transform: none;
    letter-spacing: 0;
    font-size: 11px;
    color: var(--muted);
    text-decoration: none;
  }
  a.aside:hover {
    text-decoration: underline;
  }
</style>
