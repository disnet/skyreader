<script lang="ts">
  import type { CanvasNode } from '../lib/canvas/model';
  import { CANVAS_REF, GROUP, isRef, LINK, NOTE, NOTE_TEXT_MAX, RECORD_REF } from '../lib/canvas/model';
  import { recordBrowserUrl, recordGlance } from '../lib/sources/generic';
  import BookCard from './BookCard.svelte';
  import CanvasCard from './CanvasCard.svelte';
  import LinkCard from './LinkCard.svelte';
  import CompactCard from './CompactCard.svelte';
  import EventCard from './EventCard.svelte';
  import TangledCard from './TangledCard.svelte';
  import PopfeedBody from './PopfeedBody.svelte';
  import { reveal, showInArticle, type RevealResult } from '../lib/canvas/reveal.svelte';
  import { findPassage } from '../lib/sources/passage';
  import { articleBlocks, resolved, retryFailed, saveFile, saveFileUrl, saveText, type View } from '../lib/canvas/resolve.svelte';
  import { updateNode } from '../lib/canvas/store.svelte';
  import { isLinkLike } from '../lib/atproto/fromUrl';
  import { noteToCard, takeCaret, ui } from '../lib/ui.svelte';
  import { connectSkyreader } from '../lib/atproto/auth.svelte';
  import { fileName, fileSize, fileType, highlightComment, highlightPassage } from '../lib/sources/skyreader';
  import { readerFragment } from '../lib/sources/readerHtml';
  import { fromMarkdown, renderBlocks } from '../lib/sources/articleBody';
  import NoteEditor from './NoteEditor.svelte';
  import { decorateMentions, openMention } from '../lib/notes/mentions';
  import { relativeTime } from '../lib/time';
  import { articleHighlights, type ArticleHighlight } from '../lib/sources/articleHighlights';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { clearMarks, highlightOnCanvas, popOut, popOutAll, setMarks } from '../lib/canvas/popout';

  let { node, editing = $bindable(false) }: { node: CanvasNode; editing?: boolean } = $props();

  /** How much the card shows (presets.svelte.ts): small is a title line, medium adds the summary. */
  const preset = $derived(node.preset ?? 'large');
  const large = $derived(preset === 'large');

  type Compact = { thumb?: string; shape?: 'square' | 'round' | 'cover'; title: string; href?: string; sub?: string };
  /** What a card shows at its small preset, for the kinds drawn here (the others have their own components). */
  function compact(v: View): Compact {
    switch (v.type) {
      case 'post':
        return {
          thumb: v.post.author.avatar,
          shape: 'round',
          title: v.post.text || v.post.external?.title || (v.post.images.length ? 'Image' : 'Post'),
          href: v.post.url,
          sub: [`@${v.post.author.handle}`, relativeTime(v.post.createdAt)].filter(Boolean).join(' · '),
        };
      case 'profile':
        return { thumb: v.profile.avatar, shape: 'round', title: v.profile.displayName || v.profile.handle, href: v.profile.url, sub: `@${v.profile.handle}` };
      case 'card':
        return v.card.kind === 'note'
          ? { title: v.card.text || v.card.title, sub: 'Semble note' }
          : { thumb: v.card.image, title: v.card.title, href: v.card.url, sub: v.card.site };
      case 'save':
        return {
          thumb: v.save.image,
          title: v.save.title || v.save.url || 'Untitled',
          href: v.save.url || undefined,
          sub: [v.save.domain, v.save.wordCount ? `${Math.max(1, Math.round(v.save.wordCount / 230))} min` : ''].filter(Boolean).join(' · ') || undefined,
        };
      case 'article':
        return { thumb: v.article.cover, title: v.article.title, href: v.article.url, sub: [v.article.site, relativeTime(v.article.publishedAt)].filter(Boolean).join(' · ') || undefined };
      case 'highlight':
        return { title: highlightPassage(v.note) || highlightComment(v.note) || 'Highlight', sub: v.note.target?.title || v.note.target?.source };
      case 'record': {
        const g = recordGlance(v.value);
        return g.title ? { title: g.title, href: g.url, sub: v.collection } : { title: g.text || v.collection, sub: g.text ? v.collection : undefined };
      }
      default:
        return { title: '' };
    }
  }

  const r = $derived(isRef(node.content) ? resolved(node.content.uri) : null);
  // An article's text: inline in its record, or fetched from its content blob.
  const ab = $derived(large && r?.state === 'ok' && r.view.type === 'article' ? articleBlocks(r.view.article) : null);
  // A Skyreader save's article text, fetched once the save itself has drawn.
  const t = $derived(
    large && isRef(node.content) && r?.state === 'ok' && r.view.type === 'save' ? saveText(node.content.uri) : null,
  );
  // The save's PDF or EPUB, when Skyreader keeps one. Only its record loads here; the bytes wait for a click.
  const f = $derived(
    large && isRef(node.content) && r?.state === 'ok' && r.view.type === 'save' ? saveFile(node.content.uri) : null,
  );
  const file = $derived(f?.state === 'ok' ? f.file : null);
  const kindOfFile = $derived(file ? fileType(file) : null);
  // Asked for the file on this card: a PDF shows in place of the text, an EPUB offers a download.
  let wantFile = $state(false);
  const fu = $derived(wantFile && file && isRef(node.content) ? saveFileUrl(node.content.uri, file) : null);
  const showPdf = $derived(wantFile && kindOfFile === 'application/pdf');
  let pdfActive = $state(false);
  // Your Skyreader and Margin highlights on this save's article, drawn in its text.
  const marks = $derived(
    t?.state === 'ok' && r?.state === 'ok' && r.view.type === 'save'
      ? articleHighlights(
          r.view.save.url,
          library.highlights.map((h) => ({ uri: h.uri, note: h.value })),
          library.margin,
        )
      : [],
  );
  let saveEl: HTMLElement | undefined = $state();
  let labelInput: HTMLInputElement | undefined = $state();
  let fulltext: HTMLDivElement | undefined = $state();

  $effect(() => {
    if (editing && labelInput) {
      labelInput.focus();
      labelInput.select();
    }
  });

  $effect(() => {
    if (t?.state !== 'ok') return;
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });

  // Where each highlight sits in the text, for drawing it and for finding the one clicked.
  let found = $state.raw<{ h: ArticleHighlight; range: Range }[]>([]);
  // Found in the text and not on the canvas yet, for "Pop out all".
  const unplaced = $derived(found.filter((f) => !highlightOnCanvas(f.h)).length);
  $effect(() => {
    const el = fulltext;
    const list = marks;
    const key = node.id;
    if (!el || !list.length) {
      found = [];
      clearMarks(key);
      return;
    }
    // A frame after the text is put in, like the reveal below.
    const frame = requestAnimationFrame(() => {
      found = list
        .flatMap((h) => {
          const range = findPassage(el, h.passage);
          return range ? [{ h, range }] : [];
        })
        // In reading order, so "Pop out all" stacks them as they come.
        .sort((a, b) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range));
      setMarks(
        key,
        found.filter((f) => !f.h.comment).map((f) => f.range),
        found.filter((f) => f.h.comment).map((f) => f.range),
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      clearMarks(key);
    };
  });

  /** The highlight under a point on screen, if any. */
  function markAt(x: number, y: number) {
    return found.find((f) => [...f.range.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom));
  }

  let overMark = $state(false);
  let pop = $state<{ h: ArticleHighlight; lineTop: number; lineBottom: number; x: number } | null>(null);
  let popEl: HTMLDivElement | undefined = $state();
  // Whether the open highlight is on the canvas already, so the button says where it goes.
  const popPlaced = $derived(pop ? !!highlightOnCanvas(pop.h) : false);

  function onTextClick(e: MouseEvent) {
    if ((e.target as Element).closest?.('a')) return;
    // Selecting text isn't a click on a highlight.
    const sel = getSelection();
    if (sel && !sel.isCollapsed) {
      pop = null;
      return;
    }
    const hit = markAt(e.clientX, e.clientY);
    const card = saveEl;
    if (!hit || !card) {
      pop = null;
      return;
    }
    const line = [...hit.range.getClientRects()].find(
      (b) => e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom,
    )!;
    const box = card.getBoundingClientRect();
    // The card is scaled with the canvas; work in its own pixels.
    const scale = box.height / card.offsetHeight || 1;
    pop = {
      h: hit.h,
      lineTop: (line.top - box.top) / scale,
      lineBottom: (line.bottom - box.top) / scale,
      x: (e.clientX - box.left) / scale,
    };
  }

  // Place the control under the clicked line, or above it when it won't fit below, inside the card.
  $effect(() => {
    const el = popEl;
    const card = saveEl;
    if (!pop || !el || !card) return;
    const h = el.offsetHeight;
    const w = el.offsetWidth;
    const below = pop.lineBottom + 6;
    const top = below + h <= card.offsetHeight - 4 ? below : Math.max(4, pop.lineTop - 6 - h);
    el.style.top = `${top}px`;
    el.style.left = `${Math.max(4, Math.min(pop.x - 40, card.offsetWidth - w - 4))}px`;
  });

  // Close the control on a press anywhere outside it.
  $effect(() => {
    if (!pop) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!popEl?.contains(target) && !fulltext?.contains(target)) pop = null;
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  });

  // "Show in article" asked for a passage in this save: scroll its text there and mark it, once per request.
  let handled = 0;
  // The passage is in the text, so a save showing its PDF goes back to the text first.
  $effect(() => {
    const want = reveal.current;
    if (want && want.nodeId === node.id && showPdf) wantFile = false;
  });
  $effect(() => {
    const want = reveal.current;
    const el = fulltext;
    if (!want || want.nodeId !== node.id || want.n === handled) return;
    // No text shown at this size: drop the request rather than act on it later.
    if (!large) {
      reveal.current = null;
      return;
    }
    if (t?.state !== 'ok' || !el) return;
    // Wait a frame so freshly inserted text has laid out.
    const frame = requestAnimationFrame(() => {
      handled = want.n;
      if (reveal.current === want) reveal.current = null;
      const range = findPassage(el, want.passage);
      if (!range) return;
      // The card is scaled with the canvas; convert screen pixels to the element's own.
      const box = el.getBoundingClientRect();
      const scale = box.height / el.offsetHeight || 1;
      const top = (range.getBoundingClientRect().top - box.top) / scale;
      el.scrollTo({ top: el.scrollTop + top - el.clientHeight / 4, behavior: 'smooth' });
      if (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined') {
        CSS.highlights.set('epsilon-passage', new Highlight(range));
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  let revealNote = $state<RevealResult | 'working' | null>(null);
  async function onShowInArticle(note: Parameters<typeof showInArticle>[1]) {
    revealNote = 'working';
    try {
      revealNote = await showInArticle(node.id, note);
    } catch {
      revealNote = 'error';
    }
    if (revealNote === 'shown') revealNote = null;
  }
</script>

{#if node.content.$type === NOTE}
  {#if editing}
    <NoteEditor
      class="note-card-editor"
      text={node.content.text}
      nodeId={node.id}
      placeholder="Write, or type @ to mention a card"
      label="Note"
      maxLength={NOTE_TEXT_MAX}
      caretAt={() => takeCaret(node.id)}
      onchange={(text) => updateNode(node.id, { content: { ...node.content, text } as typeof node.content })}
      onblur={() => (editing = false)}
    />
  {:else}
    <!-- A note that is only an address stays plain: it's offered as a link card instead. -->
    {@const blocks = isLinkLike(node.content.text) ? [] : fromMarkdown(node.content.text, { note: true })}
    {#if blocks.length}
      <!-- The note's Markdown, built as plain DOM (renderBlocks), never parsed as HTML.
           A left press on a link follows it instead of starting a drag (right presses still
           open the menu or pan); the second click of a double-click edits the note
           instead of opening the link again. -->
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="note md"
        onpointerdown={(e) => {
          if (e.button === 0 && (e.target as Element).closest?.('a')) e.stopPropagation();
        }}
        onclick={(e) => {
          const a = (e.target as Element).closest?.('a');
          if (e.detail > 1 && a) e.preventDefault();
          else if (a instanceof HTMLElement && a.dataset.mention) openMention(a.dataset.mention, node.id);
        }}
        {@attach (el) => {
          el.replaceChildren(renderBlocks(blocks));
          decorateMentions(el);
        }}
      ></div>
    {:else}
      <div class="note">{node.content.text || 'Double-click to write'}</div>
    {/if}
    {#if isLinkLike(node.content.text)}
      <button
        class="to-card"
        disabled={ui.linksPending > 0}
        title="Replace this note with a card for the link"
        onpointerdown={(e) => e.stopPropagation()}
        ondblclick={(e) => e.stopPropagation()}
        onclick={(e) => {
          e.stopPropagation();
          noteToCard(node.id);
        }}>{ui.linksPending > 0 ? 'Adding…' : 'Make link card'}</button
      >
    {/if}
  {/if}
{:else if node.content.$type === GROUP}
  <div class="group-title">
    {#if editing}
      <input
        bind:this={labelInput}
        class="group-edit"
        value={node.content.label ?? ''}
        placeholder="Name this group"
        maxlength="64"
        oninput={(e) => updateNode(node.id, { content: { ...node.content, label: e.currentTarget.value } as typeof node.content })}
        onblur={() => (editing = false)}
        onkeydown={(e) => {
          if (e.key === 'Escape' || e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
          e.stopPropagation();
        }}
        onpointerdown={(e) => e.stopPropagation()}
      />
    {:else}
      <strong class:placeholder={!node.content.label}>{node.content.label || 'Untitled group'}</strong>
    {/if}
  </div>
{:else if node.content.$type === CANVAS_REF}
  <CanvasCard rkey={node.content.rkey} />
{:else if node.content.$type === LINK}
  <LinkCard url={node.content.url} {preset} />
{:else if !r || r.state === 'loading'}
  <div class="muted pad">Loading…</div>
{:else if r.state === 'error'}
  <div class="pad err">
    <div class="kind">Couldn’t load</div>
    <div>{r.message}</div>
    {#if r.needsSkyreader}
      <button class="link" onclick={() => connectSkyreader()} onpointerdown={(e) => e.stopPropagation()}>Connect Skyreader</button>
    {:else}
      <button class="link" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
    {/if}
  </div>
{:else}
  {@const v = r.view}
  {#if preset === 'small' && ['post', 'profile', 'card', 'save', 'article', 'highlight', 'record'].includes(v.type)}
    {@const c = compact(v)}
    <CompactCard thumb={c.thumb} shape={c.shape} title={c.title} href={c.href} sub={c.sub} />
  {:else if v.type === 'post'}
    <article class="pad post">
      <header>
        {#if v.post.author.avatar}<img class="avatar" src={v.post.author.avatar} alt="" />{/if}
        <span class="name">{v.post.author.displayName || v.post.author.handle}</span>
        <span class="muted">@{v.post.author.handle}</span>
        <a class="muted when" href={v.post.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}
          >{relativeTime(v.post.createdAt)}</a
        >
      </header>
      <p class="text">{v.post.text}</p>
      {#if large && v.post.images.length}
        <div class="images">
          {#each v.post.images.slice(0, 4) as img}<img src={img.thumb} alt={img.alt} draggable="false" />{/each}
        </div>
      {/if}
      {#if v.post.external}
        <a class="ext" href={v.post.external.uri} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>
          <strong>{v.post.external.title || v.post.external.uri}</strong>
          {#if v.post.external.description}<span class="muted">{v.post.external.description}</span>{/if}
        </a>
      {/if}
      {#if v.post.quote}
        <blockquote><span class="muted">@{v.post.quote.handle}</span> {v.post.quote.text}</blockquote>
      {/if}
    </article>
  {:else if v.type === 'profile'}
    <article class="pad profile">
      <header>
        {#if v.profile.avatar}<img class="avatar big" src={v.profile.avatar} alt="" draggable="false" />{/if}
        <div class="who">
          <a class="name" href={v.profile.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}
            >{v.profile.displayName || v.profile.handle}</a
          >
          <span class="muted">@{v.profile.handle}{v.profile.followersCount != null ? ` · ${v.profile.followersCount.toLocaleString()} followers` : ''}</span>
        </div>
      </header>
      {#if v.profile.description}<p class="text">{v.profile.description}</p>{/if}
    </article>
  {:else if v.type === 'card'}
    <article class="pad card">
      <div class="kind">Semble {v.card.kind === 'note' ? 'note' : 'card'}</div>
      {#if v.card.kind === 'note'}
        <p class="text">{v.card.text}</p>
      {:else}
        {#if large && v.card.image}<img class="hero" src={v.card.image} alt="" draggable="false" />{/if}
        <a class="title" href={v.card.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{v.card.title}</a>
        {#if v.card.site}<div class="muted">{v.card.site}</div>{/if}
        {#if v.card.description}<p class="desc">{v.card.description}</p>{/if}
      {/if}
    </article>
  {:else if v.type === 'collection'}
    <div class="frame-title">
      <span class="kind">Semble collection</span>
      <strong>{v.name}</strong>
      {#if v.description}<span class="muted">{v.description}</span>{/if}
    </div>
  {:else if v.type === 'popfeed'}
    <PopfeedBody work={v.work} {preset} />
  {:else if v.type === 'popfeedList'}
    <PopfeedBody list={v.list} />
  {:else if v.type === 'save'}
    <article class="pad save" bind:this={saveEl}>
      <div class="kind">Skyreader save</div>
      {#if v.save.url}
        <a class="title" href={v.save.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{v.save.title || v.save.url}</a>
      {:else}
        <strong class="title">{v.save.title || 'Untitled'}</strong>
      {/if}
      <div class="muted">
        {[v.save.author, v.save.domain].filter(Boolean).join(' · ')}
        {#if v.save.wordCount}· {Math.max(1, Math.round(v.save.wordCount / 230))} min{/if}
      </div>
      {#if !large}
        {#if v.save.description}<p class="desc">{v.save.description}</p>{/if}
      {:else}
      {#if file && kindOfFile}
        <div class="filebar" onpointerdown={(e) => e.stopPropagation()} role="toolbar" aria-label="File" tabindex="-1">
          <span class="filetag">{kindOfFile === 'application/pdf' ? 'PDF' : 'EPUB'}</span>
          {#if file.size}<span class="muted">{fileSize(file.size)}</span>{/if}
          {#if kindOfFile === 'application/pdf'}
            <button class="link" onclick={() => (wantFile = !wantFile)}>{showPdf ? 'Show text' : 'Show PDF'}</button>
          {:else if !wantFile}
            <button class="link" onclick={() => (wantFile = true)}>Get EPUB</button>
          {/if}
          {#if wantFile && !showPdf && fu?.state === 'loading'}
            <span class="muted">Loading…</span>
          {:else if wantFile && !showPdf && fu?.state === 'error'}
            <span class="muted">Couldn’t load it ({fu.message})</span>
            <button class="link" onclick={() => retryFailed()}>Retry</button>
          {/if}
          {#if fu?.state === 'ok' && wantFile}
            <a class="link" href={fu.url} target="_blank" rel="noreferrer" download={kindOfFile === 'application/pdf' ? undefined : fileName(file, v.save.title)}
              >{kindOfFile === 'application/pdf' ? 'Open in new tab' : 'Download'}</a
            >
          {/if}
        </div>
      {/if}
      {#if !showPdf && t?.state === 'ok' && unplaced > 0}
        <button
          class="link popall"
          disabled={library.marginLoading || library.skyLoading}
          title={library.marginLoading || library.skyLoading ? 'Still loading your highlights' : undefined}
          onclick={() => popOutAll(node.id, found.map((f) => f.h))} onpointerdown={(e) => e.stopPropagation()}
          >Pop out {unplaced === 1 ? 'the highlight' : `all ${unplaced} highlights`}</button
        >
      {/if}
      {#if showPdf}
        {#if fu?.state === 'ok'}
          <!-- The browser's own PDF viewer. It would swallow the canvas's wheel and pinch, so a cover keeps
               them on the canvas until you click into the PDF, and comes back when the pointer leaves. -->
          <div class="pdf-wrap" role="presentation" onpointerleave={() => (pdfActive = false)}>
            <iframe class="pdf" class:active={pdfActive} src={fu.url} title={v.save.title || 'PDF'}></iframe>
            {#if !pdfActive}
              <button
                class="pdf-cover"
                aria-label="Read the PDF"
                onpointerdown={(e) => e.stopPropagation()}
                onclick={() => (pdfActive = true)}><span>Click to read</span></button
              >
            {/if}
          </div>
        {:else if fu?.state === 'error'}
          <div class="muted textnote">
            Couldn’t load the PDF ({fu.message})
            <button class="link" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
          </div>
        {:else}
          <div class="muted textnote">Loading PDF…</div>
        {/if}
      {:else if t?.state === 'ok'}
        <!-- Its own pointer events: drag the scrollbar, select text, scroll by touch. Move the card by its title.
             Clicking a highlight opens a control to pop it out. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
        <div
          class="fulltext"
          class:over-mark={overMark}
          bind:this={fulltext}
          onclick={onTextClick}
          onpointermove={(e) => (overMark = found.length > 0 && !!markAt(e.clientX, e.clientY))}
          onscroll={() => (pop = null)}
          data-scrollable
          role="document"
          onpointerdown={(e) => e.stopPropagation()}
          {@attach (el) => el.replaceChildren(readerFragment(t.html))}
        ></div>
        {#if pop}
          {@const p = pop}
          <div
            class="mark-pop"
            bind:this={popEl}
            role="dialog"
            tabindex="-1"
            aria-label="Highlight"
            onpointerdown={(e) => e.stopPropagation()}
          >
            {#if p.h.comment}<p class="pop-comment">{p.h.comment}</p>{/if}
            <div class="pop-row">
              <span class="muted">{p.h.from === 'margin' ? 'Margin' : 'Skyreader'} highlight</span>
              <button
                class="pop-btn"
                onclick={() => {
                  popOut(node.id, p.h, p.lineTop);
                  pop = null;
                }}>{popPlaced ? 'Show on canvas' : 'Pop out'}</button
              >
              <button class="pop-close" aria-label="Close" onclick={() => (pop = null)}>×</button>
            </div>
          </div>
        {/if}
      {:else}
        {#if v.save.description}<p class="desc">{v.save.description}</p>{/if}
        {#if t?.state === 'loading'}<div class="muted textnote">Loading text…</div>{/if}
        {#if t?.state === 'error'}
          <div class="muted textnote">
            Couldn’t load the text ({t.message})
            <button class="link" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
          </div>
        {/if}
      {/if}
      {/if}
    </article>
  {:else if v.type === 'event'}
    <EventCard event={v.event} {preset} />
  {:else if v.type === 'article'}
    {@const a = v.article}
    <article class="pad save longform">
      <div class="kind">{[a.draft ? 'Draft' : 'Article', a.site].filter(Boolean).join(' · ')}</div>
      {#if large && a.cover}<img class="hero" src={a.cover} alt="" draggable="false" />{/if}
      {#if a.url}
        <a class="title" href={a.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{a.title}</a>
      {:else}
        <strong class="title">{a.title}</strong>
      {/if}
      <div class="muted">
        {[relativeTime(a.publishedAt), a.words ? `${Math.max(1, Math.round(a.words / 230))} min` : ''].filter(Boolean).join(' · ')}
      </div>
      {#if a.description}<p class="desc">{a.description}</p>{/if}
      {#if !large}
        <!-- Medium: the summary only. -->
      {:else if ab?.state === 'loading'}
        <div class="muted textnote">Loading the full text…</div>
      {:else if ab?.state === 'error'}
        <div class="muted textnote">
          Couldn’t load the full text ({ab.message})
          <button class="link" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
        </div>
      {/if}
      {#if large && (ab?.state === 'ok' ? ab.blocks : a.blocks).length}
        {@const blocks = ab?.state === 'ok' ? ab.blocks : a.blocks}
        <!-- Scrolls and selects on its own, like a save's text. Move the card by its title.
             Built from the record's blocks as plain DOM (renderBlocks), never parsed as HTML.
             Until a content blob loads (or if it fails) this is the record's plain text. -->
        <div
          class="fulltext"
          data-scrollable
          role="document"
          onpointerdown={(e) => e.stopPropagation()}
          {@attach (el) => el.replaceChildren(renderBlocks(blocks))}
        ></div>
      {/if}
    </article>
  {:else if v.type === 'highlight'}
    <article class="pad highlight">
      <div class="kind">Highlight</div>
      <blockquote>{highlightPassage(v.note)}</blockquote>
      {#if highlightComment(v.note)}<p class="text">{highlightComment(v.note)}</p>{/if}
      {#if large && v.note.target?.source}
        <a class="muted src" href={v.note.target.source} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}
          >{v.note.target.title || v.note.target.source}</a
        >
        {#if highlightPassage(v.note)}
          <button
            class="link show"
            disabled={revealNote === 'working'}
            onclick={() => onShowInArticle(v.note)}
            onpointerdown={(e) => e.stopPropagation()}>{revealNote === 'working' ? 'Finding the article…' : 'Show in article'}</button
          >
          {#if revealNote === 'not-saved'}
            <div class="muted">This article isn’t in your Skyreader saves.</div>
          {:else if revealNote === 'error'}
            <div class="muted">Couldn’t read your Skyreader saves. Try again in a moment.</div>
          {:else if revealNote === 'needs-skyreader'}
            <div class="muted">
              <button class="link" onclick={() => connectSkyreader()} onpointerdown={(e) => e.stopPropagation()}>Connect Skyreader</button> to open it.
            </div>
          {/if}
        {/if}
      {/if}
    </article>
  {:else if v.type === 'tangled'}
    <TangledCard item={v.item} {preset} />
  {:else if v.type === 'book'}
    <BookCard book={v.book} {preset} />
  {:else}
    {@const g = recordGlance(v.value)}
    <div class="pad generic" data-scrollable>
      <div class="kind">{v.collection}</div>
      {#if g.title}
        {#if g.url}
          <a class="title" href={g.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{g.title}</a>
        {:else}
          <div class="title">{g.title}</div>
        {/if}
      {/if}
      {#if g.text}<p class="desc">{g.text}</p>{/if}
      {#if large && isRef(node.content) && node.content.$type === RECORD_REF}
        <a class="muted" href={recordBrowserUrl(node.content.uri)} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>View record</a>
      {/if}
      {#if large && !g.title && !g.text}<pre>{JSON.stringify(v.value, null, 2)}</pre>{/if}
    </div>
  {/if}
{/if}

<style>
  .pad {
    padding: 10px 12px;
  }
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  .kind {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin-bottom: 4px;
  }
  .err {
    color: var(--danger);
    font-size: 13px;
  }
  .link {
    margin-top: 6px;
    background: none;
    border: 0;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
  }
  .note {
    padding: 12px 14px;
    white-space: pre-wrap;
    font-size: 15px;
    line-height: 1.35;
    height: 100%;
    box-sizing: border-box;
  }
  /* On the one selected note, its text shows it's for writing: a click there puts the caret in. */
  :global(.node.live) .note > :global(*) {
    cursor: text;
  }
  .to-card {
    position: absolute;
    right: 8px;
    bottom: 8px;
    font: inherit;
    font-size: 12px;
    padding: 3px 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink-soft);
    cursor: pointer;
  }
  .to-card:hover {
    color: var(--accent);
  }
  :global(.note-card-editor) {
    height: 100%;
    overflow-y: auto;
  }
  :global(.note-card-editor .note-editor) {
    min-height: 100%;
    box-sizing: border-box;
    padding: 12px 14px;
    font-size: 15px;
    line-height: 1.35;
  }
  .text {
    margin: 6px 0;
    white-space: pre-wrap;
    font-size: 14px;
    line-height: 1.35;
  }
  .post header {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .avatar {
    width: 22px;
    height: 22px;
    border-radius: 50%;
  }
  .name {
    font-weight: 600;
    font-size: 13px;
  }
  .profile header {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .avatar.big {
    width: 40px;
    height: 40px;
    flex: none;
  }
  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .who .name {
    font-size: 15px;
    color: inherit;
    text-decoration: none;
  }
  .when {
    margin-left: auto;
  }
  .images {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(80px, 1fr));
    gap: 4px;
  }
  .images img {
    width: 100%;
    aspect-ratio: 1;
    object-fit: cover;
    border-radius: 6px;
  }
  .ext {
    display: block;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 6px 8px;
    font-size: 13px;
    color: inherit;
    text-decoration: none;
    margin-top: 6px;
  }
  .ext span {
    display: block;
  }
  blockquote {
    margin: 6px 0;
    padding-left: 8px;
    border-left: 3px solid var(--accent-soft);
    font-size: 13px;
    white-space: pre-wrap;
  }
  .highlight blockquote {
    font-size: 14px;
    font-style: italic;
  }
  .title {
    display: block;
    font-weight: 600;
    font-size: 14px;
    color: inherit;
    text-decoration: none;
    line-height: 1.3;
  }
  a.title:hover {
    text-decoration: underline;
  }
  .desc {
    font-size: 13px;
    margin: 6px 0 0;
    color: var(--ink-soft);
  }
  .hero {
    width: 100%;
    max-height: 90px;
    object-fit: cover;
    border-radius: 6px;
    margin-bottom: 6px;
  }
  .save {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
  }
  .filebar {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 4px;
    cursor: auto;
  }
  .filebar .link {
    margin-top: 0;
    font-size: 12px;
  }
  .filetag {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--line);
    color: var(--ink-soft);
  }
  .pdf-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    margin-top: 8px;
  }
  .pdf {
    display: block;
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    border: 1px solid var(--line);
    border-radius: 4px;
    background: #fff;
    pointer-events: none;
  }
  .pdf.active {
    pointer-events: auto;
  }
  .pdf-cover {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    padding: 0 0 10px;
    background: transparent;
    border: 0;
    cursor: pointer;
    font: inherit;
  }
  .pdf-cover span {
    font-size: 12px;
    padding: 3px 8px;
    border-radius: 10px;
    background: var(--paper);
    border: 1px solid var(--line);
    color: var(--ink-soft);
    opacity: 0;
    transition: opacity 0.15s;
  }
  .pdf-cover:hover span,
  .pdf-cover:focus-visible span {
    opacity: 1;
  }
  .fulltext {
    flex: 1;
    min-height: 0;
    overflow: auto;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    font-size: 13px;
    line-height: 1.45;
    color: var(--ink-soft);
    overflow-wrap: anywhere;
    touch-action: pan-y;
    cursor: auto;
    user-select: text;
  }
  .fulltext :global(:is(p, ul, ol, blockquote, pre, figure, table)) {
    margin: 0 0 0.7em;
  }
  .fulltext :global(:is(h1, h2, h3, h4, h5, h6)) {
    font-size: 14px;
    margin: 0.9em 0 0.4em;
    color: var(--ink);
  }
  .fulltext :global(:is(ul, ol)) {
    padding-left: 1.3em;
  }
  .fulltext :global(pre) {
    white-space: pre-wrap;
    font-size: 12px;
  }
  .fulltext :global(a) {
    color: var(--accent);
  }
  .longform .fulltext :global(:is(p, li, td, th, aside)) {
    white-space: pre-line;
  }
  .longform .fulltext :global(figure) {
    margin: 0 0 0.8em;
  }
  .longform .fulltext :global(img) {
    display: block;
    max-width: 100%;
    height: auto;
    border-radius: 4px;
  }
  .longform .fulltext :global(figcaption),
  .longform .fulltext :global(.img-alt) {
    font-size: 12px;
    color: var(--muted);
    margin-top: 3px;
  }
  .longform .fulltext :global(blockquote) {
    margin-left: 0;
    padding-left: 10px;
    border-left: 3px solid var(--line);
  }
  .longform .fulltext :global(blockquote > :last-child) {
    margin-bottom: 0;
  }
  .longform .fulltext :global(code) {
    font-size: 12px;
    background: var(--hover);
    padding: 0 3px;
    border-radius: 3px;
  }
  .longform .fulltext :global(pre) {
    background: var(--hover);
    padding: 6px 8px;
    border-radius: 4px;
    overflow-x: auto;
  }
  .longform .fulltext :global(pre code) {
    background: none;
    padding: 0;
  }
  .longform .fulltext :global(hr) {
    border: 0;
    border-top: 1px solid var(--line);
    margin: 1em 0;
  }
  .longform .fulltext :global(li) {
    margin: 0.2em 0;
  }
  .longform .fulltext :global(li.task) {
    list-style: none;
    margin-left: -1.1em;
  }
  .longform .fulltext :global(table) {
    border-collapse: collapse;
    font-size: 12px;
  }
  .longform .fulltext :global(:is(td, th)) {
    border: 1px solid var(--line);
    padding: 3px 6px;
    text-align: left;
    vertical-align: top;
  }
  .longform .fulltext :global(.callout) {
    background: var(--hover);
    border-radius: 6px;
    padding: 6px 8px;
    margin: 0 0 0.7em;
  }
  .longform .fulltext :global(a.bookmark) {
    display: block;
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 6px 8px;
    margin: 0 0 0.7em;
    text-decoration: none;
    color: inherit;
  }
  .longform .fulltext :global(a.bookmark span) {
    display: block;
    font-size: 12px;
    color: var(--muted);
  }
  .longform .fulltext :global(mark) {
    background: rgba(255, 220, 80, 0.5);
    color: inherit;
  }
  .textnote {
    margin-top: 6px;
  }
  .src {
    display: block;
    margin-top: 4px;
  }
  .show {
    display: block;
    font-size: 12px;
  }
  .show:disabled {
    color: var(--muted);
    cursor: default;
    text-decoration: none;
  }
  .fulltext.over-mark {
    cursor: pointer;
  }
  .fulltext::highlight(epsilon-mark),
  .fulltext::highlight(epsilon-mark-note) {
    background: rgba(255, 220, 80, 0.38);
    color: inherit;
  }
  .fulltext::highlight(epsilon-mark-note) {
    text-decoration: underline dotted rgba(180, 130, 0, 0.9);
    text-underline-offset: 3px;
  }
  .save {
    position: relative;
  }
  .popall:disabled {
    color: var(--muted);
    cursor: default;
  }
  .popall {
    align-self: flex-start;
    margin-top: 4px;
    font-size: 12px;
  }
  .mark-pop {
    position: absolute;
    z-index: 5;
    width: min(220px, calc(100% - 8px));
    box-sizing: border-box;
    padding: 8px 10px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.14);
    font-size: 12px;
    cursor: auto;
  }
  .pop-comment {
    margin: 0 0 6px;
    font-size: 13px;
    white-space: pre-wrap;
    max-height: 5.2em;
    overflow: auto;
  }
  .pop-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .pop-row .muted {
    flex: 1;
    font-size: 11px;
  }
  .pop-btn {
    font: inherit;
    font-weight: 600;
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  .pop-close {
    font: inherit;
    font-size: 15px;
    line-height: 1;
    padding: 0 2px;
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .fulltext::highlight(epsilon-passage) {
    background: #ffe66b;
    color: var(--ink);
  }
  .group-title {
    padding: 12px 16px;
    height: 44px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
  }
  .group-title {
    cursor: grab;
  }
  .group-title strong {
    font-size: 16px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .group-title .placeholder {
    color: var(--muted);
    font-weight: 500;
  }
  .group-edit {
    font: inherit;
    font-size: 16px;
    font-weight: 600;
    width: 100%;
    border: 0;
    border-bottom: 1.5px solid var(--accent);
    background: transparent;
    outline: none;
    padding: 2px 0;
  }
  .frame-title {
    cursor: grab;
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .frame-title strong {
    font-size: 16px;
  }
  .generic {
    height: 100%;
    box-sizing: border-box;
    overflow: auto;
  }
  .generic .muted {
    display: inline-block;
    margin-top: 6px;
  }
  pre {
    font-size: 11px;
    white-space: pre-wrap;
    margin: 0;
  }
</style>
