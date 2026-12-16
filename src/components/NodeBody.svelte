<script lang="ts">
  import type { CanvasNode } from '../lib/canvas/model';
  import { GROUP, isRef, NOTE } from '../lib/canvas/model';
  import { reveal, showInArticle, type RevealResult } from '../lib/canvas/reveal.svelte';
  import { findPassage } from '../lib/sources/passage';
  import { resolved, retryFailed, saveText } from '../lib/canvas/resolve.svelte';
  import { updateNode } from '../lib/canvas/store.svelte';
  import { connectSkyreader } from '../lib/atproto/auth.svelte';
  import { highlightComment, highlightPassage } from '../lib/sources/skyreader';
  import { readerFragment } from '../lib/sources/readerHtml';
  import { relativeTime } from '../lib/time';

  let { node, editing = $bindable(false) }: { node: CanvasNode; editing?: boolean } = $props();

  const r = $derived(isRef(node.content) ? resolved(node.content.uri) : null);
  // A Skyreader save's article text, fetched once the save itself has drawn.
  const t = $derived(
    isRef(node.content) && r?.state === 'ok' && r.view.type === 'save' ? saveText(node.content.uri) : null,
  );
  let textarea: HTMLTextAreaElement | undefined = $state();
  let labelInput: HTMLInputElement | undefined = $state();
  let fulltext: HTMLDivElement | undefined = $state();

  $effect(() => {
    if (editing && textarea) {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }
    if (editing && labelInput) {
      labelInput.focus();
      labelInput.select();
    }
  });

  // "Show in article" asked for a passage in this save: scroll its text there and mark it, once per request.
  let handled = 0;
  $effect(() => {
    const want = reveal.current;
    const el = fulltext;
    if (!want || want.nodeId !== node.id || want.n === handled || t?.state !== 'ok' || !el) return;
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
    <textarea
      bind:this={textarea}
      class="note-edit"
      value={node.content.text}
      oninput={(e) => updateNode(node.id, { content: { ...node.content, text: e.currentTarget.value } as typeof node.content })}
      onblur={() => (editing = false)}
      onkeydown={(e) => {
        if (e.key === 'Escape') (e.currentTarget as HTMLTextAreaElement).blur();
        e.stopPropagation();
      }}
      onpointerdown={(e) => e.stopPropagation()}
    ></textarea>
  {:else}
    <div class="note">{node.content.text || 'Double-click to write'}</div>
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
  {#if v.type === 'post'}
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
      {#if v.post.images.length}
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
  {:else if v.type === 'card'}
    <article class="pad card">
      <div class="kind">Semble {v.card.kind === 'note' ? 'note' : 'card'}</div>
      {#if v.card.kind === 'note'}
        <p class="text">{v.card.text}</p>
      {:else}
        {#if v.card.image}<img class="hero" src={v.card.image} alt="" draggable="false" />{/if}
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
  {:else if v.type === 'save'}
    <article class="pad save">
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
      {#if t?.state === 'ok'}
        <!-- Its own pointer events: drag the scrollbar, select text, scroll by touch. Move the card by its title. -->
        <div
          class="fulltext"
          bind:this={fulltext}
          data-scrollable
          role="document"
          onpointerdown={(e) => e.stopPropagation()}
          {@attach (el) => el.replaceChildren(readerFragment(t.html))}
        ></div>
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
    </article>
  {:else if v.type === 'highlight'}
    <article class="pad highlight">
      <div class="kind">Highlight</div>
      <blockquote>{highlightPassage(v.note)}</blockquote>
      {#if highlightComment(v.note)}<p class="text">{highlightComment(v.note)}</p>{/if}
      {#if v.note.target?.source}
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
  {:else}
    <div class="pad">
      <div class="kind">{v.collection}</div>
      <pre>{JSON.stringify(v.value, null, 2)}</pre>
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
  .note-edit {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    border: 0;
    resize: none;
    padding: 12px 14px;
    font: inherit;
    font-size: 15px;
    line-height: 1.35;
    background: transparent;
    outline: none;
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
  pre {
    font-size: 11px;
    white-space: pre-wrap;
    margin: 0;
  }
</style>
