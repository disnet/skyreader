<script lang="ts" module>
  /** What a row being dragged out of the panel carries: the card it's from and the connection. */
  export const SEMBLE_DRAG = 'application/x-skyreader-canvas-semble';
  /** The same for a backlinking record: the card it's from and the backlink. */
  export const BACKLINK_DRAG = 'application/x-skyreader-canvas-backlink';
</script>

<script lang="ts">
  import Icon from './Icon.svelte';
  import { link, recordRef, spaceRecordRef } from '../lib/canvas/model';
  import { ensureLoaded, library, loadSkyreader } from '../lib/library.svelte';
  import { previewOf } from '../lib/canvas/preview.svelte';
  import { auth } from '../lib/atproto/auth.svelte';
  import { focusCanvas, ui } from '../lib/ui.svelte';
  import { connectionType } from '../lib/canvas/connectionTypes';
  import { cardForUrl, joinAs, joined, pageConnections, placeConnection, refetchConnections, viewUrl } from '../lib/canvas/sembleLinks.svelte';
  import { cardBacklinks, cardForRecord, joinBacklink, placeBacklink, refetchBacklinks, saveBacklink, yourSaves, type Subjects } from '../lib/canvas/backlinks.svelte';
  import { groupByCurator, urlKey, type PageConnection } from '../lib/sources/sembleConnections';
  import { GROUPS, RELATION_NAME, type Backlink } from '../lib/sources/backlinks';
  import { KIND_STYLE } from '../lib/kinds';
  import { refLabel } from '../lib/canvas/label';
  import { peekResolved, resolved } from '../lib/canvas/resolve.svelte';
  import { relativeTime } from '../lib/time';
  import { view } from '../lib/canvas/view.svelte';
  import type { CanvasNode } from '../lib/canvas/model';

  let { node, url, subjects, onclose: close }: { node: CanvasNode; url?: string; subjects: Subjects; onclose: () => void } = $props();

  /** Closing takes the focused button with it: give the keys back to the canvas. */
  function onclose() {
    close();
    focusCanvas();
  }

  const semble = $derived(url ? pageConnections(url) : undefined);
  const links = $derived(cardBacklinks(subjects));
  const me = $derived(auth.current.status === 'signedIn' ? auth.current.did : undefined);
  /** Yours first, then everyone else's. */
  const connections = $derived.by(() => {
    if (semble?.state !== 'ok') return [];
    const g = groupByCurator(semble.connections, me);
    return [...g.yours, ...g.others];
  });
  const groups = $derived(
    links.state === 'ok'
      ? GROUPS.map((g) => ({ ...g, items: links.items.filter((b) => b.group === g.id && !failed(b.uri)), more: links.more.includes(g.id) })).filter((g) => g.items.length)
      : [],
  );
  /** Your own Skyreader saves of this page come first: they're private, so the network can't list them. */
  const saves = $derived(me && url ? yourSaves(url, subjects.self).map((s) => saveBacklink(s, me)) : []);
  $effect(() => {
    if (url) ensureLoaded('skyreader');
  });
  const skyFailed = $derived(!!url && !!library.skyError);
  const done = $derived(links.state !== 'loading' && (!semble || semble.state !== 'loading') && !(url && library.skyLoading));
  const empty = $derived(done && !saves.length && !connections.length && !groups.length && links.state === 'ok' && semble?.state !== 'error' && !skyFailed);
  const sub = $derived.by(() => {
    if (!url) return refLabel(subjects.self[0] ?? '').title;
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  });

  /** A record that couldn't be read (deleted, or its server is gone) isn't worth a row. */
  const failed = (uri: string) => peekResolved(uri)?.state === 'error';

  /** Rows shown per group before "Show more". */
  const FIRST = 6;
  let opened = $state<string[]>([]);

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
  /** Hover previews go on the side away from the card first, so it stays in sight. */
  const away = $derived<'left' | 'right'>(left >= (node.x + node.w) * view.zoom + view.x ? 'right' : 'left');

  const top = $derived(Math.max(64, Math.min(node.y * view.zoom + view.y, view.height - height - 72)));

  function dragStart(e: DragEvent, c: PageConnection) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(SEMBLE_DRAG, JSON.stringify({ cardId: node.id, connection: c }));
    e.dataTransfer.setData('text/uri-list', c.other.url);
    e.dataTransfer.setData('text/plain', c.other.url);
    e.dataTransfer.effectAllowed = 'copy';
  }

  function dragBacklink(e: DragEvent, b: Backlink) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(BACKLINK_DRAG, JSON.stringify({ cardId: node.id, backlink: b }));
    e.dataTransfer.setData('text/plain', b.uri);
    e.dataTransfer.effectAllowed = 'copy';
  }

  /** How the other page relates to this card, in words, for the row's tooltip. */
  function relation(c: PageConnection) {
    const t = connectionType(c.type);
    const name = (t?.name ?? 'Related').toLowerCase();
    if (t && !t.directed) return `${t.name}: goes both ways`;
    return c.direction === 'out' ? `This page ${name} that one` : `That page ${name} this one`;
  }

  function retry() {
    if (url && semble?.state === 'error') refetchConnections(url);
    if (links.state === 'error') refetchBacklinks(subjects.key);
    if (skyFailed) void loadSkyreader();
  }
</script>

{#snippet action(there: CanvasNode | undefined, join: () => void, place: () => void)}
  {#if there && joined(node.id, there.id)}
    <span class="placed" title="On the canvas and joined to this card"><Icon name="check" size={14} /></span>
  {:else if there}
    <button class="icon-btn small" title="It's on the canvas already: join it to this card" onclick={join}>Join</button>
  {:else}
    <button class="icon-btn small add" title="Put it beside this card, joined to it" aria-label="Add to canvas" onclick={place}
      ><Icon name="plus" size={15} /></button
    >
  {/if}
{/snippet}

{#snippet row(c: PageConnection)}
  {@const t = connectionType(c.type)}
  {@const there = cardForUrl(c.other.url, node.id)}
  <li
    class="row"
    draggable="true"
    ondragstart={(e) => dragStart(e, c)}
    {@attach previewOf(link(c.other.url), () => away)}
  >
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
        {#if !me || c.curator.did !== me}
          <span class="who">
            {#if c.curator.avatar}<img src={c.curator.avatar} alt="" />{/if}@{c.curator.handle ?? c.curator.did}
          </span>
        {:else}
          <span>Yours</span>
        {/if}
        {#if c.createdAt}<span>{relativeTime(c.createdAt)}</span>{/if}
      </span>
    </div>
    {@render action(there, () => there && joinAs(node.id, there.id, c), () => placeConnection(node.id, c))}
  </li>
{/snippet}

{#snippet backlink(b: Backlink, kind: keyof typeof KIND_STYLE)}
  {@const label = refLabel(b.uri)}
  {@const r = resolved(b.uri)}
  {@const own = r.state === 'ok' ? viewUrl(r.view) : undefined}
  <!-- A Semble card of this page is of this page: its link and title are the card's own, so say whose it is instead. -->
  {@const samePage = b.group === 'save' || (!!own && !!url && urlKey(own) === urlKey(url))}
  {@const href = samePage ? undefined : own}
  {@const savedAt = r.state === 'ok' && r.view.type === 'save' ? r.view.save.savedAt : undefined}
  {@const title = samePage && b.author ? (b.author.did === me ? 'You saved it' : `${b.author.name ?? `@${b.author.handle ?? b.author.did}`} saved it`) : label.title}
  {@const there = cardForRecord(b.uri, node.id)}
  {@const style = KIND_STYLE[kind]}
  <li
    class="row"
    draggable="true"
    ondragstart={(e) => dragBacklink(e, b)}
    {@attach previewOf(b.group === 'save' ? spaceRecordRef(b.uri) : recordRef(b.uri), () => away)}
  >
    <span class="kicon" style:--c={style.color} style:--t={style.tint}><Icon name={style.icon} size={14} /></span>
    <div class="main">
      {#if !samePage}<span class="rel">{b.relations.map((x) => RELATION_NAME[x]).join(' · ')}</span>{/if}
      {#if href}
        <a class="title" {href} target="_blank" rel="noreferrer" draggable="false">{title}</a>
      {:else}
        <span class="title">{title}</span>
      {/if}
      <span class="meta">
        {#if r.state !== 'error'}<span>{label.sub}</span>{/if}
        {#if savedAt}<span>{relativeTime(savedAt)}</span>{/if}
        {#if b.group !== 'post' && b.group !== 'save' && b.author}
          <span class="who">
            {#if b.author.avatar}<img src={b.author.avatar} alt="" />{/if}{b.author.did === me ? 'You' : `@${b.author.handle ?? b.author.did}`}
          </span>
        {/if}
      </span>
    </div>
    {@render action(there, () => there && joinBacklink(node.id, there.id, b), () => placeBacklink(node.id, b))}
  </li>
{/snippet}

<!-- A press anywhere off the panel closes it, except on a card's Backlinks button, which toggles it itself. -->
<svelte:window
  onpointerdowncapture={(e) => {
    const t = e.target as Element | null;
    if (!el || !t || el.contains(t) || t.closest?.('.handle.backlinks')) return;
    // Like the other popups: this press only lets go of the panel, so the canvas doesn't open its insert menu too.
    ui.dismissedPress = e.timeStamp;
    // Not onclose: the press is taking focus where it lands (a search box, a card), not back to the canvas.
    close();
  }}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="island semble-panel"
  role="dialog"
  aria-label="Backlinks"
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
    <Icon name="backlinks" size={16} />
    <div class="head">
      <strong>Backlinks</strong>
      <span class="sub" title={url ?? sub}>{sub}</span>
    </div>
    <button class="icon-btn small" aria-label="Close" title="Close (Esc)" onclick={onclose}><Icon name="close" size={15} /></button>
  </header>

  <div class="list">
    {#if saves.length}
      <h3><Icon name={KIND_STYLE.save.icon} size={12} /> Your Skyreader saves <span class="count">{saves.length}</span></h3>
      <ul>
        {#each saves as b (b.uri)}{@render backlink(b, 'save')}{/each}
      </ul>
    {/if}
    {#if connections.length}
      <h3><Icon name="semble" size={12} /> Semble connections <span class="count">{connections.length}{semble?.state === 'ok' && semble.truncated ? '+' : ''}</span></h3>
      <ul>
        {#each connections as c (c.id)}{@render row(c)}{/each}
      </ul>
    {/if}
    {#each groups as g (g.id)}
      {@const all = opened.includes(g.id)}
      <h3><Icon name={KIND_STYLE[g.kind].icon} size={12} /> {g.name} <span class="count">{g.items.length}{g.more ? '+' : ''}</span></h3>
      <ul>
        {#each all ? g.items : g.items.slice(0, FIRST) as b (b.uri)}{@render backlink(b, g.kind)}{/each}
      </ul>
      {#if !all && g.items.length > FIRST}
        <button class="link-btn more" onclick={() => (opened = [...opened, g.id])}>Show {g.items.length - FIRST} more</button>
      {/if}
    {/each}
    {#if !done}
      <p class="empty">{saves.length || connections.length || groups.length ? 'Still looking…' : 'Looking across the network…'}</p>
    {/if}
    {#if links.state === 'error' || semble?.state === 'error' || skyFailed}
      {@const down = [skyFailed && 'your Skyreader saves', semble?.state === 'error' && 'Semble', links.state === 'error' && 'the backlink index'].filter(Boolean)}
      <p class="empty">
        Couldn't reach {down.length > 1 ? `${down.slice(0, -1).join(', ')} or ${down.at(-1)}` : down[0]}.
        <button class="link-btn" onclick={retry}>Try again</button>
      </p>
    {/if}
    {#if empty}
      <p class="empty">Nothing on the network links here yet.</p>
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
  h3 {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .kicon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    margin-top: 1px;
    border-radius: 7px;
    color: var(--c);
    background: var(--t);
  }
  .rel {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  .more {
    margin: 2px 6px 4px;
    font-size: 12px;
  }
</style>
