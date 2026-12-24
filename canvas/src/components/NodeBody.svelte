<script lang="ts">
  import KindTag from './KindTag.svelte';
  import { setCard } from './KindSwap.svelte';
  import type { CanvasNode } from '../lib/canvas/model';
  import { CANVAS_REF, GROUP, isRef, LINK, NOTE, NOTE_TEXT_MAX, RECORD_REF, SPACE_RECORD_REF } from '../lib/canvas/model';
  import { parseSpaceRecordUri } from '../lib/atproto/uri';
  import { profileOf } from '../lib/atproto/identity';
  import { recordBrowserUrl, recordGlance } from '../lib/sources/generic';
  import BookCard from './BookCard.svelte';
  import CanvasCard from './CanvasCard.svelte';
  import Embed from './Embed.svelte';
  import LinkCard from './LinkCard.svelte';
  import CompactCard from './CompactCard.svelte';
  import EventCard from './EventCard.svelte';
  import BookmarkCard from './BookmarkCard.svelte';
  import SkyboardCard from './SkyboardCard.svelte';
  import TangledCard from './TangledCard.svelte';
  import PopfeedBody from './PopfeedBody.svelte';
  import CollectionCard from './CollectionCard.svelte';
  import CollectionChips from './CollectionChips.svelte';
  import { collectionsOf, nameMigratedGroup } from '../lib/canvas/collections.svelte';
  import { reveal, showInArticle, type RevealResult } from '../lib/canvas/reveal.svelte';
  import { findPassage } from '../lib/sources/passage';
  import { articleBlocks, resolved, retryFailed, saveFile, saveFileUrl, saveText, type View } from '../lib/canvas/resolve.svelte';
  import { updateNode } from '../lib/canvas/store.svelte';
  import { isLinkLike } from '../lib/atproto/fromUrl';
  import { noteToCard, takeCaret, ui } from '../lib/ui.svelte';
  import { auth, connectSkyreader } from '../lib/atproto/auth.svelte';
  import { postWebUrl } from '../lib/sources/bluesky';
  import { fileName, fileSize, fileType, highlightComment, highlightPassage } from '../lib/sources/skyreader';
  import { readerFragment } from '../lib/sources/readerHtml';
  import { boardUrl } from '../lib/sources/skyboard';
  import { renderBlocks, type Block } from '../lib/sources/articleBody';
  import NoteEditor from './NoteEditor.svelte';
  import PdfPages from './PdfPages.svelte';
  import { pdfAsText, pdfCards, revealInPdf } from '../lib/pdf/pdf.svelte';
  import { relativeTime } from '../lib/time';
  import { articleHighlights, locateHighlight, type ArticleHighlight } from '../lib/sources/articleHighlights';
  import { ensureLoaded, library } from '../lib/library.svelte';
  import { clearMarks, commentFocus, commentsOpen, highlightOnCanvas, popOut, setMarks, textOrder } from '../lib/canvas/popout';
  import SelectionActions from './SelectionActions.svelte';
  import HighlightNote from './HighlightNote.svelte';
  import { canEditNote } from '../lib/highlighting.svelte';
  import { getPlace, placeMoved, setPlace } from '../lib/places.svelte';
  import { mount, unmount, untrack } from 'svelte';
  import ReadingSettings from './ReadingSettings.svelte';
  import { openRead } from '../lib/readView.svelte';

  let { node, editing = $bindable(false) }: { node: CanvasNode; editing?: boolean } = $props();
  // A hover preview (CardPreview) isn't a card on the canvas, so there's nothing to swap.
  setCard(() => (node.id === 'preview' ? undefined : node));

  // A group that was once a collection's frame takes the collection's name once it's read.
  const wasCollection = $derived(node.content.$type === GROUP && !node.content.label && node.fromCollection ? resolved(node.fromCollection) : null);
  $effect(() => {
    const w = wasCollection;
    if (w?.state !== 'ok') return;
    const name = w.view.type === 'collection' ? w.view.name : w.view.type === 'popfeedList' ? w.view.list.name : '';
    if (name) nameMigratedGroup(node.id, name);
  });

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
      case 'card': {
        // No room for chips on a title line: the collections it's in go in its second line.
        const inside = collectionsOf(node).flatMap((u) => {
          const c = resolved(u);
          return c.state === 'ok' && c.view.type === 'collection' ? [c.view.name] : [];
        });
        const held = inside.length ? `in ${inside[0]}${inside.length > 1 ? ` +${inside.length - 1}` : ''}` : '';
        return v.card.kind === 'note'
          ? { title: v.card.text || v.card.title, sub: ['Semble note', held].filter(Boolean).join(' · ') }
          : { thumb: v.card.image, title: v.card.title, href: v.card.url, sub: [v.card.site, held].filter(Boolean).join(' · ') || undefined };
      }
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

  // A record in someone else's private space (a shared canvas member's Skyreader save): never readable here.
  const privateTo = $derived.by(() => {
    if (node.content.$type !== SPACE_RECORD_REF) return null;
    // Signed out or still loading: the usual path (connect Skyreader) applies.
    if (auth.current.status !== 'signedIn') return null;
    const owner = parseSpaceRecordUri(node.content.uri)?.authority;
    return owner && owner !== auth.current.did ? owner : null;
  });
  const r = $derived(isRef(node.content) && !privateTo ? resolved(node.content.uri) : null);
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
  // A PDF shows as a grid of its pages (PdfPages), unless the card menu switched it to the article text.
  const isPdf = $derived(kindOfFile === 'application/pdf');
  const showPdf = $derived(isPdf && !pdfAsText.has(node.id));
  // A PDF's bytes load once the card first comes near the screen; an EPUB's wait for "Get EPUB".
  let seen = $state(false);
  let wantFile = $state(false);
  const fu = $derived(
    file && isRef(node.content) && ((isPdf && seen) || wantFile) ? saveFileUrl(node.content.uri, file) : null,
  );
  $effect(() => {
    if (!isPdf) return;
    const id = node.id;
    pdfCards.set(id, fu?.state === 'ok' ? fu.url : null);
    return () => pdfCards.delete(id);
  });
  /** Note when the card comes near the screen, once. */
  function whenSeen(el: HTMLElement) {
    if (seen) return;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen = true;
      io.disconnect();
    }, { rootMargin: '50%' });
    io.observe(el);
    return () => io.disconnect();
  }
  /** The page a save's text, or a standard.site article's, is of, while its text is shown: what its highlights are on. */
  const textUrl = $derived(
    r?.state !== 'ok'
      ? undefined
      : r.view.type === 'save'
        ? t?.state === 'ok'
          ? r.view.save.url
          : undefined
        : r.view.type === 'article' && large
          ? r.view.article.url
          : undefined,
  );
  // Your Skyreader and Margin highlights on that page, drawn in its text.
  const marks = $derived(
    textUrl
      ? articleHighlights(
          textUrl,
          library.highlights.map((h) => ({ uri: h.uri, note: h.value })),
          library.margin,
        )
      : [],
  );
  /** Bumped when the text is put in again (an article's full text arriving), so its highlights are found again. */
  let textRev = $state(0);
  function fillText(el: HTMLElement, fragment: DocumentFragment | Node) {
    el.replaceChildren(fragment);
    textRev = untrack(() => textRev) + 1;
  }
  /** An article's text, with its link previews and embedded posts as ones that can be pulled out. */
  function fillArticle(el: HTMLElement, blocks: Block[]) {
    fillText(el, renderBlocks(blocks));
    // Untracked: undo and other people's changes replace the node, and the text shouldn't start over for that.
    const cardId = untrack(() => node.id);
    const embeds = untrack(() =>
      [...el.querySelectorAll<HTMLAnchorElement>('a.bookmark')].map((a) => {
        const slot = document.createElement('div');
        a.replaceWith(slot);
        const props = { cardId, href: a.href, title: a.querySelector('strong')?.textContent ?? a.href, text: a.querySelector('span')?.textContent ?? '' };
        return mount(Embed, { target: slot, props });
      }),
    );
    return () => embeds.forEach((e) => void unmount(e));
  }
  let saveEl: HTMLElement | undefined = $state();
  /** The text settings, opened from the card's Aa: where on the page, since they're drawn outside the card. */
  let textSettings = $state<{ left: number; top: number } | null>(null);
  let textSettingsEl: HTMLDivElement | undefined = $state();
  function toggleTextSettings(e: MouseEvent) {
    if (textSettings) {
      textSettings = null;
      return;
    }
    const b = (e.currentTarget as HTMLElement).getBoundingClientRect();
    textSettings = { left: Math.max(8, Math.min(b.left, innerWidth - 260)), top: Math.min(b.bottom + 6, innerHeight - 140) };
  }
  $effect(() => {
    if (!textSettings) return;
    const close = (e: PointerEvent) => {
      const target = e.target as Element;
      // The Aa button toggles them itself.
      if (!textSettingsEl?.contains(target) && !target.closest?.('.readbar .aa')) textSettings = null;
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (textSettings = null);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc);
    };
  });
  let labelInput: HTMLInputElement | undefined = $state();
  let fulltext: HTMLDivElement | undefined = $state();

  // Where you were in the text (this browser only): back there when it's shown, or when Read closes on it.
  const saveUri = $derived(isRef(node.content) && t?.state === 'ok' ? node.content.uri : null);
  let seenMoved = untrack(() => placeMoved.n);
  $effect(() => {
    const el = fulltext;
    const uri = saveUri;
    // Read closing on another save moves only that one.
    const moved = placeMoved.n !== seenMoved;
    seenMoved = placeMoved.n;
    if (moved && untrack(() => placeMoved.uri) !== uri) return;
    // "Show in article" is taking the text to a passage: leave it there.
    if (!el || !uri || untrack(() => reveal.current?.nodeId === node.id)) return;
    const frame = requestAnimationFrame(() => {
      const at = getPlace(uri)?.at;
      if (at) el.scrollTop = at * (el.scrollHeight - el.clientHeight);
    });
    return () => cancelAnimationFrame(frame);
  });
  function keepPlace() {
    const el = fulltext;
    if (!el || !saveUri) return;
    const room = el.scrollHeight - el.clientHeight;
    setPlace(saveUri, { at: room > 0 ? el.scrollTop / room : 0 });
  }

  $effect(() => {
    if (editing && labelInput) {
      labelInput.focus();
      labelInput.select();
    }
  });

  $effect(() => {
    if (!textUrl) return;
    ensureLoaded('skyreader');
    ensureLoaded('margin');
  });

  // Where each highlight sits in the text, for drawing it and for finding the one clicked.
  let found = $state.raw<{ h: ArticleHighlight; range: Range }[]>([]);
  $effect(() => {
    const el = fulltext;
    const list = marks;
    const key = node.id;
    void textRev;
    if (!el || !list.length) {
      found = [];
      clearMarks(key);
      return;
    }
    // A frame after the text is put in, like the reveal below.
    const frame = requestAnimationFrame(() => {
      found = list
        .flatMap((h) => {
          const range = locateHighlight(el, h);
          return range ? [{ h, range }] : [];
        })
        // In reading order, so the comments panel and "Pop out all" list them as they come.
        .sort((a, b) => a.range.compareBoundaryPoints(Range.START_TO_START, b.range));
      textOrder.set(key, found.map((f) => f.h.uri));
      setMarks(
        key,
        found.filter((f) => !f.h.comment).map((f) => f.range),
        found.filter((f) => f.h.comment).map((f) => f.range),
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      clearMarks(key);
      textOrder.delete(key);
    };
  });

  /** The highlight under a point on screen, if any. */
  function markAt(x: number, y: number) {
    return found.find((f) => [...f.range.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom));
  }

  let overMark = $state(false);
  let pop = $state<{ h: ArticleHighlight; lineTop: number; lineBottom: number; x: number } | null>(null);
  let popEl: HTMLDivElement | undefined = $state();
  /** A note being written in the open control: scrolling the text leaves it open. */
  let noteOpen = false;
  /** The open highlight's note as it is now: it may have been written since the control opened. */
  const popComment = $derived(pop ? (marks.find((m) => m.uri === pop!.h.uri)?.comment ?? pop.h.comment) : '');
  // Whether the open highlight is on the canvas already, so the button says where it goes.
  const popPlaced = $derived(pop ? !!highlightOnCanvas(pop.h) : false);

  function onTextClick(e: MouseEvent) {
    if ((e.target as Element).closest?.('a, .embed')) return;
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
    // With the comments panel open, the panel points the highlight out instead.
    if (commentsOpen.has(node.id)) {
      pop = null;
      commentFocus.set(node.id, { uri: hit.h.uri, n: (commentFocus.get(node.id)?.n ?? 0) + 1 });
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
  // A save showing its PDF's pages opens the passage's page in the reader. A plain click on a
  // highlight card (inPlace) leaves the camera be; a passage not in the PDF's text goes to the article text.
  $effect(() => {
    const want = reveal.current;
    if (!want || want.nodeId !== node.id || !showPdf || !large) return;
    if (want.inPlace) {
      reveal.current = null;
      return;
    }
    const id = node.id;
    // Not in the PDF, or the PDF won't open: show the passage in the article text instead.
    const toText = () => {
      pdfAsText.add(id);
      reveal.current = want;
    };
    if (fu?.state === 'error') return toText();
    if (fu?.state !== 'ok') return;
    reveal.current = null;
    revealInPdf(id, fu.url, want.passage).then((shown) => shown || toText(), toText);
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
    if (!el) return;
    // Until the save's file record is in, it may yet turn out to be a PDF, which takes the request itself.
    if (f?.state === 'loading') return;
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
        CSS.highlights.set('canvas-passage', new Highlight(range));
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
  <!-- One view for showing and writing, so starting to write swaps nothing in. -->
  <NoteEditor
    class="note-card-editor"
    text={node.content.text}
    nodeId={node.id}
    {editing}
    plainLinks={isLinkLike(node.content.text)}
    placeholder="Write, or type @ to mention a card"
    label="Note"
    maxLength={NOTE_TEXT_MAX}
    caretAt={() => takeCaret(node.id)}
    onchange={(text) => updateNode(node.id, { content: { ...node.content, text } as typeof node.content })}
    onblur={() => (editing = false)}
  />
  {#if !editing}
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
{:else if privateTo}
  <div class="pad private-ref">
    <div class="kind">Private</div>
    {#await profileOf(privateTo)}
      <div>In another member’s private Skyreader. Only they can open it.</div>
    {:then p}
      <div>In {p.handle.startsWith('did:') ? 'another member’s' : `@${p.handle}’s`} private Skyreader. Only they can open it.</div>
    {:catch}
      <div>In another member’s private Skyreader. Only they can open it.</div>
    {/await}
  </div>
{:else if !r || r.state === 'loading'}
  <div class="muted pad">Loading…</div>
{:else if r.state === 'error'}
  <div class="pad err">
    <div class="kind">Couldn’t load</div>
    <div>{r.message}</div>
    {#if r.needsSkyreader}
      <button class="c-action" onclick={() => connectSkyreader()} onpointerdown={(e) => e.stopPropagation()}>Connect Skyreader</button>
    {:else}
      <button class="c-action" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
    {/if}
  </div>
{:else}
  {@const v = r.view}
  {#if preset === 'small' && ['post', 'profile', 'card', 'save', 'article', 'highlight', 'record'].includes(v.type)}
    {@const c = compact(v)}
    <CompactCard thumb={c.thumb} shape={c.shape} title={c.title} href={c.href} sub={c.sub} />
  {:else if v.type === 'post'}
    <article class="c-card post">
      <KindTag kind="bluesky" aside={relativeTime(v.post.createdAt) || 'Open'} asideHref={v.post.url}>Bluesky post</KindTag>
      <header class="author">
        {#if v.post.author.avatar}<img class="avatar" src={v.post.author.avatar} alt="" draggable="false" />{/if}
        <span class="name">{v.post.author.displayName || v.post.author.handle}</span>
        <span class="handle">@{v.post.author.handle}</span>
      </header>
      <p class="c-body" data-scrollable>{v.post.text}</p>
      {#if large && v.post.images.length}
        <div class="images">
          {#each v.post.images.slice(0, 4) as img}<img src={img.thumb} alt={img.alt} draggable="false" />{/each}
        </div>
      {/if}
      {#if v.post.external}
        {@const x = v.post.external}
        <Embed cardId={node.id} href={x.uri} record={x.document} title={x.title || x.uri} text={x.description} />
      {/if}
      {#if v.post.quote}
        {@const q = v.post.quote}
        <Embed cardId={node.id} href={postWebUrl(q.uri, q.handle)} record={q.uri} title="@{q.handle}" text={q.text} />
      {/if}
    </article>
  {:else if v.type === 'profile'}
    <article class="c-card">
      <KindTag kind="bluesky">Bluesky profile</KindTag>
      <div class="c-row">
        {#if v.profile.avatar}<img class="avatar big" src={v.profile.avatar} alt="" draggable="false" />{/if}
        <div class="c-main">
          <a class="c-title" href={v.profile.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}
            >{v.profile.displayName || v.profile.handle}</a
          >
          <div class="c-meta">@{v.profile.handle}{v.profile.followersCount != null ? ` · ${v.profile.followersCount.toLocaleString()} followers` : ''}</div>
        </div>
      </div>
      {#if v.profile.description}<p class="c-text" data-scrollable>{v.profile.description}</p>{/if}
    </article>
  {:else if v.type === 'card'}
    <article class="c-card">
      {#if large && v.card.kind !== 'note' && v.card.image}<img class="c-hero" src={v.card.image} alt="" draggable="false" />{/if}
      <KindTag kind="semble" aside={relativeTime(v.card.createdAt)}>Semble {v.card.kind === 'note' ? 'note' : 'card'}</KindTag>
      {#if v.card.kind === 'note'}
        <p class="c-body">{v.card.text}</p>
      {:else}
        <a class="c-title" href={v.card.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{v.card.title}</a>
        {#if v.card.site}<div class="c-meta">{v.card.site}</div>{/if}
        {#if v.card.description}<p class="c-text" data-scrollable>{v.card.description}</p>{/if}
      {/if}
      <CollectionChips {node} />
    </article>
  {:else if v.type === 'bookmark'}
    <BookmarkCard bookmark={v.bookmark} {preset} />
  {:else if v.type === 'collection'}
    <CollectionCard {node} name={v.name} description={v.description} />
  {:else if v.type === 'popfeed'}
    <PopfeedBody work={v.work} {preset} />
  {:else if v.type === 'popfeedList'}
    <CollectionCard {node} name={v.list.name} description={v.list.description} />
  {:else if v.type === 'save'}
    <article class="c-card save" bind:this={saveEl} {@attach whenSeen}>
      <KindTag kind="save" aside={relativeTime(v.save.savedAt)}>Skyreader save</KindTag>
      {#if v.save.url}
        <a class="c-title" href={v.save.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{v.save.title || v.save.url}</a>
      {:else}
        <strong class="c-title">{v.save.title || 'Untitled'}</strong>
      {/if}
      <div class="c-meta">
        {[v.save.author, v.save.domain].filter(Boolean).join(' · ')}
        {#if v.save.wordCount}· {Math.max(1, Math.round(v.save.wordCount / 230))} min{/if}
      </div>
      {#if !large}
        {#if v.save.description}<p class="c-text" data-scrollable>{v.save.description}</p>{/if}
      {:else}
      {#if file && kindOfFile && !isPdf}
        <div class="filebar" onpointerdown={(e) => e.stopPropagation()} role="toolbar" aria-label="File" tabindex="-1">
          <span class="filetag">EPUB</span>
          {#if file.size}<span class="muted">{fileSize(file.size)}</span>{/if}
          {#if !wantFile}
            <button class="c-action" onclick={() => (wantFile = true)}>Get EPUB</button>
          {/if}
          {#if fu?.state === 'loading'}
            <span class="muted">Loading…</span>
          {:else if fu?.state === 'error'}
            <span class="muted">Couldn’t load it ({fu.message})</span>
            <button class="c-action" onclick={() => retryFailed()}>Retry</button>
          {:else if fu?.state === 'ok'}
            <a class="c-action" href={fu.url} target="_blank" rel="noreferrer" download={fileName(file, v.save.title)}>Download</a>
          {/if}
        </div>
      {/if}
      {#if showPdf}
        {#if fu?.state === 'ok'}
          <PdfPages nodeId={node.id} url={fu.url} title={v.save.title || 'PDF'} />
        {:else if fu?.state === 'error'}
          <div class="muted textnote">
            Couldn’t load the PDF ({fu.message})
            <button class="c-action" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
          </div>
        {:else}
          <div class="muted textnote">Loading PDF…</div>
        {/if}
      {:else if t?.state === 'ok'}
        <div class="readbar" role="toolbar" aria-label="Reading" tabindex="-1" onpointerdown={(e) => e.stopPropagation()}>
          <button class="c-action" onclick={() => openRead(node.id)}>Read</button>
          <button class="c-action aa" aria-label="Text settings" aria-expanded={!!textSettings} onclick={toggleTextSettings}>Aa</button>
        </div>
        {#if textSettings}
          <div
            class="card-text-settings island"
            bind:this={textSettingsEl}
            style:left={`${textSettings.left}px`}
            style:top={`${textSettings.top}px`}
            {@attach (el) => {
              document.body.appendChild(el);
              return () => el.remove();
            }}
          >
            <ReadingSettings />
          </div>
        {/if}
        {@render readingText(v.save.url, v.save.title, (el) => fillText(el, readerFragment(t.html)))}
      {:else}
        {#if v.save.description}<p class="c-text" data-scrollable>{v.save.description}</p>{/if}
        {#if t?.state === 'loading'}<div class="muted textnote">Loading text…</div>{/if}
        {#if t?.state === 'none' && f?.state !== 'loading'}
          <div class="muted textnote">The full text isn’t in your private space, so Canvas can’t show it.</div>
        {/if}
        {#if t?.state === 'error'}
          <div class="muted textnote">
            Couldn’t load the text ({t.message})
            <button class="c-action" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
          </div>
        {/if}
      {/if}
      {/if}
    </article>
  {:else if v.type === 'event'}
    <EventCard event={v.event} {preset} />
  {:else if v.type === 'article'}
    {@const a = v.article}
    <article class="c-card save longform" bind:this={saveEl}>
      {#if large && a.cover}<img class="c-hero" src={a.cover} alt="" draggable="false" />{/if}
      <KindTag kind="article" aside={relativeTime(a.publishedAt)}>{[a.draft ? 'Draft' : 'Article', a.site].filter(Boolean).join(' · ')}</KindTag>
      {#if a.url}
        <a class="c-title" href={a.url} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}>{a.title}</a>
      {:else}
        <strong class="c-title">{a.title}</strong>
      {/if}
      {#if a.words}<div class="c-meta">{Math.max(1, Math.round(a.words / 230))} min read</div>{/if}
      {#if a.description}<p class="c-text" data-scrollable>{a.description}</p>{/if}
      {#if !large}
        <!-- Medium: the summary only. -->
      {:else if ab?.state === 'loading'}
        <div class="muted textnote">Loading the full text…</div>
      {:else if ab?.state === 'error'}
        <div class="muted textnote">
          Couldn’t load the full text ({ab.message})
          <button class="c-action" onclick={() => retryFailed()} onpointerdown={(e) => e.stopPropagation()}>Retry</button>
        </div>
      {/if}
      {#if large && (ab?.state === 'ok' ? ab.blocks : a.blocks).length}
        {@const blocks = ab?.state === 'ok' ? ab.blocks : a.blocks}
        <!-- Scrolls and selects on its own, like a save's text. Move the card by its title.
             Built from the record's blocks as plain DOM (renderBlocks), never parsed as HTML.
             Until a content blob loads (or if it fails) this is the record's plain text. -->
        {@render readingText(a.url, a.title, (el) => fillArticle(el, blocks))}
      {/if}
    </article>
  {:else if v.type === 'highlight'}
    <article class="c-card">
      <KindTag kind="highlight" aside={relativeTime(v.note.createdAt)}>Highlight</KindTag>
      <blockquote class="c-quote">{highlightPassage(v.note)}</blockquote>
      {#if highlightComment(v.note)}<p class="c-text" data-scrollable>{highlightComment(v.note)}</p>{/if}
      {#if large && isRef(node.content) && canEditNote(node.content.uri)}
        <div class="c-note-actions" role="group" onpointerdown={(e) => e.stopPropagation()}>
          <HighlightNote uri={node.content.uri} comment={highlightComment(v.note)} compact />
        </div>
      {/if}
      {#if large && v.note.target?.source}
        <a class="c-meta src" href={v.note.target.source} target="_blank" rel="noreferrer" onpointerdown={(e) => e.stopPropagation()}
          >{v.note.target.title || v.note.target.source}</a
        >
        {#if highlightPassage(v.note)}
          <div class="c-actions">
            <button
              class="c-action"
              disabled={revealNote === 'working'}
              onclick={() => onShowInArticle(v.note)}
              onpointerdown={(e) => e.stopPropagation()}>{revealNote === 'working' ? 'Finding the article…' : 'Show in article'}</button
            >
          </div>
          {#if revealNote === 'not-saved'}
            <div class="c-meta">This article isn’t in your Skyreader saves.</div>
          {:else if revealNote === 'error'}
            <div class="c-meta">Couldn’t read your Skyreader saves. Try again in a moment.</div>
          {:else if revealNote === 'needs-skyreader'}
            <div class="c-meta">
              <button class="c-action" onclick={() => connectSkyreader()} onpointerdown={(e) => e.stopPropagation()}>Connect Skyreader</button> to open it.
            </div>
          {/if}
        {/if}
      {/if}
    </article>
  {:else if v.type === 'tangled'}
    <TangledCard item={v.item} {preset} />
  {:else if v.type === 'skyboard'}
    <SkyboardCard task={v.task} {preset} />
  {:else if v.type === 'skyboardBoard'}
    <CollectionCard {node} name={v.board.name} description={v.board.description} href={boardUrl(v.board.uri)} />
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


{#snippet readingText(url: string | undefined, title: string | undefined, fill: (el: HTMLElement) => void | (() => void))}
    <SelectionActions container={fulltext} {url} {title} />
    <!-- Its own pointer events: drag the scrollbar, select text, scroll by touch. Move the card by its title.
         Clicking a highlight opens a control to pop it out. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <div
      class="fulltext"
      class:over-mark={overMark}
      bind:this={fulltext}
      onclick={onTextClick}
      onpointermove={(e) => (overMark = found.length > 0 && !!markAt(e.clientX, e.clientY))}
      onscroll={() => {
        if (!noteOpen) pop = null;
        if (saveUri) keepPlace();
      }}
      data-scrollable
      role="document"
      onpointerdown={(e) => e.stopPropagation()}
      {@attach fill}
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
        <div class="pop-note"><HighlightNote uri={p.h.uri} comment={popComment} onediting={(on) => (noteOpen = on)} /></div>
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
{/snippet}

<style>
  .pad {
    padding: 10px 12px;
  }
  .muted {
    color: var(--muted);
    font-size: 12px;
  }
  .private-ref {
    color: var(--muted);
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
  /* On the one selected note, its text shows it's for writing: a click there puts the caret in. */
  :global(.node.live .note-card-editor .note-editor > *) {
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
  /* A long post scrolls in what its embeds leave it (see Embed). */
  .post:has(> :global(.embed)) > .c-body {
    flex: 0 1 auto;
    min-height: 40px;
    overflow: auto;
    touch-action: pan-y;
  }
  .post:has(> :global(.embed)) > .images {
    flex: 0 1 auto;
    min-height: 0;
    overflow: hidden;
  }
  .author {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .avatar {
    width: 20px;
    height: 20px;
    border-radius: 50%;
  }
  .name {
    font-weight: 600;
    font-size: 13px;
  }
  .handle {
    font-size: 12px;
    color: var(--muted);
  }
  .avatar.big {
    width: 40px;
    height: 40px;
    flex: none;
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
  .filetag {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--line);
    color: var(--ink-soft);
  }
  .c-note-actions {
    margin-top: 6px;
  }
  .readbar {
    display: flex;
    gap: 10px;
    margin-top: 4px;
    cursor: auto;
  }
  .readbar .aa {
    font-family: var(--reading-font);
  }
  .card-text-settings {
    position: fixed;
    z-index: 1000;
    background: var(--paper);
  }
  .fulltext {
    flex: 1;
    min-height: 0;
    overflow: auto;
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
    font-family: var(--reading-font, inherit);
    font-size: var(--reading-card-size, 13px);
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
  .longform .fulltext :global(.embed) {
    margin: 0 0 0.7em;
  }
  .longform .fulltext :global(mark) {
    background: rgba(255, 220, 80, 0.5);
    color: inherit;
  }
  .textnote {
    margin-top: 6px;
  }
  .fulltext.over-mark {
    cursor: pointer;
  }
  .fulltext::highlight(canvas-mark),
  .fulltext::highlight(canvas-mark-note) {
    background: rgba(255, 220, 80, 0.38);
    color: inherit;
  }
  .fulltext::highlight(canvas-mark-note) {
    text-decoration: underline dotted rgba(180, 130, 0, 0.9);
    text-underline-offset: 3px;
  }
  .save {
    position: relative;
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
  .pop-note {
    font-size: 13px;
  }
  .pop-note :global(.hn-comment) {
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
  .fulltext::highlight(canvas-passage) {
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
