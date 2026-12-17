<script lang="ts">
  import Icon, { type IconName } from './Icon.svelte';
  import { auth, signOut } from '../lib/atproto/auth.svelte';
  import { placeAtCenter, onCanvas, type Payload } from '../lib/canvas/insert';
  import { KIND_ICON, nodeLabel } from '../lib/canvas/label';
  import type { CanvasNode } from '../lib/canvas/model';
  import { board, createCanvas, openCanvas } from '../lib/canvas/store.svelte';
  import { fitTo, focusOn } from '../lib/canvas/view.svelte';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { bookLine } from '../lib/sources/bookhive';
  import { highlightComment, highlightPassage } from '../lib/sources/skyreader';
  import { withoutCopies } from '../lib/sources/articleHighlights';
  import { eventWhen } from '../lib/sources/events';
  import { focusCanvas, newNoteAtCenter, setLibraryOpen, ui } from '../lib/ui.svelte';

  type Item = {
    key: string;
    group: string;
    icon: IconName;
    title: string;
    sub?: string;
    hint?: string;
    /** Extra text that matches but isn't shown. */
    terms?: string;
    run: () => void | Promise<unknown>;
  };

  let query = $state('');
  let active = $state(0);
  let input: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);

  // Opening search fetches the sources that haven't loaded yet, so they're searchable.
  $effect(() => {
    if (!me) return;
    ensureLoaded('bluesky');
    ensureLoaded('semble');
    ensureLoaded('skyreader');
    ensureLoaded('margin');
    ensureLoaded('events');
    ensureLoaded('articles');
    ensureLoaded('books');
    ensureLoaded('popfeed');
  });

  $effect(() => {
    input?.focus();
  });

  function close() {
    ui.searchOpen = false;
    // Hand focus back to the canvas so Delete, Enter and Escape act on the selection.
    focusCanvas();
  }

  function jumpTo(n: CanvasNode) {
    board.selected = [n.id];
    focusOn(n);
  }

  function add(payload: Payload) {
    placeAtCenter(payload);
  }

  const actions = $derived.by((): Item[] => {
    const a: Item[] = [];
    if (board.canvas) {
      a.push({ key: 'a:note', group: 'Actions', icon: 'note', title: 'New note', hint: 'N', run: newNoteAtCenter });
      a.push({
        key: 'a:fit',
        group: 'Actions',
        icon: 'fit',
        title: 'Fit canvas to screen',
        hint: '⇧1',
        terms: 'zoom fit all',
        run: () => fitTo($state.snapshot(board.canvas?.nodes ?? []) as CanvasNode[], { animate: true }),
      });
    }
    a.push({
      key: 'a:library',
      group: 'Actions',
      icon: 'library',
      title: ui.libraryOpen ? 'Hide library' : 'Show library',
      hint: 'L',
      terms: 'import bluesky semble skyreader popfeed sources panel',
      run: () => setLibraryOpen(!ui.libraryOpen),
    });
    a.push({ key: 'a:canvas', group: 'Actions', icon: 'plus', title: 'New canvas', terms: 'create board', run: () => createCanvas('Untitled canvas') });
    if (me) a.push({ key: 'a:out', group: 'Actions', icon: 'logout', title: 'Sign out', terms: 'log out logout', run: signOut });
    return a;
  });

  const canvases = $derived(
    board.list
      .filter((c) => !(c.rkey === board.rkey && c.visibility === board.visibility))
      .map(
        (c): Item => ({
          key: `c:${c.visibility}:${c.rkey}`,
          group: 'Canvases',
          icon: c.visibility === 'private' ? 'lock' : 'globe',
          title: c.name,
          sub: `${c.nodeCount} item${c.nodeCount === 1 ? '' : 's'}`,
          terms: 'canvas open switch',
          run: () => openCanvas(c.rkey, c.visibility),
        }),
      ),
  );

  const onThisCanvas = $derived(
    (board.canvas?.nodes ?? []).map((n): Item => {
      const l = nodeLabel(n);
      return { key: `n:${n.id}`, group: 'On this canvas', icon: KIND_ICON[l.kind], title: l.title, sub: l.sub, run: () => jumpTo(n) };
    }),
  );

  const fromLibrary = $derived.by((): Item[] => {
    const all: (Item & { uri: string })[] = [];
    const g = 'Add from your library';
    for (const p of library.posts) {
      all.push({
        key: `p:${p.uri}`,
        uri: p.uri,
        group: g,
        icon: 'bluesky',
        title: p.text || p.external?.title || '(no text)',
        sub: 'Your Bluesky post',
        terms: p.external?.title,
        run: () => add({ kind: 'record', uri: p.uri, cid: p.cid }),
      });
    }
    const semble = library.semble;
    if (semble) {
      for (const c of semble.collections) {
        all.push({
          key: `sc:${c.uri}`,
          uri: c.uri,
          group: g,
          icon: 'semble',
          title: c.name,
          sub: `Semble collection · ${c.cardUris.length} cards`,
          terms: c.description,
          run: () => add({ kind: 'collection', uri: c.uri, cid: c.cid, cardUris: c.cardUris }),
        });
      }
      for (const [uri, card] of semble.cards) {
        all.push({
          key: `s:${uri}`,
          uri,
          group: g,
          icon: 'semble',
          title: (card.kind === 'note' ? card.text : card.title) ?? 'Card',
          sub: ['Semble card', card.site].filter(Boolean).join(' · '),
          terms: card.description,
          run: () => add({ kind: 'record', uri, cid: card.cid }),
        });
      }
    }
    const pf = library.popfeed;
    if (pf) {
      for (const l of pf.lists) {
        all.push({
          key: `pl:${l.uri}`,
          uri: l.uri,
          group: g,
          icon: 'popfeed',
          title: l.name,
          sub: `Popfeed list · ${l.itemUris.length} items`,
          terms: l.description,
          run: () => add({ kind: 'collection', uri: l.uri, cid: l.cid, cardUris: l.itemUris }),
        });
      }
      for (const w of [...pf.reviews, ...pf.items.values()]) {
        all.push({
          key: `pf:${w.uri}`,
          uri: w.uri,
          group: g,
          icon: 'popfeed',
          title: w.title,
          sub: [w.kind === 'review' ? 'Popfeed review' : 'Popfeed', w.type, w.year].filter(Boolean).join(' · '),
          terms: [w.credit, w.spoilers ? '' : w.text].filter(Boolean).join(' '),
          run: () => add({ kind: 'record', uri: w.uri, cid: w.cid }),
        });
      }
    }
    for (const s of library.saves) {
      all.push({
        key: `sv:${s.uri}`,
        uri: s.uri,
        group: g,
        icon: 'skyreader',
        title: s.value.title || s.value.url || 'Untitled',
        sub: ['Skyreader save', s.value.domain].filter(Boolean).join(' · '),
        terms: [s.value.author, s.value.url].filter(Boolean).join(' '),
        run: () => add({ kind: 'space', uri: s.uri }),
      });
    }
    for (const h of library.highlights) {
      all.push({
        key: `h:${h.uri}`,
        uri: h.uri,
        group: g,
        icon: 'highlight',
        title: highlightPassage(h.value),
        sub: ['Highlight', h.value.target?.title].filter(Boolean).join(' · '),
        terms: highlightComment(h.value),
        run: () => add({ kind: 'space', uri: h.uri }),
      });
    }
    const sky = library.highlights.map((h) => ({ uri: h.uri, note: h.value }));
    for (const m of withoutCopies(library.margin, sky)) {
      all.push({
        key: `m:${m.uri}`,
        uri: m.uri,
        group: g,
        icon: 'highlight',
        title: highlightPassage(m.note),
        sub: ['Margin highlight', m.note.target?.title].filter(Boolean).join(' · '),
        terms: highlightComment(m.note),
        run: () => add({ kind: 'record', uri: m.uri }),
      });
    }
    for (const e of library.events) {
      all.push({
        key: `ev:${e.uri}`,
        uri: e.uri,
        group: g,
        icon: 'calendar',
        title: e.event.name,
        sub: ['Event', eventWhen(e.event)].join(' · '),
        terms: [e.event.description, ...e.event.places].filter(Boolean).join(' '),
        run: () => add({ kind: 'record', uri: e.uri, cid: e.cid }),
      });
    }
    for (const a of library.articles) {
      all.push({
        key: `a:${a.uri}`,
        uri: a.uri,
        group: g,
        icon: 'article',
        title: a.title,
        sub: ['Your article', a.site].filter(Boolean).join(' · '),
        terms: a.description,
        run: () => add({ kind: 'record', uri: a.uri, cid: a.cid }),
      });
    }
    for (const b of library.books ?? []) {
      all.push({
        key: `b:${b.uri}`,
        uri: b.uri,
        group: g,
        icon: 'book',
        title: b.title,
        sub: ['Bookhive', bookLine(b)].filter(Boolean).join(' · '),
        terms: b.review,
        run: () => add({ kind: 'record', uri: b.uri, cid: b.cid }),
      });
    }
    // Things already placed show under "On this canvas" instead.
    return all.filter((item) => !onCanvas(item.uri));
  });

  /** Every word must appear somewhere; earlier and title matches rank higher. */
  function score(item: Item, words: string[]): number {
    const title = item.title.toLowerCase();
    const all = `${title} ${item.sub ?? ''} ${item.terms ?? ''}`.toLowerCase();
    let s = 0;
    for (const w of words) {
      const i = all.indexOf(w);
      if (i < 0) return -1;
      const t = title.indexOf(w);
      s += t === 0 ? 30 : t > 0 && /\W/.test(title[t - 1]) ? 20 : t >= 0 ? 10 : 2;
    }
    return s;
  }

  function top(items: Item[], words: string[], n: number) {
    if (!words.length) return items.slice(0, n);
    return items
      .map((item) => ({ item, s: score(item, words) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, n)
      .map((x) => x.item);
  }

  const results = $derived.by(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [...actions, ...top(canvases, words, 5)];
    return [...top(onThisCanvas, words, 6), ...top(fromLibrary, words, 8), ...top(canvases, words, 4), ...top(actions, words, 4)];
  });

  const loading = $derived(library.postsLoading || library.sembleLoading || library.skyLoading || library.articlesLoading || library.booksLoading || library.popfeedLoading);

  $effect(() => {
    void query;
    active = 0;
  });

  $effect(() => {
    list?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  });

  function choose(item: Item | undefined) {
    if (!item) return;
    close();
    void item.run();
  }

  function onKey(e: KeyboardEvent) {
    // Enter during IME composition confirms a candidate, not a result.
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      active = Math.min(results.length - 1, active + 1);
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      active = Math.max(0, active - 1);
      e.preventDefault();
    } else if (e.key === 'Enter') {
      choose(results[active]);
      e.preventDefault();
    } else if (e.key === 'Escape') {
      close();
      e.preventDefault();
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="scrim" onpointerdown={close}>
  <div class="palette" role="dialog" tabindex="-1" aria-modal="true" aria-label="Search" onpointerdown={(e) => e.stopPropagation()}>
    <label class="field">
      <Icon name="search" size={18} />
      <input
        bind:this={input}
        bind:value={query}
        onkeydown={onKey}
        placeholder="Search this canvas, your library, canvases and actions"
        role="combobox"
        aria-expanded="true"
        aria-controls="search-results"
        aria-activedescendant={results[active] ? `sr-${active}` : undefined}
        autocomplete="off"
        spellcheck="false"
      />
      {#if loading}<span class="spin" aria-label="Loading your library"></span>{/if}
      <kbd>Esc</kbd>
    </label>
    <div class="results" id="search-results" role="listbox" bind:this={list}>
      {#each results as item, i (item.key)}
        {#if i === 0 || results[i - 1].group !== item.group}
          <div class="group">{item.group}</div>
        {/if}
        <div
          id="sr-{i}"
          data-i={i}
          class="row"
          class:active={i === active}
          role="option"
          aria-selected={i === active}
          tabindex="-1"
          onpointermove={() => (active = i)}
          onclick={() => choose(item)}
        >
          <span class="ico"><Icon name={item.icon} size={16} /></span>
          <span class="text">
            <span class="title">{item.title}</span>
            {#if item.sub}<span class="sub">{item.sub}</span>{/if}
          </span>
          {#if item.hint}<span class="hint">{item.hint}</span>{/if}
        </div>
      {:else}
        <div class="none">{loading ? 'Searching your library…' : `Nothing matches “${query.trim()}”.`}</div>
      {/each}
    </div>
    <footer>
      <span><kbd>↑</kbd><kbd>↓</kbd> to move</span>
      <span><kbd>↵</kbd> to {results[active]?.group === 'On this canvas' ? 'jump to it' : results[active]?.group === 'Add from your library' ? 'add it' : 'open'}</span>
    </footer>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    background: rgb(20 24 40 / 0.18);
    display: flex;
    justify-content: center;
    align-items: flex-start;
    padding-top: 12vh;
    z-index: 100;
    animation: fade 0.12s ease-out;
  }
  .palette {
    width: min(620px, calc(100vw - 24px));
    max-height: 70vh;
    display: flex;
    flex-direction: column;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 16px;
    box-shadow: var(--shadow-lg);
    overflow: hidden;
    animation: pop 0.14s ease-out;
  }
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    border-bottom: 1px solid var(--line);
    color: var(--muted);
  }
  .field input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 16px;
    padding: 16px 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--ink);
  }
  .results {
    overflow-y: auto;
    padding: 6px;
  }
  .group {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    padding: 10px 10px 4px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 9px;
    cursor: pointer;
  }
  .row.active {
    background: var(--accent-soft);
  }
  .ico {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--hover);
    color: var(--ink-soft);
    flex: none;
  }
  .row.active .ico {
    background: var(--paper);
    color: var(--accent-ink);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .title,
  .sub {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title {
    font-size: 14px;
  }
  .sub {
    font-size: 12px;
    color: var(--muted);
  }
  .hint {
    font-size: 11px;
    color: var(--muted);
    flex: none;
  }
  .none {
    padding: 22px;
    text-align: center;
    color: var(--muted);
    font-size: 14px;
  }
  footer {
    display: flex;
    gap: 16px;
    padding: 8px 14px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
  }
  footer kbd {
    margin-right: 2px;
  }
  .spin {
    width: 14px;
    height: 14px;
    border: 2px solid var(--line);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @keyframes fade {
    from {
      opacity: 0;
    }
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-6px) scale(0.98);
    }
  }
</style>
