<script lang="ts">
  import { coarsePointer } from '../lib/pinch';
  import Icon, { type IconName } from './Icon.svelte';
  import SourcePicker, { type PickerOption } from './SourcePicker.svelte';
  import { auth, connectSkyreader } from '../lib/atproto/auth.svelte';
  import { DRAG_TYPE, onCanvas, placeAtCenter, type Payload } from '../lib/canvas/insert';
  import { payloadContent, previewOf } from '../lib/canvas/preview.svelte';
  import { highlightComment, highlightPassage } from '../lib/sources/skyreader';
  import { cardCopies } from '../lib/sources/semble';
  import { eventWhen, eventWhere, isPast, RSVP_LABEL } from '../lib/sources/events';
  import { tagCounts, tagKey, tagLine } from '../lib/sources/bookmarks';
  import { bookLine, STATUS_LABEL, type BookStatus } from '../lib/sources/bookhive';
  import { ensureLoaded, library, loadBooks, loadLichen, loadLongform, loadMargin, loadPopfeed, loadSemble, loadSkyboard, loadSkyreader, loadTangled, loadEvents, loadYourBookmarks, moreLikes, morePosts } from '../lib/library.svelte';
  import { collectionMembers, refreshCollection } from '../lib/canvas/collections.svelte';
  import { peekLink, peekResolved } from '../lib/canvas/resolve.svelte';
  import { stars } from '../lib/sources/popfeed';
  import type { TangledItem } from '../lib/sources/tangled';
  import { inboxCutoff, inboxItems, type InboxKind } from '../lib/inbox';
  import { inboxHidden, toggleInboxKind } from '../lib/inboxHidden.svelte';
  import { board, openCanvas } from '../lib/canvas/store.svelte';
  import { focusOn } from '../lib/canvas/view.svelte';
  import { KIND_ICON, nodeLabel, refLabel } from '../lib/canvas/label';
  import type { CanvasNode } from '../lib/canvas/model';
  import { libraryEntries, matchScore } from '../lib/libraryItems';
  import { addLink, focusCanvas, setLibraryOpen, ui } from '../lib/ui.svelte';
  import { dayGroup, relativeTime } from '../lib/time';
  import { KIND_STYLE, type StyledKind } from '../lib/kinds';

  type Tab = 'inbox' | 'bluesky' | 'semble' | 'skyreader' | 'margin' | 'bookmarks' | 'books' | 'tangled' | 'skyboard' | 'lichen' | 'popfeed' | 'events';
  /**
   * The sources you can browse one at a time, in the picker's order. A new
   * source adds one line here (and its branch in the list below); the picker
   * is a menu, so there's no row of tabs to run out of room in.
   */
  const SOURCES: Record<Exclude<Tab, 'inbox'>, { label: string; icon: IconName }> = {
    bluesky: { label: 'Bluesky', icon: 'bluesky' },
    semble: { label: 'Semble', icon: 'semble' },
    skyreader: { label: 'Skyreader', icon: 'skyreader' },
    margin: { label: 'Margin', icon: 'highlight' },
    bookmarks: { label: 'Bookmarks', icon: 'bookmark' },
    books: { label: 'Bookhive', icon: 'book' },
    events: { label: 'Events', icon: 'calendar' },
    tangled: { label: 'Tangled', icon: 'tangled' },
    popfeed: { label: 'Popfeed', icon: 'popfeed' },
    skyboard: { label: 'Skyboard', icon: 'skyboard' },
    lichen: { label: 'Lichen', icon: 'lichen' },
  };
  let tab = $state<Tab>('inbox');
  let filter = $state('');
  const q = $derived(filter.trim().toLowerCase());
  const words = $derived(q.split(/\s+/).filter(Boolean));
  /** Every word of the search appears somewhere in these parts. */
  const match = (...parts: (string | undefined)[]) => !words.length || matchScore({ title: parts.filter(Boolean).join(' ') }, words) >= 0;

  const me = $derived(auth.current.status === 'signedIn' ? auth.current : null);
  const posts = $derived(library.posts);
  const semble = $derived(library.semble);
  const saves = $derived(library.saves);
  const highlights = $derived(library.highlights);
  let skyView = $state<'saves' | 'highlights'>('saves');
  let openCollections = $state<Record<string, boolean>>({});

  // Tangled: your repos, and the issues and pull requests you opened.
  let tangledView = $state<'repos' | 'issues' | 'pulls'>('repos');
  const tangled = $derived(library.tangled);
  /** Your repos' names by repo DID and record, for the repo an issue or pull is on when it's yours. */
  const tangledRepoName = $derived(
    new Map((tangled?.repos ?? []).flatMap((r) => [...(r.repoDid ? [[r.repoDid, r.name] as [string, string]] : []), [r.uri, r.name] as [string, string]])),
  );
  const tangledShown = $derived(
    (tangled?.[tangledView] ?? []).filter((i: TangledItem) =>
      i.kind === 'repo' ? match(i.name, i.description, ...i.topics) : match(i.title, i.body, i.repo && tangledRepoName.get(i.repo)),
    ),
  );

  // Bookmarks: all of them, or the ones with one tag ('' for all).
  let bookmarkTag = $state('');
  const bookmarkTags = $derived(tagCounts(library.bookmarks ?? []));
  const bookmarksShown = $derived(
    (library.bookmarks ?? []).filter((b) => (!bookmarkTag || b.tags.some((t) => tagKey(t) === bookmarkTag)) && match(b.title, b.url && peekLink(b.url)?.title, b.subject, b.description, b.note, tagLine(b))),
  );

  /** A Skyboard task that's been read, for its row. */
  function skyboardTask(uri: string) {
    const r = peekResolved(uri);
    return r?.state === 'ok' && r.view.type === 'skyboard' ? r.view.task : undefined;
  }

  let pasted = $state('');
  let pasteError = $state<string | null>(null);

  async function addPasted(e: SubmitEvent) {
    e.preventDefault();
    pasteError = null;
    try {
      await addLink(pasted);
      pasted = '';
    } catch (err) {
      pasteError = err instanceof Error ? err.message : String(err);
    }
  }

  $effect(() => {
    if (!me) return;
    if (tab === 'inbox') for (const s of ['bluesky', 'likes', 'semble', 'skyreader', 'margin', 'articles', 'books', 'popfeed', 'events', 'skyboard', 'bookmarks'] as const) ensureLoaded(s);
    else ensureLoaded(tab);
    // Asked of lichen.wiki rather than your own repo, so not until you look for something.
    if (tab === 'inbox' && words.length) ensureLoaded('lichen');
  });

  // --- inbox -------------------------------------------------------------------
  /**
   * Every kind the inbox mixes, in the picker's order: `plural` names the
   * filter, `one` names a row's icon, and `style` picks its icon and colour
   * (shared with the cards on the canvas, lib/kinds.ts). A new kind adds one line here.
   */
  const KINDS: Record<InboxKind, { plural: string; one: string; style: StyledKind }> = {
    highlight: { plural: 'Highlights', one: 'Highlight', style: 'highlight' },
    save: { plural: 'Saves', one: 'Save', style: 'save' },
    card: { plural: 'Semble cards', one: 'Semble', style: 'semble' },
    bookmark: { plural: 'Bookmarks', one: 'Bookmark', style: 'bookmark' },
    article: { plural: 'Your articles', one: 'Your article', style: 'article' },
    popfeed: { plural: 'Reviews and lists', one: 'Popfeed', style: 'popfeed' },
    like: { plural: 'Likes', one: 'Liked', style: 'like' },
    post: { plural: 'Your posts', one: 'Your post', style: 'bluesky' },
    event: { plural: 'Your events', one: 'Event', style: 'event' },
    book: { plural: 'Books', one: 'Book', style: 'book' },
  };
  let kind = $state<InboxKind | 'all'>('all');
  const inboxSources = $derived({
    highlights,
    margin: library.margin,
    saves,
    semble,
    bookmarks: library.bookmarks,
    likes: library.likes,
    posts,
    articles: library.articles,
    events: library.events,
    books: library.books,
    popfeed: library.popfeed,
  });
  const everything = $derived(inboxItems(inboxSources));
  /** The kinds left out of Everything. A search still looks through them, so nothing is quietly missing from it. */
  const hidden = $derived(words.length ? [] : inboxHidden.kinds);
  /** Whether items of this kind are on show. */
  const shows = (k: InboxKind) => (kind === 'all' ? !hidden.includes(k) : kind === k);
  const all = $derived(kind === 'all' && !hidden.length ? everything : inboxItems(inboxSources, kind, hidden));
  /** Searching ranks the inbox by how well each item matches, not by when it came in. */
  const ranked = $derived(
    words.length
      ? all
          .map((i) => ({ i, s: matchScore({ title: i.title, sub: i.sub, terms: i.terms }, words) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s)
          .map((x) => x.i)
      : all,
  );

  // --- the picker: the inbox (all, or one kind of item) or one source --------
  type Choice = 'inbox' | `inbox:${InboxKind}` | Exclude<Tab, 'inbox'>;
  const choice = $derived<Choice>(tab !== 'inbox' ? tab : kind === 'all' ? 'inbox' : `inbox:${kind}`);
  /** Kinds with something loaded; the rest stay out of the menu until they do. Your posts count even when each is listed as a like, and bookmarks when each is a page you also saved. */
  const present = $derived(new Set<InboxKind>([...everything.map((i) => i.kind), ...(posts.length ? (['post'] as const) : []), ...(library.bookmarks?.length ? (['bookmark'] as const) : [])]));
  /** Kinds switched since the panel opened: they stay in the filter's menu, so one with nothing loaded doesn't vanish from it when switched back on. */
  let switched = $state<InboxKind[]>([]);
  /** Kinds to switch on and off in Everything: what's loaded, and what's hidden (so it can come back). */
  const switches = $derived((Object.keys(KINDS) as InboxKind[]).filter((k) => present.has(k) || inboxHidden.kinds.includes(k) || switched.includes(k)));
  function switchKind(k: InboxKind) {
    if (!switched.includes(k)) switched.push(k);
    toggleInboxKind(k);
  }
  const groups = $derived<{ label: string; options: PickerOption<Choice>[] }[]>([
    {
      label: 'Inbox',
      options: [
        { id: 'inbox', label: 'Everything', icon: 'inbox' },
        ...(Object.entries(KINDS) as [InboxKind, (typeof KINDS)[InboxKind]][])
          .filter(([k]) => present.has(k) || k === kind)
          .map(([k, v]) => ({ id: `inbox:${k}` as const, label: v.plural, icon: KIND_STYLE[v.style].icon })),
      ],
    },
    {
      label: 'Browse a source',
      options: (Object.entries(SOURCES) as [Exclude<Tab, 'inbox'>, (typeof SOURCES)[keyof typeof SOURCES]][]).map(([id, v]) => ({ id, ...v })),
    },
  ]);
  /** What the trigger and the filter box call the current choice. */
  const choiceLabel = $derived(tab !== 'inbox' ? SOURCES[tab].label : kind === 'all' ? 'Inbox' : KINDS[kind].plural);
  function choose(c: Choice) {
    if (c === 'inbox' || c.startsWith('inbox:')) {
      tab = 'inbox';
      kind = c === 'inbox' ? 'all' : (c.slice('inbox:'.length) as InboxKind);
    } else tab = c as Exclude<Tab, 'inbox'>;
  }
  let hidePlaced = $state(true);
  let shown = $state(100);
  // Back to the first hundred whenever the filters change.
  $effect(() => {
    void [tab, kind, hidePlaced, q, hidden, bookmarkTag];
    shown = 100;
  });
  /** Addresses on the open canvas, looked up once per change rather than per row. */
  const placed = $derived(new Set((board.canvas?.nodes ?? []).flatMap((n) => ('uri' in n.content ? [n.content.uri] : []))));
  /** On the canvas as itself or as any record it stands for (a copy of the same Semble card, or the save of the same page). */
  const isPlaced = (i: { uri: string; also?: string[] }) => placed.has(i.uri) || !!i.also?.some((u) => placed.has(u));
  /** A collection is placed once its card is, or once each of its cards is (copied into a group, which keeps no address). */
  const collectionPlaced = (p: Payload) => p.kind === 'collection' && (placed.has(p.uri) || (p.cardUris.length > 0 && p.cardUris.every((u) => placed.has(u))));
  /** A Semble card is placed when any card of the same URL is. */
  const cardPlaced = (uri: string) => cardCopies(semble, uri).some((u) => placed.has(u));
  /** Likes and posts page in; stop the list where they'd have gaps (see inboxCutoff). */
  const pagedMore = $derived(
    (shows('like') && !!library.likeCursor) || (shows('post') && !!library.postCursor),
  );
  const cutoff = $derived(
    inboxCutoff([
      { times: library.likes.map((l) => l.likedAt), more: shows('like') && !!library.likeCursor },
      { times: posts.map((p) => p.createdAt ?? ''), more: shows('post') && !!library.postCursor },
    ]),
  );
  const inbox = $derived(
    // Searching ranks by match, not date, so the paging cutoff doesn't apply.
    ranked.filter((i) => (!hidePlaced || !isPlaced(i)) && (q || cutoff === -Infinity || !(Date.parse(i.at) < cutoff))),
  );
  /** The rows on show, each with the day heading it starts, if any. Search results are ranked, not dated, so they get none. */
  const inboxRows = $derived.by(() => {
    const now = Date.now();
    let last = '';
    return inbox.slice(0, shown).map((i) => {
      const group = q ? '' : dayGroup(i.at, now);
      const head = group !== last ? group : '';
      last = group;
      return { i, head };
    });
  });
  /** The site's own icon, for an item that saves a page; hidden if the site has none. */
  function favicon(url?: string): string | undefined {
    try {
      const u = new URL(url ?? '');
      // An http: icon would be blocked as mixed content on the https app.
      return u.protocol === 'https:' ? `${u.origin}/favicon.ico` : undefined;
    } catch {
      return undefined;
    }
  }

  const inboxLoading = $derived(
    library.postsLoading ||
      library.likesLoading ||
      library.sembleLoading ||
      library.skyLoading ||
      library.marginLoading ||
      library.articlesLoading ||
      library.booksLoading ||
      library.bookmarksLoading ||
      library.popfeedLoading ||
      library.eventsLoading,
  );
  const inboxErrors = $derived(
    [
      library.postsError && `Posts: ${library.postsError}`,
      library.likesError && `Likes: ${library.likesError}`,
      library.sembleError && `Semble: ${library.sembleError}`,
      library.skyError && `Skyreader: ${library.skyError}`,
      library.marginError && `Margin: ${library.marginError}`,
      library.eventsError && `Events: ${library.eventsError}`,
      library.articlesError && `Articles: ${library.articlesError}`,
      library.bookmarksError && `Bookmarks: ${library.bookmarksError}`,
      library.booksError && `Books: ${library.booksError}`,
      library.popfeedError && `Popfeed: ${library.popfeedError}`,
    ].filter(Boolean) as string[],
  );
  // A failed first load has no cursor yet, so offer it again too.
  const likesRetry = $derived(!!library.likesError && !library.likes.length);
  const canLoadOlder = $derived(pagedMore || (shows('like') && likesRetry));
  function loadOlder() {
    if (shows('post') && library.postCursor) void morePosts();
    if (shows('like') && (library.likeCursor || likesRetry)) void moreLikes();
  }

  const place = placeAtCenter;

  function dragStart(e: DragEvent, payload: Payload) {
    e.dataTransfer?.setData(DRAG_TYPE, JSON.stringify(payload));
    e.dataTransfer?.setData('text/plain', payload.kind === 'link' ? payload.url : payload.uri);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
  }

  // Books by shelf, in Bookhive's order: what you're reading first.
  const SHELVES: (BookStatus | 'none')[] = ['reading', 'wantToRead', 'finished', 'abandoned', 'none'];
  const shelves = $derived(
    SHELVES.map((s) => ({
      status: s,
      label: s === 'none' ? 'No status' : STATUS_LABEL[s],
      books: (library.books ?? []).filter((b) => (b.status ?? 'none') === s && match(b.title, b.authors.join(' '), b.review)),
    })).filter((s) => s.books.length),
  );


  // --- search: this canvas and your other canvases, above the library --------
  let searchInput: HTMLInputElement | undefined = $state();
  let list: HTMLDivElement | undefined = $state();
  let allOnCanvas = $state(false);
  $effect(() => {
    void q;
    allOnCanvas = false;
  });

  // ⌘K, / and the search buttons put the cursor here (see openSearch).
  $effect(() => {
    if (!ui.focusSearch || !searchInput) return;
    ui.focusSearch = false;
    // ⌘K searches everything, whatever source the panel was left on.
    tab = 'inbox';
    kind = 'all';
    searchInput.focus();
    searchInput.select();
  });

  function ranks<T>(items: T[], text: (t: T) => { title: string; sub?: string; terms?: string }) {
    return items
      .map((item) => ({ item, s: matchScore(text(item), words) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.item);
  }

  const onThisCanvas = $derived(
    words.length ? ranks((board.canvas?.nodes ?? []).map((n) => ({ n, l: nodeLabel(n) })), (x) => ({ title: x.l.title, sub: x.l.sub })) : [],
  );
  const otherCanvases = $derived(
    words.length
      ? ranks(
          board.list.filter((c) => !(c.rkey === board.rkey && c.visibility === board.visibility)),
          (c) => ({ title: c.name, terms: 'canvas' }),
        ).slice(0, 4)
      : [],
  );
  /** Semble collections, Popfeed lists, Skyboard boards and Lichen wikis aren't inbox items, so searching everything finds them here. */
  const collections = $derived(
    words.length && tab === 'inbox' && kind === 'all' ? ranks(libraryEntries().filter((e) => e.payload.kind === 'collection' && (!hidePlaced || !collectionPlaced(e.payload))), (e) => e).slice(0, 4) : [],
  );

  const narrowScreen = () => window.innerWidth <= 720;

  function jumpTo(n: CanvasNode) {
    board.selected = [n.id];
    // On a phone the panel covers the canvas.
    if (narrowScreen()) setLibraryOpen(false);
    focusOn(n);
    // So Delete, Enter and Escape act on the card it just selected.
    focusCanvas();
  }

  async function goToCanvas(c: (typeof board.list)[number]) {
    filter = '';
    if (narrowScreen()) setLibraryOpen(false);
    await openCanvas(c.rkey, c.visibility);
    focusCanvas();
  }

  /** The rows you can move between with the arrow keys, in order. */
  const rows = () => [...(list?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];

  /** A row's own action: a result button presses itself; a library row adds what it holds. */
  function act(row: HTMLElement | undefined) {
    if (!row) return;
    if (row.tagName === 'BUTTON') row.click();
    else row.querySelector<HTMLElement>('.add')?.click();
  }

  /**
   * Enter in the box: go to the top result, or add it when that's a single
   * thing not yet placed. A whole collection, or something already here, only
   * gets the focus, so Enter never drops a frame or a duplicate by surprise.
   */
  function actFirst() {
    const row = rows()[0];
    if (!row) return;
    if (row.tagName === 'BUTTON' || (!row.hasAttribute('data-frame') && !row.querySelector('.add.placed'))) act(row);
    else row.focus();
  }

  function closeLibrary() {
    setLibraryOpen(false);
    focusCanvas();
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      rows()[0]?.focus();
      e.preventDefault();
    } else if (e.key === 'Enter' && q) {
      actFirst();
      e.preventDefault();
    } else if (e.key === 'Escape') {
      // First clear the search, then close the library.
      if (filter) filter = '';
      else closeLibrary();
      e.preventDefault();
    }
  }

  function onListKey(e: KeyboardEvent) {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
    if (!row || (e.target !== row && e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    // Typing on a result goes on refining the search rather than firing canvas shortcuts.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.stopPropagation();
      searchInput?.focus();
      return;
    }
    const all = rows();
    const i = all.indexOf(row);
    if (e.key === 'ArrowDown') all[i + 1]?.focus();
    else if (e.key === 'ArrowUp') (i > 0 ? all[i - 1] : searchInput)?.focus();
    else if (e.key === 'Enter') act(row);
    else if (e.key === 'Escape') closeLibrary();
    else return;
    e.preventDefault();
  }
</script>

<aside class="panel island" aria-label="Library">
  <header class="head">
    <strong>Library</strong>
    <span class="hint">{coarsePointer() ? 'Tap + to put one on the canvas' : 'Drag onto the canvas or press +'}</span>
    <button class="icon-btn close" aria-label="Close library" title="Close (L)" onclick={() => setLibraryOpen(false)}><Icon name="close" size={16} /></button>
  </header>
  <label class="filter library-search">
    <Icon name="search" size={15} />
    <input
      type="search"
      placeholder="Search this canvas and your library"
      aria-label="Search this canvas and your library"
      bind:this={searchInput}
      bind:value={filter}
      onkeydown={onSearchKey}
      autocomplete="off"
      spellcheck="false"
    />
  </label>
  <div class="bar">
    <SourcePicker value={choice} label={choiceLabel} {groups} onpick={choose} />
    {#if tab === 'inbox' && kind === 'all' && !q && (switches.length > 1 || hidden.length || switched.length)}
      {@const off = switches.filter((k) => !shows(k)).length}
      <SourcePicker
        name="Kinds to show"
        icon="filter"
        checked={switches.filter(shows)}
        label={off ? `${off} hidden` : 'Filter'}
        marked={off > 0}
        groups={[{ label: 'Show in the inbox', options: switches.map((k) => ({ id: k, label: KINDS[k].plural, icon: KIND_STYLE[KINDS[k].style].icon, color: KIND_STYLE[KINDS[k].style].color })) }]}
        onpick={switchKind}
      />
    {:else if tab === 'bookmarks' && bookmarkTags.length}
      <SourcePicker
        name="Tag"
        icon="tag"
        value={bookmarkTag}
        label={bookmarkTags.find((t) => t.key === bookmarkTag)?.name ?? 'All tags'}
        marked={!!bookmarkTag}
        groups={[{ label: 'Tagged', options: [{ id: '', label: 'All tags', icon: 'tag' }, ...bookmarkTags.map((t) => ({ id: t.key, label: `${t.name} (${t.count})`, icon: 'tag' as const }))] }]}
        onpick={(t) => (bookmarkTag = t)}
      />
    {/if}
  </div>

  
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="list" bind:this={list} onkeydown={onListKey}>
    {#if q}
      {#if onThisCanvas.length}
        <h3>On this canvas</h3>
        {#each allOnCanvas ? onThisCanvas : onThisCanvas.slice(0, 5) as { n, l } (n.id)}
          <button class="item result" data-row onclick={() => jumpTo(n)} title="Go to it">
            <span class="kind-icon"><Icon name={KIND_ICON[l.kind]} size={14} /></span>
            <span class="main">
              <span class="snippet">{l.title}</span>
              <span class="meta">{l.sub}</span>
            </span>
          </button>
        {/each}
        {#if !allOnCanvas && onThisCanvas.length > 5}
          <button class="more" data-row onclick={() => (allOnCanvas = true)}>Show all {onThisCanvas.length} on this canvas</button>
        {/if}
      {/if}
      {#if otherCanvases.length}
        <h3>Your other canvases</h3>
        {#each otherCanvases as c (c.visibility + c.rkey)}
          <button class="item result" data-row onclick={() => goToCanvas(c)} title="Open this canvas">
            <span class="kind-icon"><Icon name={c.visibility === 'private' ? 'lock' : 'people'} size={14} /></span>
            <span class="main">
              <span class="snippet">{c.name}</span>
              <span class="meta">{c.nodeCount} item{c.nodeCount === 1 ? '' : 's'}</span>
            </span>
          </button>
        {/each}
      {/if}
      <h3 class="from">From {tab === 'inbox' && kind === 'all' ? 'your library' : choiceLabel}</h3>
    {/if}
    {#if tab === 'inbox'}
      <label class="toggle"><input type="checkbox" bind:checked={hidePlaced} /> Hide what's already on this canvas</label>
      {#if !me?.skyreader && !q}
        <div class="nudge">
          <span>Your Skyreader saves and highlights can show here too.</span>
          <button class="link" onclick={() => connectSkyreader()}>Connect</button>
        </div>
      {/if}
      {#each collections as e (e.key)}
        <div class="item" data-row data-frame tabindex="-1" draggable="true" role="listitem" ondragstart={(ev) => dragStart(ev, e.payload)} {@attach previewOf(payloadContent(e.payload))}>
          <span class="kind-icon"><Icon name={e.icon} size={14} /></span>
          <div class="main">
            <div class="snippet"><strong>{e.title}</strong></div>
            <div class="meta">{e.sub} · adds as a live list</div>
          </div>
          <button class="add" class:placed={collectionPlaced(e.payload)} title="Add it as a card that lists what's in it" onclick={() => place(e.payload)}><Icon name={collectionPlaced(e.payload) ? 'check' : 'plus'} size={14} /></button>
        </div>
      {/each}
      {#each inboxRows as { i, head } (i.key)}
        {#if head}<h3 class="day">{head}</h3>{/if}
        <div class="item line" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, i.payload)} {@attach previewOf(payloadContent(i.payload))}>
          <span class="kind-icon" role="img" aria-label={KINDS[i.kind].one} title={KINDS[i.kind].one} style:color={KIND_STYLE[KINDS[i.kind].style].color} style:background={KIND_STYLE[KINDS[i.kind].style].tint}
            ><Icon name={KIND_STYLE[KINDS[i.kind].style].icon} size={14} /></span
          >
          <div class="main">
            <div class="snippet" class:quote={i.kind === 'highlight'} title={i.title}>{i.kind === 'highlight' ? `“${i.title}”` : i.title}</div>
            {#if i.sub}
              <div class="meta">
                {#if favicon(i.url)}<img class="favicon" src={favicon(i.url)} alt="" loading="lazy" referrerpolicy="no-referrer" onerror={(e) => ((e.currentTarget as HTMLElement).hidden = true)} />{/if}
                <span>{i.sub}</span>
              </div>
            {/if}
          </div>
          <span class="end">
            <span class="when" title={Number.isNaN(Date.parse(i.at)) ? undefined : new Date(i.at).toLocaleString()}>{relativeTime(i.at)}</span>
            <button class="add" class:placed={isPlaced(i)} title="Add to canvas" onclick={() => place(i.payload)}><Icon name={isPlaced(i) ? 'check' : 'plus'} size={14} /></button>
          </span>
        </div>
      {/each}
      {#each inboxErrors as err}<p class="error">{err}</p>{/each}
      {#if library.sembleError && shows('card')}
        <button class="more" onclick={loadSemble}>Try Semble again</button>
      {/if}
      {#if library.bookmarksError && shows('bookmark')}
        <button class="more" onclick={loadYourBookmarks}>Try bookmarks again</button>
      {/if}
      {#if library.articlesError && shows('article')}
        <button class="more" onclick={loadLongform}>Try articles again</button>
      {/if}
      {#if library.popfeedError && shows('popfeed')}
        <button class="more" onclick={loadPopfeed}>Try Popfeed again</button>
      {/if}
      {#if inbox.length > shown}
        <button class="more" onclick={() => (shown += 100)}>Show more</button>
      {:else if inboxLoading}
        <p class="muted">Loading…</p>
      {:else if canLoadOlder}
        <button class="more" onclick={loadOlder}>Load older</button>
      {:else if inbox.length === 0}
        <p class="muted">{hidePlaced || kind !== 'all' || hidden.length || q ? 'Nothing here with these filters.' : 'Nothing captured yet.'}</p>
      {/if}
    {:else if tab === 'bluesky'}
      <form class="paste" onsubmit={addPasted}>
        <input placeholder="Paste any post link, web link or at:// address" bind:value={pasted} inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other" />
        <button type="submit">Add</button>
      </form>
      {#if pasteError}<p class="error">{pasteError}</p>{/if}
      <h3>Your posts</h3>
      {#each posts.filter((p) => match(p.text, p.external?.title)) as p (p.uri)}
        {@const payload: Payload = { kind: 'record', uri: p.uri, cid: p.cid }}
        <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
          <div class="main">
            <div class="meta">{relativeTime(p.createdAt)}{#if p.images.length} · {p.images.length} image{p.images.length > 1 ? 's' : ''}{/if}</div>
            <div class="snippet">{p.text || p.external?.title || '(no text)'}</div>
          </div>
          <button class="add" class:placed={onCanvas(p.uri)} title="Add to canvas" onclick={() => place(payload)}><Icon name={onCanvas(p.uri) ? 'check' : 'plus'} size={14} /></button>
        </div>
      {/each}
      {#if library.postsError}<p class="error">{library.postsError}</p>{/if}
      {#if library.postCursor}
        <button class="more" disabled={library.postsLoading} onclick={morePosts}>{library.postsLoading ? 'Loading…' : 'Load more'}</button>
      {:else if library.postsLoading}
        <p class="muted">Loading…</p>
      {:else if posts.length === 0}
        <p class="muted">No posts yet.</p>
      {/if}
    {:else if tab === 'semble'}
      {#if library.sembleLoading}
        <p class="muted">Loading your Semble library…</p>
      {:else if library.sembleError}
        <p class="error">{library.sembleError}</p>
        <button class="more" onclick={loadSemble}>Try again</button>
      {:else if semble}
        {#if semble.collections.length === 0 && semble.loose.length === 0}
          <p class="muted">No Semble cards or collections in your repo.</p>
        {/if}
        {#each semble.collections.filter((c) => match(c.name, c.description) || c.cardUris.some((u) => match(semble?.cards.get(u)?.title))) as c (c.uri)}
          {@const payload: Payload = { kind: 'collection', uri: c.uri, cid: c.cid, name: c.name, cardUris: c.cardUris }}
          <div class="collection">
            <div class="item" data-row data-frame tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <button class="twisty" onclick={() => (openCollections[c.uri] = !openCollections[c.uri])} aria-label="Show cards"
                >{openCollections[c.uri] ? '▾' : '▸'}</button
              >
              <div class="main">
                <div class="snippet"><strong>{c.name}</strong></div>
                <div class="meta">{c.cardUris.length} card{c.cardUris.length === 1 ? '' : 's'} · adds as a live list</div>
              </div>
              <button class="add" class:placed={collectionPlaced(payload)} title="Add the collection as a card that lists what's in it" onclick={() => place(payload)}><Icon name={collectionPlaced(payload) ? 'check' : 'plus'} size={14} /></button>
            </div>
            {#if openCollections[c.uri]}
              {#each c.cardUris as uri (uri)}
                {@const card = semble.cards.get(uri)}
                {@const cardPayload: Payload = { kind: 'record', uri, cid: card?.cid }}
                <div class="item nested" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, cardPayload)} {@attach previewOf(payloadContent(cardPayload))}>
                  <div class="main">
                    <div class="snippet">{card?.title ?? uri}</div>
                    {#if card?.site}<div class="meta">{card.site}</div>{/if}
                  </div>
                  <button class="add" class:placed={cardPlaced(uri)} onclick={() => place(cardPayload)}><Icon name={cardPlaced(uri) ? 'check' : 'plus'} size={14} /></button>
                </div>
              {/each}
            {/if}
          </div>
        {/each}
        {#if semble.loose.length}
          <h3>Cards in no collection</h3>
          {#each semble.loose.filter((u) => match(semble?.cards.get(u)?.title, semble?.cards.get(u)?.text)) as uri (uri)}
            {@const card = semble.cards.get(uri)!}
            {@const payload: Payload = { kind: 'record', uri, cid: card.cid }}
            <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <div class="main">
                <div class="snippet">{card.kind === 'note' ? card.text : card.title}</div>
                {#if card.site}<div class="meta">{card.site}</div>{/if}
              </div>
              <button class="add" class:placed={cardPlaced(uri)} onclick={() => place(payload)}><Icon name={cardPlaced(uri) ? 'check' : 'plus'} size={14} /></button>
            </div>
          {/each}
        {/if}
      {/if}
    {:else if tab === 'skyreader'}
      {#if !me?.skyreader}
        <div class="connect">
          <p>Your Skyreader saves and highlights live in your private space.</p>
          <p>Canvas needs read access to them. It never writes to Skyreader, and a canvas only stores the address of a save, so what you place stays private.</p>
          <button class="primary" onclick={() => connectSkyreader()}>Connect Skyreader</button>
        </div>
      {:else}
        <div class="seg">
          <button class:on={skyView === 'saves'} onclick={() => (skyView = 'saves')}>Saves ({saves.length})</button>
          <button class:on={skyView === 'highlights'} onclick={() => (skyView = 'highlights')}>Highlights ({highlights.length})</button>
        </div>
        {#if library.skyLoading}
          <p class="muted">Loading…</p>
        {:else if library.skyError}
          <p class="error">{library.skyError}</p>
          <button class="more" onclick={loadSkyreader}>Try again</button>
          <button class="more" onclick={() => connectSkyreader()}>Connect again</button>
        {:else if skyView === 'saves'}
          {#if saves.length === 0}<p class="muted">No saves in your Skyreader space.</p>{/if}
          {#each saves.filter((s) => match(s.value.title, s.value.domain, s.value.author)) as s (s.uri)}
            {@const payload: Payload = { kind: 'space', uri: s.uri }}
            <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <div class="main">
                <div class="snippet">{s.value.title || s.value.url || 'Untitled'}</div>
                <div class="meta">{[s.value.domain, relativeTime(s.value.savedAt)].filter(Boolean).join(' · ')}</div>
              </div>
              <button class="add" class:placed={onCanvas(s.uri)} onclick={() => place(payload)}><Icon name={onCanvas(s.uri) ? 'check' : 'plus'} size={14} /></button>
            </div>
          {/each}
        {:else}
          {#if highlights.length === 0}<p class="muted">No highlights in your Skyreader space.</p>{/if}
          {#each highlights.filter((h) => match(highlightPassage(h.value), highlightComment(h.value), h.value.target?.title)) as h (h.uri)}
            {@const payload: Payload = { kind: 'space', uri: h.uri }}
            <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <div class="main">
                <div class="snippet quote">“{highlightPassage(h.value)}”</div>
                <div class="meta">{h.value.target?.title ?? ''}</div>
              </div>
              <button class="add" class:placed={onCanvas(h.uri)} onclick={() => place(payload)}><Icon name={onCanvas(h.uri) ? 'check' : 'plus'} size={14} /></button>
            </div>
          {/each}
        {/if}
      {/if}
    {:else if tab === 'margin'}
      {#if library.marginLoading && !library.margin.length}
        <p class="muted">Loading…</p>
      {:else if library.marginError}
        <p class="error">{library.marginError}</p>
        <button class="more" onclick={loadMargin}>Try again</button>
      {:else}
        {#if library.margin.length === 0}<p class="muted">No public Margin highlights in your repo.</p>{/if}
        {#each library.margin.filter((m) => match(highlightPassage(m.note), highlightComment(m.note), m.note.target?.title)) as m (m.uri)}
          {@const payload: Payload = { kind: 'record', uri: m.uri }}
          <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
            <div class="main">
              <div class="snippet quote">“{highlightPassage(m.note)}”</div>
              {#if highlightComment(m.note)}<div class="meta">{highlightComment(m.note)}</div>{/if}
              <div class="meta">{[m.note.target?.title, relativeTime(m.note.createdAt)].filter(Boolean).join(' · ')}</div>
            </div>
            <button class="add" class:placed={onCanvas(m.uri)} onclick={() => place(payload)}><Icon name={onCanvas(m.uri) ? 'check' : 'plus'} size={14} /></button>
          </div>
        {/each}
      {/if}
    {:else if tab === 'bookmarks'}
      {#if library.bookmarksLoading && !library.bookmarks}
        <p class="muted">Loading your bookmarks…</p>
      {:else if library.bookmarksError}
        <p class="error">{library.bookmarksError}</p>
        <button class="more" onclick={loadYourBookmarks}>Try again</button>
      {:else if library.bookmarks}
        {#if library.bookmarks.length === 0}
          <p class="muted">No public bookmarks in your repo. Ones you make in kipclip or Margin show here.</p>
        {:else if bookmarksShown.length === 0}
          <p class="muted">No bookmarks match.</p>
        {/if}
        {#each bookmarksShown.slice(0, shown) as b (b.uri)}
          {@const payload: Payload = { kind: 'record', uri: b.uri, cid: b.cid }}
          <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
            <div class="main">
              <div class="snippet">{refLabel(b.uri).title}</div>
              <div class="meta">{[b.site, relativeTime(b.createdAt)].filter(Boolean).join(' · ')}</div>
              {#if b.tags.length}<div class="meta">{tagLine(b)}</div>{/if}
            </div>
            <button class="add" class:placed={onCanvas(b.uri)} title="Add to canvas" onclick={() => place(payload)}><Icon name={onCanvas(b.uri) ? 'check' : 'plus'} size={14} /></button>
          </div>
        {/each}
        {#if bookmarksShown.length > shown}<button class="more" onclick={() => (shown += 100)}>Show more</button>{/if}
      {/if}
    {:else if tab === 'events'}
      {#if library.eventsLoading && !library.events.length}
        <p class="muted">Loading…</p>
      {:else if library.eventsError}
        <p class="error">{library.eventsError}</p>
        <button class="more" onclick={loadEvents}>Try again</button>
      {:else}
        {@const shownEvents = library.events.filter((e) => match(e.event.name, e.event.description, ...e.event.places))}
        {#if library.events.length === 0}<p class="muted">No calendar events or RSVPs in your repo. Events you make or answer in Smoke Signal show here.</p>{/if}
        {#each shownEvents as e, i (e.uri)}
          {@const payload: Payload = { kind: 'record', uri: e.uri, cid: e.cid }}
          {#if i === 0 && !isPast(e.event)}<h3>Upcoming</h3>{/if}
          {#if isPast(e.event) && (i === 0 || !isPast(shownEvents[i - 1].event))}<h3>Past</h3>{/if}
          <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(ev) => dragStart(ev, payload)} {@attach previewOf(payloadContent(payload))}>
            <span class="kind-icon"><Icon name="calendar" size={14} /></span>
            <div class="main">
              <div class="snippet">{e.event.name}</div>
              <div class="meta">{[eventWhen(e.event), eventWhere(e.event)].filter(Boolean).join(' · ')}</div>
              {#if e.rsvp || e.mine}<div class="meta">{[e.rsvp ? RSVP_LABEL[e.rsvp] : '', e.mine ? 'Your event' : ''].filter(Boolean).join(' · ')}</div>{/if}
            </div>
            <button class="add" class:placed={onCanvas(e.uri)} title="Add to canvas" onclick={() => place(payload)}><Icon name={onCanvas(e.uri) ? 'check' : 'plus'} size={14} /></button>
          </div>
        {/each}
        {#if library.eventsMissing}
          <p class="muted">{library.eventsMissing} event{library.eventsMissing === 1 ? '' : 's'} you answered couldn’t be read (deleted, or its server is down).</p>
        {/if}
      {/if}
    {:else if tab === 'tangled'}
      <div class="seg">
        <button class:on={tangledView === 'repos'} onclick={() => (tangledView = 'repos')}>Repos ({tangled?.repos.length ?? 0})</button>
        <button class:on={tangledView === 'issues'} onclick={() => (tangledView = 'issues')}>Issues ({tangled?.issues.length ?? 0})</button>
        <button class:on={tangledView === 'pulls'} onclick={() => (tangledView = 'pulls')}>Pulls ({tangled?.pulls.length ?? 0})</button>
      </div>
      {#if library.tangledLoading && !tangled}
        <p class="muted">Loading…</p>
      {:else if library.tangledError}
        <p class="error">{library.tangledError}</p>
        <button class="more" onclick={loadTangled}>Try again</button>
      {:else if tangled}
        {#if tangledShown.length === 0}
          <p class="muted">
            {q ? 'Nothing matches.' : tangledView === 'repos' ? 'No Tangled repos in your account.' : `You haven’t opened any Tangled ${tangledView === 'issues' ? 'issues' : 'pull requests'}.`}
          </p>
        {/if}
        {#each tangledShown as i (i.uri)}
          {@const payload: Payload = { kind: 'record', uri: i.uri, cid: i.cid }}
          <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
            <div class="main">
              {#if i.kind === 'repo'}
                <div class="snippet"><strong>{i.name}</strong></div>
                <div class="meta">{[i.description, relativeTime(i.createdAt)].filter(Boolean).join(' · ')}</div>
              {:else}
                <div class="snippet">{i.title}</div>
                <div class="meta">
                  {[i.repo && tangledRepoName.get(i.repo), i.kind === 'pull' && i.sourceBranch && `from ${i.sourceBranch}`, relativeTime(i.createdAt)]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              {/if}
            </div>
            <button class="add" class:placed={onCanvas(i.uri)} title="Add to canvas" onclick={() => place(payload)}><Icon name={onCanvas(i.uri) ? 'check' : 'plus'} size={14} /></button>
          </div>
        {/each}
      {/if}
    {:else if tab === 'skyboard'}
      {#if library.skyboardLoading && !library.skyboard}
        <p class="muted">Loading your Skyboard boards…</p>
      {:else if library.skyboardError}
        <p class="error">{library.skyboardError}</p>
        <button class="more" onclick={loadSkyboard}>Try again</button>
      {:else if library.skyboard}
        {@const boards = library.skyboard.filter((b) => match(b.name, b.description))}
        {#if boards.length === 0}<p class="muted">{q ? 'No boards match.' : 'No Skyboard boards in your account.'}</p>{/if}
        {#each boards as b (b.uri)}
          {@const payload: Payload = { kind: 'collection', uri: b.uri, cid: b.cid, name: b.name, cardUris: [] }}
          <div class="collection">
            <div class="item" data-row data-frame tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <button class="twisty" onclick={() => (openCollections[b.uri] = !openCollections[b.uri])} aria-label="Show tasks" aria-expanded={!!openCollections[b.uri]}
                >{openCollections[b.uri] ? '▾' : '▸'}</button
              >
              <div class="main">
                <div class="snippet"><strong>{b.name}</strong></div>
                <div class="meta">{[b.description, 'adds as a live board'].filter(Boolean).join(' · ')}</div>
              </div>
              <button class="add" class:placed={collectionPlaced(payload)} title="Add the board as a card that lists its tasks" onclick={() => place(payload)}><Icon name={collectionPlaced(payload) ? 'check' : 'plus'} size={14} /></button>
            </div>
            {#if openCollections[b.uri]}
              {@const members = collectionMembers(b.uri)}
              {#if members.state === 'loading'}
                <p class="muted">Reading its tasks…</p>
              {:else if members.state === 'error'}
                <p class="error">{members.message}</p>
                <button class="more" onclick={() => refreshCollection(b.uri)}>Try again</button>
              {:else}
                {#if members.uris.length === 0}<p class="muted">No tasks on it yet.</p>{/if}
                {#each (members.sections ?? []).filter((s) => s.uris.length) as s, i (i)}
                  <h3 class="column">{s.name} ({s.uris.length})</h3>
                  {#each s.uris as uri (uri)}
                    {@const task = skyboardTask(uri)}
                    {@const taskPayload: Payload = { kind: 'record', uri }}
                    <div class="item nested" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, taskPayload)} {@attach previewOf(payloadContent(taskPayload))}>
                      <div class="main">
                        <div class="snippet">{task?.title ?? uri}</div>
                        {#if task?.labels.length}<div class="meta">{task.labels.map((l) => l.name).join(' · ')}</div>{/if}
                      </div>
                      <button class="add" class:placed={onCanvas(uri)} title="Add to canvas" onclick={() => place(taskPayload)}><Icon name={onCanvas(uri) ? 'check' : 'plus'} size={14} /></button>
                    </div>
                  {/each}
                {/each}
              {/if}
            {/if}
          </div>
        {/each}
      {/if}
    {:else if tab === 'lichen'}
      {#if library.lichenLoading && !library.lichen}
        <p class="muted">Loading your Lichen wikis…</p>
      {:else if library.lichenError}
        <p class="error">{library.lichenError}</p>
        <button class="more" onclick={loadLichen}>Try again</button>
      {:else if library.lichen}
        {#if library.lichen.length === 0}<p class="muted">You have no public Lichen wikis. To add someone else’s, or one note, paste its link on the canvas.</p>{/if}
        {@const wikis = library.lichen.map((w) => {
          const members = openCollections[w.uri] ? collectionMembers(w.uri) : undefined;
          const named = match(w.name, w.description);
          const notes = members?.state === 'ok' ? members.uris.filter((u) => named || match(members.rows?.get(u)?.title)) : [];
          return { w, members, notes, shown: named || notes.length > 0 };
        }).filter((x) => x.shown)}
        {#if q && library.lichen.length && !wikis.length}<p class="muted">No wikis match.</p>{/if}
        {#each wikis as { w, members, notes } (w.uri)}
          {@const payload: Payload = { kind: 'collection', uri: w.uri, name: w.name, cardUris: [] }}
          <div class="collection">
            <div class="item" data-row data-frame tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)}>
              <button class="twisty" onclick={() => (openCollections[w.uri] = !openCollections[w.uri])} aria-label="Show notes" aria-expanded={!!openCollections[w.uri]}
                >{openCollections[w.uri] ? '▾' : '▸'}</button
              >
              <div class="main">
                <div class="snippet"><strong>{w.name}</strong></div>
                <div class="meta">{[w.yours ? '' : 'You write in it', `${w.noteCount} note${w.noteCount === 1 ? '' : 's'}`, 'adds as a live list'].filter(Boolean).join(' · ')}</div>
              </div>
              <button class="add" class:placed={collectionPlaced(payload)} title="Add the wiki as a card that lists its notes" onclick={() => place(payload)}><Icon name={collectionPlaced(payload) ? 'check' : 'plus'} size={14} /></button>
            </div>
            {#if members?.state === 'loading'}
              <p class="muted">Reading its notes…</p>
            {:else if members?.state === 'error'}
              <p class="error">{members.message}</p>
              <button class="more" onclick={() => refreshCollection(w.uri)}>Try again</button>
            {:else if members?.state === 'ok'}
              {#if members.uris.length === 0}<p class="muted">No notes in it yet.</p>{/if}
              {#each notes as uri (uri)}
                {@const notePayload: Payload = { kind: 'record', uri }}
                <div class="item nested" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, notePayload)} {@attach previewOf(payloadContent(notePayload))}>
                  <div class="main"><div class="snippet">{members.rows?.get(uri)?.title ?? uri}</div></div>
                  <button class="add" class:placed={onCanvas(uri)} title="Add to canvas" onclick={() => place(notePayload)}><Icon name={onCanvas(uri) ? 'check' : 'plus'} size={14} /></button>
                </div>
              {/each}
            {/if}
          </div>
        {/each}
      {/if}
    {:else if tab === 'books'}
      {#if library.booksLoading && !library.books}
        <p class="muted">Loading your Bookhive books…</p>
      {:else if library.booksError}
        <p class="error">{library.booksError}</p>
        <button class="more" onclick={loadBooks}>Try again</button>
      {:else if library.books}
        {#if library.books.length === 0}<p class="muted">No Bookhive books in your repo.</p>{/if}
        {#each shelves as s (s.status)}
          <h3>{s.label} ({s.books.length})</h3>
          {#each s.books as b (b.uri)}
            {@const payload: Payload = { kind: 'record', uri: b.uri, cid: b.cid }}
            <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <div class="main">
                <div class="snippet">{b.title}</div>
                <div class="meta">{bookLine({ ...b, status: undefined })}</div>
              </div>
              <button class="add" class:placed={onCanvas(b.uri)} title="Add to canvas" onclick={() => place(payload)}><Icon name={onCanvas(b.uri) ? 'check' : 'plus'} size={14} /></button>
            </div>
          {/each}
        {/each}
      {/if}
    {:else if tab === 'popfeed'}
      {#if library.popfeedLoading && !library.popfeed}
        <p class="muted">Loading your Popfeed reviews and lists…</p>
      {:else if library.popfeedError}
        <p class="error">{library.popfeedError}</p>
        <button class="more" onclick={loadPopfeed}>Try again</button>
      {:else if library.popfeed}
        {@const pf = library.popfeed}
        {#if pf.lists.length === 0 && pf.reviews.length === 0}
          <p class="muted">No Popfeed reviews or lists in your repo.</p>
        {/if}
        {@const lists = pf.lists.filter((l) => match(l.name, l.description) || l.itemUris.some((u) => match(pf.items.get(u)?.title)))}
        {#if lists.length}<h3>Lists</h3>{/if}
        {#each lists as l (l.uri)}
          {@const payload: Payload = { kind: 'collection', uri: l.uri, cid: l.cid, name: l.name, cardUris: l.itemUris }}
          <div class="collection">
            <div class="item" data-row data-frame tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
              <button class="twisty" onclick={() => (openCollections[l.uri] = !openCollections[l.uri])} aria-label="Show items"
                >{openCollections[l.uri] ? '▾' : '▸'}</button
              >
              <div class="main">
                <div class="snippet"><strong>{l.name}</strong></div>
                <div class="meta">{l.itemUris.length} item{l.itemUris.length === 1 ? '' : 's'} · adds as a live list</div>
              </div>
              <button class="add" class:placed={collectionPlaced(payload)} title="Add the list as a card that lists what's in it" onclick={() => place(payload)}><Icon name={collectionPlaced(payload) ? 'check' : 'plus'} size={14} /></button>
            </div>
            {#if openCollections[l.uri]}
              {#each l.itemUris as uri (uri)}
                {@const item = pf.items.get(uri)}
                {@const itemPayload: Payload = { kind: 'record', uri, cid: item?.cid }}
                <div class="item nested" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, itemPayload)} {@attach previewOf(payloadContent(itemPayload))}>
                  <div class="main">
                    <div class="snippet">{item?.title ?? uri}</div>
                    <div class="meta">{[item?.type, item?.year, item?.status].filter(Boolean).join(' · ')}</div>
                  </div>
                  <button class="add" class:placed={onCanvas(uri)} onclick={() => place(itemPayload)}><Icon name={onCanvas(uri) ? 'check' : 'plus'} size={14} /></button>
                </div>
              {/each}
            {/if}
          </div>
        {/each}
        {@const reviews = pf.reviews.filter((r) => match(r.title, r.text, r.credit))}
        {#if reviews.length}<h3>Reviews</h3>{/if}
        {#each reviews as r (r.uri)}
          {@const payload: Payload = { kind: 'record', uri: r.uri, cid: r.cid }}
          <div class="item" data-row tabindex="-1" draggable="true" role="listitem" ondragstart={(e) => dragStart(e, payload)} {@attach previewOf(payloadContent(payload))}>
            <div class="main">
              <div class="snippet"><strong>{r.title}</strong>{#if r.rating !== undefined}&nbsp; <span class="stars">{stars(r.rating)}</span>{/if}</div>
              {#if r.text && !r.spoilers}<div class="meta clip">{r.text}</div>{/if}
              <div class="meta">{[r.type, r.year, relativeTime(r.at)].filter(Boolean).join(' · ')}</div>
            </div>
            <button class="add" class:placed={onCanvas(r.uri)} onclick={() => place(payload)}><Icon name={onCanvas(r.uri) ? 'check' : 'plus'} size={14} /></button>
          </div>
        {/each}
      {/if}
    {/if}
  </div>
</aside>

<style>
  .panel {
    position: absolute;
    left: 12px;
    top: 64px;
    bottom: 16px;
    width: 340px;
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
    padding: 10px 8px 4px 14px;
    font-size: 14px;
  }
  .head .hint {
    flex: 1;
    font-size: 11px;
    color: var(--muted);
  }
  .close {
    min-width: 28px;
    height: 28px;
    padding: 0;
  }
  .bar {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin: 0 10px 6px;
  }
  .filter.library-search {
    flex: none;
    margin: 8px 10px 8px;
  }
  .item.result {
    width: 100%;
    font: inherit;
    color: inherit;
    text-align: left;
    background: none;
    cursor: pointer;
  }
  .item.result .meta {
    display: block;
  }
  .item[data-row]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  h3.from {
    margin-top: 16px;
  }
  .filter {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    color: var(--muted);
    background: var(--paper);
  }
  .filter:focus-within {
    border-color: var(--accent);
  }
  .filter input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 13px;
    padding: 7px 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--ink);
  }
  .list {
    overflow-y: auto;
    padding: 2px 8px 16px;
    flex: 1;
  }
  h3 {
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    margin: 14px 6px 6px;
  }
  .item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 9px 8px 9px 10px;
    border-radius: 9px;
    cursor: grab;
    border: 1px solid transparent;
  }
  .item:hover {
    background: var(--paper);
    border-color: var(--line);
    box-shadow: var(--shadow-sm);
  }
  .item:active {
    cursor: grabbing;
  }
  .item.nested {
    margin-left: 22px;
  }
  h3.column {
    margin-left: 30px;
  }
  .main {
    flex: 1;
    min-width: 0;
  }
  .snippet {
    font-size: 13px;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .meta.clip {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .stars {
    color: #e0a526;
    white-space: nowrap;
  }
  .snippet.quote {
    font-style: italic;
    border-left: 2px solid #f2c94c;
    padding-left: 8px;
  }
  .meta {
    font-size: 11px;
    color: var(--muted);
    margin-top: 3px;
  }
  .add {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--paper);
    color: var(--ink-soft);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .item:hover .add,
  .add:focus-visible,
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
  .toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--muted);
    margin: 2px 2px 8px;
    cursor: pointer;
  }
  .nudge {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--ink-soft);
    background: var(--hover);
    border-radius: 8px;
    padding: 7px 10px;
    margin-bottom: 8px;
  }
  .nudge span {
    flex: 1;
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    font: inherit;
    color: var(--accent);
    text-decoration: underline;
    cursor: pointer;
  }
  /* Inbox rows: one line of title, one of where it's from, the time on the right. */
  .item.line {
    padding: 6px 8px 6px 10px;
    align-items: center;
  }
  .item.line .snippet {
    -webkit-line-clamp: 1;
    line-clamp: 1;
    font-weight: 550;
  }
  .item.line .snippet.quote {
    font-weight: 400;
    border-left: 0;
    padding-left: 0;
  }
  .item.line .meta {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-top: 1px;
    min-width: 0;
  }
  .item.line .meta span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item.line .kind-icon {
    align-self: center;
    margin-top: 0;
  }
  .favicon {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 2px;
  }
  /* The time and the add button share one slot, so the row doesn't shift when one replaces the other. */
  .end {
    flex: none;
    display: grid;
    min-width: 26px;
    justify-items: end;
    align-self: flex-start;
  }
  .end > * {
    grid-area: 1 / 1;
  }
  .when {
    font-size: 11px;
    color: var(--muted);
    margin-top: 2px;
  }
  .item.line:hover .when,
  .item.line:focus-within .when,
  .item.line .end:has(.add.placed) .when {
    visibility: hidden;
  }
  .item.line:focus-within .add {
    opacity: 1;
  }
  /* No hover on touch: show the time and the button side by side. */
  @media (hover: none) {
    .end {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .item.line .when {
      visibility: visible;
    }
  }
  h3.day {
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-size: 10.5px;
    margin: 12px 8px 3px;
  }
  .kind-icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    background: var(--hover);
    color: var(--muted);
    align-self: flex-start;
    margin-top: 2px;
  }
  .twisty {
    background: none;
    border: 0;
    cursor: pointer;
    padding: 0 2px;
    color: var(--muted);
  }
  .paste {
    display: flex;
    gap: 6px;
    margin: 8px 2px 0;
  }
  .paste input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 13px;
    padding: 7px 9px;
    border: 1px dashed var(--line-strong);
    border-radius: 8px;
    background: none;
  }
  .paste input:focus {
    outline: none;
    border-style: solid;
    border-color: var(--accent);
  }
  .paste button,
  .more,
  .seg button {
    font-size: 13px;
    padding: 6px 10px;
    border: 1px solid var(--line);
    background: var(--paper);
    border-radius: 8px;
    cursor: pointer;
  }
  .more {
    margin: 8px 4px;
  }
  .seg {
    display: flex;
    gap: 6px;
    margin: 10px 4px;
  }
  .seg button.on {
    background: var(--ink);
    color: white;
    border-color: var(--ink);
  }
  .connect {
    padding: 8px 6px;
    font-size: 13px;
    line-height: 1.45;
  }
  .primary {
    padding: 8px 14px;
    border-radius: 8px;
    border: 0;
    background: var(--accent);
    color: white;
    cursor: pointer;
  }
  .muted {
    color: var(--muted);
    font-size: 13px;
    margin: 8px 6px;
  }
  .error {
    color: var(--danger);
    font-size: 13px;
    margin: 8px 6px;
  }
  @media (max-width: 720px) {
    .panel {
      left: 8px;
      right: 8px;
      width: auto;
    }
  }
</style>
