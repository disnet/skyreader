<script lang="ts" module>
  /** What a row being dragged out of the panel carries: the card it's from and the connection. */
  export const SEMBLE_DRAG = 'application/x-epsilon-semble';
</script>

<script lang="ts">
  import Icon from './Icon.svelte';
  import { auth } from '../lib/atproto/auth.svelte';
  import { focusCanvas } from '../lib/ui.svelte';
  import { connectionType } from '../lib/canvas/connectionTypes';
  import { cardForUrl, joinAs, joined, pageConnections, placeConnection, refetchConnections } from '../lib/canvas/sembleLinks.svelte';
  import { groupByCurator, type PageConnection } from '../lib/sources/sembleConnections';
  import { relativeTime } from '../lib/time';
  import { view } from '../lib/canvas/view.svelte';
  import type { CanvasNode } from '../lib/canvas/model';

  let { node, url, onclose: close }: { node: CanvasNode; url: string; onclose: () => void } = $props();

  /** Closing takes the focused button with it: give the keys back to the canvas. */
  function onclose() {
    close();
    focusCanvas();
  }

  const result = $derived(pageConnections(url));
  const me = $derived(auth.current.status === 'signedIn' ? auth.current.did : undefined);
  const groups = $derived(result.state === 'ok' ? groupByCurator(result.connections, me) : null);
  const host = $derived.by(() => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  });

  let el: HTMLDivElement | undefined = $state();
  let height = $state(0);
  const WIDTH = 340;

  // Beside the card on the right, or on its left when there's no room; level with its top, kept on screen.
  const left = $derived.by(() => {
    const right = (node.x + node.w) * view.zoom + view.x + 14;
    const leftSide = node.x * view.zoom + view.x - 14 - WIDTH;
    const maxLeft = view.width - view.insetRight - WIDTH - 12;
    if (right <= maxLeft) return right;
    if (leftSide >= view.insetLeft + 12) return leftSide;
    return Math.max(view.insetLeft + 12, maxLeft);
  });
  const top = $derived(Math.max(64, Math.min(node.y * view.zoom + view.y, view.height - height - 72)));

  function dragStart(e: DragEvent, c: PageConnection) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(SEMBLE_DRAG, JSON.stringify({ cardId: node.id, connection: c }));
    e.dataTransfer.setData('text/uri-list', c.other.url);
    e.dataTransfer.setData('text/plain', c.other.url);
    e.dataTransfer.effectAllowed = 'copy';
  }

  /** How the other page relates to this card, in words, for the row's tooltip. */
  function relation(c: PageConnection) {
    const t = connectionType(c.type);
    const name = (t?.name ?? 'Related').toLowerCase();
    if (t && !t.directed) return `${t.name}: goes both ways`;
    return c.direction === 'out' ? `This page ${name} that one` : `That page ${name} this one`;
  }
</script>

{#snippet row(c: PageConnection, showCurator: boolean)}
  {@const t = connectionType(c.type)}
  {@const there = cardForUrl(c.other.url, node.id)}
  {@const isJoined = !!there && joined(node.id, there.id)}
  <li class="row" draggable="true" ondragstart={(e) => dragStart(e, c)} title="Drag onto the canvas">
    <div class="main">
      <span class="kind" style:--c={t?.color ?? 'var(--edge)'} title={relation(c)}>
        {#if c.direction === 'in' && t?.directed !== false}<span class="arrow">←</span>{/if}
        <span class="dot"></span>{t?.name ?? 'Related'}
        {#if c.direction === 'out' && t?.directed !== false}<span class="arrow">→</span>{/if}
      </span>
      <a class="title" href={c.other.url} target="_blank" rel="noreferrer" draggable="false">{c.other.title ?? (c.other.quote ? `“${c.other.quote}”` : c.other.url)}</a>
      {#if c.other.title && c.other.quote}<span class="quote">“{c.other.quote}”</span>{/if}
      {#if c.note}<span class="note">{c.note}</span>{/if}
      <span class="meta">
        {#if c.other.site}<span>{c.other.site}</span>{/if}
        {#if showCurator}
          <span class="who">
            {#if c.curator.avatar}<img src={c.curator.avatar} alt="" />{/if}@{c.curator.handle ?? c.curator.did}
          </span>
        {/if}
        {#if c.createdAt}<span>{relativeTime(c.createdAt)}</span>{/if}
      </span>
    </div>
    {#if isJoined}
      <span class="placed" title="On the canvas and joined to this card"><Icon name="check" size={14} /></span>
    {:else if there}
      <button class="icon-btn small" title="It's on the canvas already: join it to this card" onclick={() => joinAs(node.id, there.id, c)}>Join</button>
    {:else}
      <button class="icon-btn small add" title="Put it beside this card, joined to it" aria-label="Add to canvas" onclick={() => placeConnection(node.id, c)}
        ><Icon name="plus" size={15} /></button
      >
    {/if}
  </li>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="island semble-panel"
  role="dialog"
  aria-label="Semble connections"
  tabindex="-1"
  bind:this={el}
  bind:clientHeight={height}
  style:left="{left}px"
  style:top="{top}px"
  style:width="{WIDTH}px"
  onpointerdown={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
  onwheel={(e) => e.stopPropagation()}
  ondragover={(e) => e.stopPropagation()}
  ondrop={(e) => e.stopPropagation()}
  onkeydown={(e) => {
    // Keys here are the panel's: Delete on a focused button mustn't remove cards.
    e.stopPropagation();
    if (e.key === 'Escape') onclose();
  }}
>
  <header>
    <Icon name="semble" size={16} />
    <div class="head">
      <strong>Connections on Semble</strong>
      <span class="sub" title={url}>{host}</span>
    </div>
    <button class="icon-btn small" aria-label="Close" title="Close (Esc)" onclick={onclose}><Icon name="close" size={15} /></button>
  </header>

  <div class="list">
    {#if result.state === 'loading'}
      <p class="empty">Asking Semble…</p>
    {:else if result.state === 'error'}
      <p class="empty">
        Couldn't reach Semble ({result.message}).
        <button class="link-btn" onclick={() => refetchConnections(url)}>Try again</button>
      </p>
    {:else if groups && !result.connections.length}
      <p class="empty">Nobody has connected this page to another on Semble yet.</p>
    {:else if groups}
      <p class="hint">Drag one onto the canvas, or press + to put it beside this card. It comes joined to this card the same way.</p>
      {#if groups.yours.length}
        <h3>Yours <span class="count">{groups.yours.length}</span></h3>
        <ul>
          {#each groups.yours as c (c.id)}{@render row(c, false)}{/each}
        </ul>
      {/if}
      {#if groups.others.length}
        <h3>{groups.yours.length || me ? 'Others' : 'Everyone'} <span class="count">{groups.others.length}</span></h3>
        <ul>
          {#each groups.others as c (c.id)}{@render row(c, true)}{/each}
        </ul>
      {/if}
      {#if result.truncated}<p class="empty">Showing the newest {result.connections.length}.</p>{/if}
    {/if}
  </div>
</div>

<style>
  .semble-panel {
    position: absolute;
    z-index: 13;
    display: flex;
    flex-direction: column;
    max-width: calc(100vw - 24px);
    max-height: min(520px, calc(100% - 150px));
    background: rgb(255 255 255 / 0.97);
    border-radius: 14px;
    box-shadow: var(--shadow-lg);
    outline: none;
  }
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 8px 8px 12px;
    border-bottom: 1px solid var(--line);
  }
  .head {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    font-size: 13px;
  }
  .sub {
    color: var(--muted);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .list {
    overflow-y: auto;
    padding: 4px 8px 8px;
  }
  .hint,
  .empty {
    margin: 6px 4px;
    color: var(--muted);
    font-size: 12px;
  }
  h3 {
    margin: 10px 4px 4px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .count {
    font-weight: 500;
    margin-left: 2px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 7px 6px;
    border-radius: 8px;
    cursor: grab;
  }
  .row:hover {
    background: var(--hover);
  }
  .row:active {
    cursor: grabbing;
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .kind {
    align-self: flex-start;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 600;
    color: var(--c);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
  }
  .arrow {
    font-weight: 400;
  }
  .title {
    font-size: 13px;
    font-weight: 600;
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }
  .title:hover {
    text-decoration: underline;
  }
  .quote,
  .note {
    font-size: 12px;
    color: var(--ink-soft);
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }
  .quote {
    font-style: italic;
  }
  .note {
    padding-left: 7px;
    border-left: 2px solid var(--line-strong);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0 8px;
    font-size: 11px;
    color: var(--muted);
  }
  .who {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .who img {
    width: 14px;
    height: 14px;
    border-radius: 50%;
  }
  .icon-btn.small {
    height: 28px;
    min-width: 28px;
    padding: 0 8px;
    font-size: 12.5px;
    flex: none;
  }
  .placed {
    display: inline-flex;
    padding: 6px;
    color: var(--ok);
  }
  .link-btn {
    border: 0;
    padding: 0;
    background: none;
    color: var(--accent-ink);
    font: inherit;
    cursor: pointer;
    text-decoration: underline;
  }
</style>
