<script lang="ts">
  /**
   * A note's Markdown, edited as formatted text (ProseMirror). Markdown
   * shortcuts format as you type; `@` mentions a card on the canvas,
   * something from your library, or a person (the canvas's members first).
   * The text is saved as Markdown.
   */
  import { onMount } from 'svelte';
  import type { EditorView } from 'prosemirror-view';
  import Icon from './Icon.svelte';
  import type { MentionQuery } from '../lib/notes/editor';
  import { mentionCandidates, SECTION_NAME, type MentionCandidate } from '../lib/notes/mentions';
  import { searchPeople } from '../lib/notes/people.svelte';
  import { ensureSearchable } from '../lib/libraryItems';
  import { findNode } from '../lib/canvas/store.svelte';
  import { openMention } from '../lib/notes/mentions';
  import { fromMarkdown, renderBlocks } from '../lib/sources/articleBody';

  let {
    text,
    nodeId,
    placeholder = '',
    label,
    maxLength,
    class: cls = '',
    caretAt,
    editing = true,
    plainLinks = false,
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
    caretAt?: () => { x: number; y: number } | null;
    /**
     * False shows the note read-only, in the same view, so starting to write
     * swaps nothing in. Links open in a new tab and mentions go to their card.
     */
    editing?: boolean;
    /** While showing, links don't open: a note that is only an address is held and dragged like any other. */
    plainLinks?: boolean;
    onchange: (text: string) => void;
    onblur?: (text: string) => void;
    /** Keys for the note's surroundings, before the editor's own: true if taken. */
    onkeydown?: (e: KeyboardEvent) => boolean;
  } = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  /** The editor's code, loaded the first time a note is shown. Until then the plain text shows. */
  let ed = $state<typeof import('../lib/notes/editor') | undefined>();
  /** `editing`, for the editor's own checks (a plain read, outside Svelte's tracking). */
  let writable = false;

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
    if (editing) host.focus();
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
    writable = editing;
    view = m.createNoteEditor(host, {
      text,
      editable: () => writable,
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
            searchPeople(q.query);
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
    ed = m;
    if (editing) begin(m, view);
  }

  /** Start writing: the caret where the click that asked for it landed, or at the end. */
  function begin(m: typeof import('../lib/notes/editor'), v: EditorView) {
    const point = caretAt?.();
    if (point) {
      m.focusAt(v, point);
      openedAt = performance.now();
    } else m.focusAtEnd(v);
  }

  // Switching between showing and writing.
  $effect(() => {
    const on = editing;
    if (!ed || !view || writable === on) return;
    writable = on;
    view.setProps({ editable: () => writable });
    if (on) begin(ed, view);
    else query = null;
  });

  // Text changed from outside (undo) while only showing.
  $effect(() => {
    const t = text;
    if (ed && view && !editing) ed.setNoteText(view, t);
  });

  /** While only showing: a link opens in a new tab, a mention goes to its card. */
  function onShownClick(e: MouseEvent) {
    if (editing || plainLinks) return;
    const t = e.target as Element;
    const mention = t.closest?.<HTMLElement>('.mention[data-mention]');
    const a = t.closest?.<HTMLAnchorElement>('a[href]');
    if (!mention && !a) return;
    e.preventDefault();
    // The second click of a double-click edits the note instead of opening it again.
    if (e.detail > 1) return;
    if (mention) openMention(mention.dataset.mention!, nodeId);
    else if (a) window.open(a.href, '_blank', 'noreferrer');
  }
  /** Key presses that began while writing. */
  const typedHere = new WeakSet<Event>();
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
<div
  class="note-editor-host {cls}"
  class:editing
  tabindex="-1"
  bind:this={host}
  onkeydowncapture={(e) => editing && typedHere.add(e)}
  onkeydown={(e) => {
    // Keys typed while writing stay in the note, Escape included (which has ended writing by the time it gets here).
    // While only showing (a focused link), the canvas's keys work.
    if (typedHere.has(e)) e.stopPropagation();
  }}
  onpointerdown={(e) => {
    // While writing the editor takes presses. While showing, a left press on a link or mention follows it rather than dragging the card.
    if (editing || (e.button === 0 && !plainLinks && (e.target as Element).closest?.('a[href], .mention'))) e.stopPropagation();
  }}
  onclick={onShownClick}
  onmousedowncapture={(e) => {
    // While showing, a press on a link or mention only follows it: the read-only view doesn't select it.
    const follows = !editing && !plainLinks && !!(e.target as Element).closest?.('a[href], .mention');
    if (follows || (e.detail >= 2 && performance.now() - openedAt < 600)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }}
>
  {#if !ed}
    <!-- Until the editor's code arrives: the same Markdown, built as plain DOM, never parsed as HTML. -->
    <div class="md note-editor" {@attach (el) => el.replaceChildren(renderBlocks(fromMarkdown(text, { note: true })))}></div>
  {/if}
</div>

{#if query && options.length}
  <div
    class="mention-picker"
    role="listbox"
    aria-label="Mention a card or person"
    style:left="{Math.min(at.left, window.innerWidth - 330)}px"
    style:top={below ? `${at.bottom + 4}px` : undefined}
    style:bottom={below ? undefined : `${window.innerHeight - at.top + 4}px`}
    {@attach portal}
  >
    {#each options as c, i (c.key)}
      {#if c.section !== options[i - 1]?.section && (c.section !== 'cards' || i > 0)}
        <div class="section" role="presentation">{SECTION_NAME[c.section]}</div>
      {/if}
      <button
        class="opt"
        class:on={i === active}
        role="option"
        aria-selected={i === active}
        onmousedown={(e) => e.preventDefault()}
        onmouseenter={() => (active = i)}
        onclick={() => choose(c)}
      >
        {#if c.avatar}
          <img class="avatar" src={c.avatar} alt="" draggable="false" />
        {:else}
          <Icon name={c.icon} size={14} />
        {/if}
        <span class="t">{c.title}</span>
        {#if c.section !== 'cards'}
          {#if c.sub && c.sub !== c.title}<span class="where handle">{c.sub}</span>{/if}
        {:else}
          <span class="where">{c.onCanvas ? 'On canvas' : 'Library'}</span>
        {/if}
      </button>
    {/each}
  </div>
{/if}

<style>
  .note-editor-host.editing {
    cursor: text;
  }
  /* A shown note's task boxes are read-only; a press there holds the card like the rest of it. */
  .note-editor-host:not(.editing) :global(input[type='checkbox']) {
    pointer-events: none;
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
  .section {
    padding: 6px 8px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
  }
  .section:not(:first-child) {
    margin-top: 4px;
    border-top: 1px solid var(--line);
    padding-top: 8px;
  }
  .avatar {
    flex: none;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    object-fit: cover;
  }
  .handle {
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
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
