<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { cardKinds, kindsLoading, loadKinds, lookUpKinds, namesRecord, swapCard, type CardKind, type SwapKind } from '../lib/canvas/cardKinds.svelte';
  import { LINK, type CanvasNode } from '../lib/canvas/model';
  import { nodeUrl } from '../lib/canvas/sembleLinks.svelte';
  import { board } from '../lib/canvas/store.svelte';
  import { KIND_STYLE, type StyledKind } from '../lib/kinds';
  import Icon from './Icon.svelte';

  /** What a selected card is, as a dropdown of what else its page can be shown as. Nothing when there's no choice. */
  let { node }: { node: CanvasNode } = $props();

  const STYLE: Record<SwapKind, StyledKind> = {
    save: 'save',
    card: 'semble',
    article: 'article',
    post: 'bluesky',
    link: 'link',
  };
  const styleOf = (k: CardKind) => KIND_STYLE[STYLE[k.kind]];

  const kinds = $derived(cardKinds(node));
  const current = $derived(kinds.find((k) => k.content === node.content));

  $effect(() => {
    if (!nodeUrl(node)) return;
    untrack(loadKinds);
    // A link is only worth a choice if its page is something else too, and that may be known already.
    if (node.content.$type === LINK && namesRecord(node.content.url)) untrack(() => lookUpKinds(node));
  });

  let open = $state(false);
  let up = $state(false);
  /** By kind, not row: rows can join the list while it's open. */
  let active = $state<SwapKind>();
  let root: HTMLDivElement | undefined = $state();
  let trigger: HTMLButtonElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  /** Sideways nudge that keeps the menu on screen. */
  let shift = $state(0);
  const uid = $props.id();

  async function show() {
    if (!trigger) return;
    lookUpKinds(node);
    active = current?.kind;
    const r = trigger.getBoundingClientRect();
    // Room for a few rows and what's still being looked for.
    up = window.innerHeight - r.bottom - 80 < 200 && r.top - 72 > window.innerHeight - r.bottom - 80;
    shift = 0;
    open = true;
    await tick();
    if (!list) return;
    const m = list.getBoundingClientRect();
    if (m.left < 12) shift = 12 - m.left;
    else if (m.right > window.innerWidth - 12) shift = window.innerWidth - 12 - m.right;
    list.focus();
  }

  function close(refocus = true) {
    open = false;
    if (refocus) trigger?.focus();
  }

  function pick(k: CardKind | undefined) {
    if (k && k !== current) swapCard(node.id, k);
    close();
  }

  function onListKey(e: KeyboardEvent) {
    // Undo and the like.
    if (e.metaKey || e.ctrlKey) return;
    // Keep Escape and Backspace from reaching the canvas (deselect / delete the card).
    e.stopPropagation();
    const n = kinds.length;
    const i = kinds.findIndex((k) => k.kind === active);
    if (e.key === 'ArrowDown') active = kinds[(i + 1) % n].kind;
    else if (e.key === 'ArrowUp') active = kinds[(i - 1 + n) % n].kind;
    else if (e.key === 'Home') active = kinds[0].kind;
    else if (e.key === 'End') active = kinds[n - 1].kind;
    // Enter only: picking moves focus to the trigger, and a Space keyup there would reopen it.
    else if (e.key === 'Enter') pick(kinds[i]);
    else if (e.key === 'Escape' || e.key === 'Tab') return close();
    else return;
    e.preventDefault();
  }

  $effect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root?.contains(e.target as Node)) close(false);
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  });
</script>

{#if current && kinds.length > 1}
  {@const s = styleOf(current)}
  <div class="picker" bind:this={root}>
    <button
      bind:this={trigger}
      class="trigger"
      class:open
      title="Shown as: {current.name}"
      aria-label="Shown as: {current.name}"
      aria-haspopup="listbox"
      aria-expanded={open}
      onclick={() => (open ? close() : show())}
      onkeydown={(e) => {
        // Undo must reach the app right after a swap; the canvas's own shortcuts stay out, as on the color picker.
        if (e.metaKey || e.ctrlKey) return;
        if (e.key !== 'Tab') e.stopPropagation();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          show();
        }
      }}
    >
      <span class="kind" style:color={s.color}><Icon name={s.icon} size={16} /></span>
      <span class="chev"><Icon name="chevron" size={13} /></span>
    </button>

    {#if open}
      <div
        bind:this={list}
        class="kinds"
        class:up
        style:translate="{shift}px 0"
        role="listbox"
        tabindex="-1"
        aria-label="Show as"
        aria-activedescendant="{uid}-{active}"
        onkeydown={onListKey}
      >
        <div class="head" aria-hidden="true">Show as</div>
        {#each kinds as k (k.kind)}
          {@const ks = styleOf(k)}
          <div
            id="{uid}-{k.kind}"
            class="opt"
            class:active={active === k.kind}
            class:on={k === current}
            role="option"
            tabindex="-1"
            aria-selected={k === current}
            onpointermove={() => (active = k.kind)}
            onclick={() => pick(k)}
            onkeydown={() => {}}
          >
            <span class="kind" style:color={ks.color}><Icon name={ks.icon} size={16} /></span>
            <span class="name">
              {k.name}
              {#if k.kind === 'save' && board.visibility === 'shared'}<small>Others here can’t see it</small>{/if}
            </span>
            <span class="tick">{#if k === current}<Icon name="check" size={14} />{/if}</span>
          </div>
        {/each}
        {#if kindsLoading(node)}<div class="looking" role="status">Looking for more…</div>{/if}
      </div>
    {/if}
  </div>
  <span class="sep"></span>
{/if}

<style>
  .picker {
    position: relative;
    display: flex;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 30px;
    padding: 0 4px 0 6px;
    border: 0;
    border-radius: 7px;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .trigger:hover,
  .trigger.open {
    background: var(--hover);
    color: var(--ink);
  }
  .kind,
  .chev {
    flex: none;
    display: inline-flex;
  }
  .chev {
    transition: transform 0.15s;
  }
  .trigger.open .chev {
    transform: rotate(180deg);
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 4px;
  }
  .kinds {
    position: absolute;
    z-index: 5;
    top: calc(100% + 8px);
    left: -6px;
    width: 200px;
    padding: 5px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 11px;
    box-shadow: var(--shadow-lg);
    outline: none;
  }
  .kinds.up {
    top: auto;
    bottom: calc(100% + 8px);
  }
  .head,
  .looking {
    padding: 4px 9px;
    font-size: 11px;
    color: var(--muted);
  }
  .head {
    font-weight: 600;
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 32px;
    padding: 0 9px;
    border-radius: 7px;
    font-size: 13px;
    color: var(--ink-soft);
    cursor: pointer;
    user-select: none;
  }
  .opt .name {
    flex: 1;
    padding: 5px 0;
  }
  .opt small {
    display: block;
    font-size: 11px;
    font-weight: 400;
    color: var(--muted);
  }
  .opt.active {
    background: var(--hover);
    color: var(--ink);
  }
  .opt.on {
    color: var(--ink);
    font-weight: 600;
  }
  .tick {
    display: inline-flex;
    width: 14px;
    color: var(--accent);
  }
</style>
