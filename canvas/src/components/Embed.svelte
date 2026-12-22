<script lang="ts">
  /**
   * Something embedded in a card: a post's link or quoted post, or a link
   * preview in an article's text. Dragging it out (or its +) puts it on the
   * canvas as its own card, joined to this one: the article or post it is when
   * that can be worked out, or else a link card.
   */
  import Icon from './Icon.svelte';
  import { KIND_STYLE } from '../lib/kinds';
  import { parseAtUri } from '../lib/atproto/uri';
  import { cardShowing, EMBED_DRAG, embedRecord, type EmbedDrag } from '../lib/canvas/embeds';
  import { recordRef } from '../lib/canvas/model';
  import { previewOf } from '../lib/canvas/preview.svelte';
  import { BSKY_POST, STANDARD_DOCUMENT } from '../lib/nsid';
  import { addLink } from '../lib/ui.svelte';

  let { cardId, href, record, title, text = '' }: { cardId: string; href: string; /** The record it's known to be. */ record?: string; title: string; text?: string } = $props();

  const uri = $derived(embedRecord(href, record));
  const collection = $derived(uri ? parseAtUri(uri)?.collection : undefined);
  const style = $derived(KIND_STYLE[collection === STANDARD_DOCUMENT ? 'article' : collection === BSKY_POST ? 'bluesky' : 'link']);
  const there = $derived(!!cardShowing(uri ? { kind: 'record', uri } : { kind: 'link', url: href }));
  // A record that's gone still has its web address.
  const drag = $derived<EmbedDrag>({ cardId, link: record ?? href, fallback: record ? href : undefined });

  let adding = $state(false);
  async function add() {
    adding = true;
    // A failure shows on the canvas (ui.linkError).
    await addLink(drag.link, undefined, { from: cardId, fallback: drag.fallback }).catch(() => {});
    adding = false;
  }

  function dragStart(e: DragEvent) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(EMBED_DRAG, JSON.stringify(drag));
    e.dataTransfer.setData('text/uri-list', href);
    e.dataTransfer.setData('text/plain', href);
    e.dataTransfer.effectAllowed = 'copy';
  }
  const stop = (e: Event) => e.stopPropagation();
</script>

<!-- A record's card is previewed on hover; a plain link isn't, as that would load its page unasked. -->
<div class="embed" role="group" aria-label={title} draggable="true" ondragstart={dragStart} onpointerdown={stop} ondblclick={stop} {@attach previewOf(uri ? recordRef(uri) : null)}>
  <span class="kind-icon" style:color={style.color} style:background={style.tint}><Icon name={style.icon} size={14} /></span>
  <a class="main" {href} target="_blank" rel="noreferrer" draggable="false"><strong>{title}</strong>{#if text}<span class="text">{text}</span>{/if}</a>
  <button
    class="add"
    class:placed={there}
    disabled={adding}
    title={there ? 'On the canvas: show it' : 'Put it on the canvas'}
    aria-label={there ? 'Show it on the canvas' : 'Put it on the canvas'}
    onclick={add}><Icon name={there ? 'check' : 'plus'} size={14} /></button
  >
</div>

<style>
  .embed {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    margin: 6px 0 0;
    padding: 7px 8px;
    border: 1px solid var(--line);
    border-radius: 9px;
    font-size: 13px;
    line-height: 1.35;
    cursor: grab;
  }
  .embed:hover {
    box-shadow: var(--shadow-sm);
  }
  .embed:active {
    cursor: grabbing;
  }
  /* In a post, the words and what's embedded share a short card: both give way, and neither goes out of sight. */
  :global(.c-card.post) > .embed {
    flex: 0 1 auto;
    min-height: 54px;
    box-sizing: border-box;
  }
  :global(.c-card.post) > .embed .main {
    max-height: 100%;
    overflow: hidden;
  }
  .kind-icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
  }
  .embed a.main {
    flex: 1;
    min-width: 0;
    color: inherit;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  .embed .main strong {
    display: block;
    font-weight: 600;
  }
  .embed .main:hover strong {
    text-decoration: underline;
  }
  .text {
    display: block;
    margin-top: 2px;
    font-size: 12px;
    color: var(--muted);
    white-space: pre-line;
  }
  .add {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink-soft);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .embed:hover .add,
  .embed:focus-within .add,
  .add.placed {
    opacity: 1;
  }
  .add:hover {
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  .add.placed {
    background: var(--accent-soft);
    border-color: transparent;
    color: var(--accent-ink);
  }
  @media (hover: none) {
    .add {
      opacity: 1;
    }
  }
</style>
