<script lang="ts">
  import Icon from './Icon.svelte';
  import { edgeColor, isDirected } from '../lib/canvas/connectionTypes';
  import { KIND_ICON, nodeLabel } from '../lib/canvas/label';
  import { isFrame, type CanvasEdge, type CanvasNode } from '../lib/canvas/model';
  import { buildOutline, linkVerb, oneLine, outlineMarkdown, outlineSize, type OutlineItem } from '../lib/canvas/outline';
  import { board } from '../lib/canvas/store.svelte';
  import { focusOn } from '../lib/canvas/view.svelte';
  import { focusCanvas, setOutlineOpen } from '../lib/ui.svelte';

  const nodes = $derived(board.canvas?.nodes ?? []);
  const byId = $derived(new Map(nodes.map((n) => [n.id, n])));
  const items = $derived(buildOutline(nodes, board.canvas?.edges ?? []));
  const count = $derived(outlineSize(items));
  const selected = $derived(new Set(board.selected));

  /** Groups folded shut. Not saved. */
  let folded = $state(new Set<string>());
  let copied = $state<'idle' | 'ok' | 'error'>('idle');
  let list: HTMLDivElement | undefined = $state();

  function toggleFold(id: string) {
    const next = new Set(folded);
    if (!next.delete(id)) next.add(id);
    folded = next;
  }

  /** Click: select it and fly there. Shift/⌘/Ctrl-click: add it to (or take it out of) the selection, staying put. */
  function pick(n: CanvasNode, e: MouseEvent) {
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      board.selected = selected.has(n.id) ? board.selected.filter((id) => id !== n.id) : [...board.selected, n.id];
      return;
    }
    board.selected = [n.id];
    focusOn(n);
    // On a narrow screen the panel covers the canvas: get out of the way.
    if (window.innerWidth <= 720) setOutlineOpen(false);
    // Hand focus back so Delete, Enter and G act on what was picked.
    focusCanvas();
  }

  // Clicking here shouldn't take focus from the canvas, whose keys act on the selection.
  function keepFocus(e: MouseEvent) {
    e.preventDefault();
  }

  function title(id: string): string {
    const n = byId.get(id);
    return n ? oneLine(nodeLabel(n).title) : 'An item this version can’t show';
  }

  async function copyMarkdown() {
    const md = outlineMarkdown(board.canvas?.name ?? 'Canvas', items, (id) => {
      const n = byId.get(id);
      return { title: title(id), isGroup: !!n && isFrame(n) };
    });
    try {
      await navigator.clipboard.writeText(md);
      copied = 'ok';
    } catch {
      copied = 'error';
    }
    setTimeout(() => (copied = 'idle'), 1800);
  }

  // When the selection changes on the canvas, bring its first item into view here.
  $effect(() => {
    const first = board.selected[0];
    if (!first || !list) return;
    list.querySelector(`[data-node="${CSS.escape(first)}"]`)?.scrollIntoView({ block: 'nearest' });
  });
</script>

{#snippet link(e: CanvasEdge)}
  {@const to = byId.get(e.to)}
  <button
    class="link"
    style:--c={edgeColor(e) ?? 'var(--edge)'}
    disabled={!to}
    onclick={(ev) => to && pick(to, ev)}
    title={e.note?.trim() || undefined}
  >
    <span class="arrow" aria-hidden="true">{isDirected(e) ? '→' : '—'}</span>
    <span class="verb">{linkVerb(e)}</span>
    <span class="to">{title(e.to)}</span>
  </button>
{/snippet}

{#snippet tree(entries: OutlineItem[], depth: number)}
  {#each entries as item (item.node.id)}
    {@const l = nodeLabel(item.node)}
    {@const open = !folded.has(item.node.id)}
    <li class="item" style:--depth={depth}>
      <div class="row" class:sel={selected.has(item.node.id)} class:frame={isFrame(item.node)}>
        {#if item.children.length}
          <button class="fold" class:shut={!open} onclick={() => toggleFold(item.node.id)} aria-expanded={open} aria-label="{open ? 'Fold' : 'Unfold'} {oneLine(l.title)}">
            <Icon name="chevron" size={14} />
          </button>
        {:else}
          <span class="fold"></span>
        {/if}
        <button class="pick" data-node={item.node.id} aria-pressed={selected.has(item.node.id)} onclick={(e) => pick(item.node, e)} title={l.sub}>
          <span class="ico"><Icon name={KIND_ICON[l.kind]} size={15} /></span>
          <span class="title">{oneLine(l.title)}</span>
          {#if !open}<span class="n">{outlineSize(item.children)}</span>{/if}
        </button>
      </div>
      {#if item.node.notes?.some((a) => a.text.trim() && !a.resolved)}
        <ul class="att-notes" aria-label="Attached notes">
          {#each item.node.notes.filter((a) => a.text.trim() && !a.resolved) as a (a.id)}<li title={a.text}>{oneLine(a.text)}</li>{/each}
        </ul>
      {/if}
      {#if item.links.length}
        <ul class="links" aria-label="Connections">
          {#each item.links as e (e.id)}<li>{@render link(e)}</li>{/each}
        </ul>
      {/if}
      {#if open && item.children.length}
        <ul>{@render tree(item.children, depth + 1)}</ul>
      {/if}
    </li>
  {/each}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="island panel" aria-label="Outline" onpointerdown={(e) => e.stopPropagation()} onmousedown={keepFocus} onwheel={(e) => e.stopPropagation()}>
  <header class="head">
    <Icon name="outline" size={16} />
    <span class="name">Outline</span>
    <span class="count">{count} item{count === 1 ? '' : 's'}</span>
    <button class="icon-btn" onclick={copyMarkdown} disabled={!count} title="Copy as Markdown" aria-label="Copy as Markdown">
      <Icon name={copied === 'ok' ? 'check' : copied === 'error' ? 'alert' : 'copy'} size={15} />
    </button>
    <button class="icon-btn" onclick={() => setOutlineOpen(false)} title="Close (O)" aria-label="Close outline">
      <Icon name="close" size={15} />
    </button>
  </header>
  <div class="body" bind:this={list}>
    {#if items.length}
      <ul>{@render tree(items, 0)}</ul>
    {:else}
      <p class="empty">Nothing on this canvas yet. Notes, cards and groups you add show up here, in reading order.</p>
    {/if}
  </div>
</aside>

<style>
  .panel {
    position: absolute;
    right: 12px;
    top: 64px;
    bottom: 76px;
    width: 332px;
    display: flex;
    flex-direction: column;
    min-height: 0;
    z-index: 15;
    overflow: hidden;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 6px 6px 14px;
    border-bottom: 1px solid var(--line);
    color: var(--ink-soft);
  }
  .head .name {
    font-weight: 600;
    font-size: 14px;
    color: var(--ink);
  }
  .head .count {
    flex: 1;
    font-size: 12px;
    color: var(--muted);
  }
  .head .icon-btn {
    min-width: 30px;
    height: 30px;
  }
  .body {
    overflow-y: auto;
    padding: 6px 6px 10px;
    flex: 1;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .links li {
    display: flex;
    min-width: 0;
  }
  .empty {
    margin: 18px 12px;
    font-size: 13px;
    color: var(--muted);
    line-height: 1.45;
  }
  .row {
    display: flex;
    align-items: center;
    padding-left: calc(var(--depth) * 16px);
    border-radius: 8px;
  }
  .row:hover {
    background: var(--hover);
  }
  .row.sel {
    background: var(--accent-soft);
  }
  .fold {
    flex: none;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border: 0;
    padding: 0;
    border-radius: 5px;
    background: none;
    color: var(--muted);
    cursor: pointer;
    transition: transform 0.12s;
  }
  span.fold {
    cursor: default;
  }
  .fold.shut {
    transform: rotate(-90deg);
  }
  .pick {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 8px 5px 2px;
    border: 0;
    background: none;
    text-align: left;
    cursor: pointer;
    font-size: 13px;
    color: var(--ink);
  }
  .frame .pick {
    font-weight: 600;
  }
  .ico {
    flex: none;
    display: grid;
    place-items: center;
    color: var(--muted);
  }
  .sel .ico {
    color: var(--accent-ink);
  }
  .title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .n {
    flex: none;
    font-size: 11px;
    color: var(--muted);
    background: var(--hover);
    border-radius: 6px;
    padding: 1px 6px;
  }
  .att-notes {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: calc(var(--depth) * 16px + 45px);
    margin-bottom: 2px;
  }
  .att-notes li {
    font-size: 12px;
    color: var(--ink-soft);
    padding: 1px 8px;
    border-left: 3px solid #ffe56b;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .links {
    display: flex;
    flex-direction: column;
    padding-left: calc(var(--depth) * 16px + 45px);
    margin-bottom: 2px;
  }
  .link {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
    padding: 2px 8px 2px 0;
    border: 0;
    border-radius: 6px;
    background: none;
    text-align: left;
    font-size: 12px;
    color: var(--muted);
    cursor: pointer;
  }
  .link:hover:not(:disabled) {
    color: var(--ink);
  }
  .link:disabled {
    cursor: default;
  }
  .arrow,
  .verb {
    flex: none;
    color: var(--c);
    font-weight: 500;
  }
  .to {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (max-width: 720px) {
    .panel {
      left: 8px;
      right: 8px;
      width: auto;
    }
  }
</style>
