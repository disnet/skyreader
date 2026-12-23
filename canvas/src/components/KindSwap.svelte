<script lang="ts" module>
  import { getContext, setContext } from 'svelte';
  import type { CanvasNode } from '../lib/canvas/model';

  const CARD = Symbol('card');
  /** Says which card what's inside is drawn for, so its kind label can offer to swap it. */
  export const setCard = (node: () => CanvasNode | undefined) => setContext(CARD, node);
</script>

<script lang="ts">
  /**
   * A card's kind, as a button when its page can be shown as something else
   * too: the icons of what else it is, and a chevron, opening the menu of them
   * (KindMenu). A plain link is always possible, so when it's the only other
   * choice just the chevron shows, and only under the pointer or on the
   * selected card. Presses are the canvas's (Canvas.svelte), so the card can
   * still be dragged by it.
   */
  import { untrack, type Snippet } from 'svelte';
  import { cardKinds, kindMenu, loadKinds, lookUpKinds, namesRecord, styleOf, toggleKindMenu } from '../lib/canvas/cardKinds.svelte';
  import { LINK } from '../lib/canvas/model';
  import { nodeUrl } from '../lib/canvas/sembleLinks.svelte';
  import Icon from './Icon.svelte';

  let { children }: { children?: Snippet } = $props();

  const card = getContext<(() => CanvasNode | undefined) | undefined>(CARD);
  const node = $derived(card?.());
  const kinds = $derived(node ? cardKinds(node) : []);
  const others = $derived(kinds.filter((k) => k.content !== node?.content && k.kind !== 'link'));
  const open = $derived(!!node && kindMenu.current?.id === node.id);

  $effect(() => {
    if (!node || !nodeUrl(node)) return;
    untrack(loadKinds);
    // Whether a page is a record is looked up when the menu opens; a link whose page already said so needn't wait.
    const n = node;
    if (n.content.$type === LINK && namesRecord(n.content.url)) untrack(() => lookUpKinds(n));
  });
</script>

{#if node && kinds.length > 1}
  {@const id = node.id}
  {@const hint = others.length ? `Also ${others.map((k) => `a${/^[AEIOU]/.test(k.name) ? 'n' : ''} ${k.name}`).join(' and ')}. Click to swap.` : 'Click to show it as a link'}
  <button
    class="kind-swap"
    class:open
    class:quiet={!others.length}
    title={hint}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label={children ? undefined : 'Show as another kind'}
    onmousedown={(e) => e.preventDefault() /* the canvas keeps the keys (Space pans) */}
    onclick={(e) => {
      // The keyboard's click; a pointer's is taken by the canvas.
      if (e.detail === 0) toggleKindMenu(id);
    }}
    onkeydown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
    }}
  >
    {@render children?.()}
    {#each others as k (k.kind)}
      {@const s = styleOf(k.kind)}
      <span class="other" style:color={s.color}><Icon name={s.icon} size={12} /></span>
    {/each}
    <span class="chev"><Icon name="chevron" size={11} /></span>
  </button>
{:else}
  {@render children?.()}
{/if}

<style>
  .kind-swap {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    margin: -3px 0 -3px -5px;
    padding: 3px 5px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: inherit;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: none;
  }
  .kind-swap:hover,
  .kind-swap.open {
    background: var(--hover);
  }
  .kind-swap > :global(svg),
  .other,
  .chev {
    flex: none;
    display: inline-flex;
  }
  .chev {
    color: var(--muted);
  }
  .quiet .chev {
    opacity: 0;
  }
  /* On a title-line card an unseen chevron mustn't take the title's room. */
  :global(.compact) > .quiet {
    position: absolute;
    right: 4px;
    background: var(--paper);
    opacity: 0;
  }
  :global(.node:hover .compact) > .quiet,
  :global(.node.live .compact) > .quiet,
  :global(.compact) > .quiet:focus-visible {
    opacity: 1;
  }
  :global(.node:hover) .quiet .chev,
  :global(.node.live) .quiet .chev,
  .quiet:focus-visible .chev {
    opacity: 1;
  }
</style>
