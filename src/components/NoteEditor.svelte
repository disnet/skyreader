<script lang="ts">
  /**
   * A note's Markdown, edited as formatted text (ProseMirror). Markdown
   * shortcuts format as you type; `@` mentions a card on the canvas or
   * something from your library. The text is saved as Markdown.
   */
  import { onMount } from 'svelte';
  import type { EditorView } from 'prosemirror-view';
  import Icon from './Icon.svelte';
  import type { MentionQuery } from '../lib/notes/editor';
  import { mentionCandidates, type MentionCandidate } from '../lib/notes/mentions';
  import { ensureSearchable } from '../lib/libraryItems';
  import { findNode } from '../lib/canvas/store.svelte';

  let {
    text,
    nodeId,
    placeholder = '',
    label,
    maxLength,
    class: cls = '',
    caretAt,
    onchange,
    onblur,
    onkeydown,
  }: {
    text: string;
    /** The card the note is on or is: mentions leave it out and rank cards near it first. */
    nodeId?: string;
    placeholder?: string;
    label?: string;
    /** The longest the note's Markdown may be. */
    maxLength?: number;
    class?: string;
    /** Where on screen to put the caret when the editor opens; the end of the text if left out. */
    caretAt?: () => { x: number; y: number; scroll: number } | null;
    onchange: (text: string) => void;
    onblur?: (text: string) => void;
    /** Keys for the note's surroundings, before the editor's own: true if taken. */
    onkeydown?: (e: KeyboardEvent) => boolean;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  /** The editor's code, loaded the first time a note is edited. */
  let ed: typeof import('../lib/notes/editor') | undefined;

  /** The `@` being typed, where it is on screen, and what it could mention. */
  let query = $state<MentionQuery | null>(null);
  let at = $state({ left: 0, top: 0, bottom: 0 });
  let active = $state(0);
  const options = $derived<MentionCandidate[]>(query ? mentionCandidates(query.query, nodeId ? findNode(nodeId) : undefined) : []);
  $effect(() => {
    void query?.query;
    active = 0;
  });

  function choose(c: MentionCandidate | undefined) {
    if (!c || !query || !view || !ed) return;
    ed.insertMention(view, query, c.href, c.label);
  }

  onMount(() => {
    // Until the editor's code arrives, keys land here rather than on the canvas's shortcuts.
    host.focus();
    let gone = false;
    void import('../lib/notes/editor').then((m) => {
      if (!gone) start(m);
    });
    return () => {
      gone = true;
      view?.destroy();
    };
  });

  function start(m: typeof import('../lib/notes/editor')) {
    ed = m;
    view = m.createNoteEditor(host, {
      text,
      placeholder,
      maxLength,
      onChange: (t) => onchange(t),
      onBlur: (t) => {
        query = null;
        onblur?.(t);
      },
      onKey: (e) => onkeydown?.(e) ?? false,
      mention: {
        onQuery(q, v) {
          query = q;
          if (q && v) {
            ensureSearchable();
            const c = v.coordsAtPos(q.from);
            at = { left: c.left, top: c.top, bottom: c.bottom };
          }
        },
        showing: () => options.length > 0,
        onKey(e) {
          if (!options.length) return false;
          if (e.key === 'ArrowDown') active = (active + 1) % options.length;
          else if (e.key === 'ArrowUp') active = (active - 1 + options.length) % options.length;
          else if (e.key === 'Enter' || e.key === 'Tab') choose(options[active]);
          else return false;
          return true;
        },
      },
    });
    if (label) view.dom.setAttribute('aria-label', label);
    view.dom.setAttribute('role', 'textbox');
    view.dom.setAttribute('aria-multiline', 'true');
    const point = caretAt?.();
    if (point) {
      // The rendered note was scrolled; scroll the editor the same before reading the point.
      host.scrollTop = point.scroll;
      m.focusAt(view, point);
      openedAt = performance.now();
    } else m.focusAtEnd(view);
  }
  /** When the editor opened at a click, so the second click of a double-click keeps that caret rather than selecting a word. */
  let openedAt = -Infinity;

  /** The picker lives on the page's body, out of the canvas's scaling, under the `@`. */
  function portal(el: HTMLElement) {
    document.body.appendChild(el);
    return () => el.remove();
  }
  const below = $derived(at.bottom + 260 < window.innerHeight);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="note-editor-host {cls}" tabindex="-1" bind:this={host} onkeydown={(e) => e.stopPropagation()} onpointerdown={(e) => e.stopPropagation()}
  onmousedowncapture={(e) => {
    if (e.detail >= 2 && performance.now() - openedAt < 600) {
      e.preventDefault();
      e.stopPropagation();
    }
  }}></div>

{#if query && options.length}
  <div
    class="mention-picker"
    role="listbox"
    aria-label="Mention a card"
    style:left="{Math.min(at.left, window.innerWidth - 330)}px"
    style:top={below ? `${at.bottom + 4}px` : undefined}
    style:bottom={below ? undefined : `${window.innerHeight - at.top + 4}px`}
    {@attach portal}
  >
    {#each options as c, i (c.key)}
      <button
        class="opt"
        class:on={i === active}
        role="option"
        aria-selected={i === active}
        onmousedown={(e) => e.preventDefault()}
        onmouseenter={() => (active = i)}
        onclick={() => choose(c)}
      >
        <Icon name={c.icon} size={14} />
        <span class="t">{c.title}</span>
        <span class="where">{c.onCanvas ? 'On canvas' : 'Library'}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .note-editor-host {
    cursor: text;
  }
  .mention-picker {
    position: fixed;
    z-index: 1000;
    width: 320px;
    max-height: 250px;
    overflow-y: auto;
    padding: 4px;
    background: var(--paper);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: var(--shadow-lg);
    font-size: 13px;
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 5px;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .opt.on {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .t {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .where {
    flex: none;
    font-size: 11px;
    color: var(--muted);
  }
</style>
