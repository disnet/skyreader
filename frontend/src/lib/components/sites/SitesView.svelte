<script module lang="ts">
  import type { Room, Site, SitePost } from '$lib/utils/sites';

  /** What can be done from the page, handed down to its parts. */
  export interface SiteActions {
    pathTo: (site: Site) => string;
    open: (site: Site, post: SitePost) => void;
    save: (site: Site, post: SitePost) => void;
    hide: (site: Site, post: SitePost) => void;
    hideSome: (site: Site) => void;
    setRoom: (site: Site, room: Room) => void;
    unfollow: (site: Site) => void;
    menu: (site: Site) => {
      label: string;
      icon?: string;
      variant?: 'danger';
      active?: boolean;
      section?: string;
      onclick: () => void;
    }[];
  }
</script>

<script lang="ts">
  // Feeds by site: the page is made of the sites the reader follows, each with
  // its latest few posts and as much room as they give it, so one that posts
  // all day takes no more of it than one that posts once a month. An option
  // beside List and Expand, and the iPhone app's Feeds tab on the web.
  // `rkey` shows one site's own page instead.
  import { onMount, tick, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadingState from '$lib/components/LoadingState.svelte';
  import SavedReader from '$lib/components/feed/SavedReader.svelte';
  import { useFeedsVisit } from '$lib/hooks/useFeedsVisit.svelte';
  import { useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { articlesStore } from '$lib/stores/articles.svelte';
  import { feedsVisitStore } from '$lib/stores/feedsVisit.svelte';
  import { packCards } from '$lib/actions/pack-cards';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { sitesStore } from '$lib/stores/sites.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { toastStore, type ToastAction } from '$lib/stores/toast.svelte';
  import { fetchCollectionDoc } from '$lib/utils/collectionPiece';
  import { delayedShow } from '$lib/utils/delayedShow.svelte';
  import { fetchReaderDocument, resolveReaderItem } from '$lib/utils/readerLink';
  import { toggleSavedItemSave } from '$lib/utils/readerSave';
  import { safeHref } from '$lib/utils/sanitize';
  import { FEEDS_PATH, feedPath } from '$lib/utils/viewNav';
  import {
    groupSites,
    MAX_RULES,
    ROOM_NAMES,
    sameRule,
    sharedOpening,
    type SiteRule,
  } from '$lib/utils/sites';
  import HidePosts from './HidePosts.svelte';
  import SiteCard from './SiteCard.svelte';
  import SiteNames from './SiteNames.svelte';
  import SitePage from './SitePage.svelte';

  interface Props {
    /** One site's own page. */
    rkey?: string | null;
    /** Only the sites in this folder. */
    folder?: string | null;
    onReaderChange?: (open: boolean) => void;
  }

  let { rkey = null, folder = null, onReaderChange }: Props = $props();

  const reader = useReaderStack({ onReaderChange: (open) => onReaderChange?.(open) });
  // A visit is a look at all of it, not at one folder or site.
  useFeedsVisit(() => rkey === null && folder === null);
  let marker = $derived(feedsVisitStore.marker);

  let sites = $derived(sitesStore.sites.filter((s) => folder === null || s.folder === folder));
  let site = $derived(rkey === null ? null : sitesStore.get(rkey));

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 60_000);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      now = Date.now();
      void sitesStore.load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  // The scope they come from is made anew whenever the address is.
  let showing = $derived(JSON.stringify([rkey, folder]));
  $effect(() => {
    void showing;
    const one = untrack(() => rkey);
    untrack(() => void (one === null ? sitesStore.load() : sitesStore.lookFor(one)));
  });

  // A site just followed has its first posts a moment later, and nothing says
  // when: look a few times.
  let following = $derived(subscriptionsStore.subscriptions.map((s) => s.rkey).join());
  $effect(() => {
    void following;
    const timers = [1000, 5000, 15_000].map((wait) =>
      setTimeout(() => {
        const isWaiting = subscriptionsStore.subscriptions.some(
          (sub) =>
            Date.now() - Date.parse(sub.createdAt) < 60_000 &&
            !sitesStore.get(sub.rkey)?.posts.length
        );
        if (isWaiting) void sitesStore.refresh();
      }, wait)
    );
    return () => timers.forEach(clearTimeout);
  });

  let groups = $derived(groupSites(sites, marker, now));
  let away = $derived(sites.filter((s) => s.room === 0));
  let awayLine = $derived.by(() => {
    const names = away.map((s) => s.title);
    if (names.length === 0) return null;
    if (names.length === 1) return `${names[0]} has no room here`;
    if (names.length > 3) return `${names.length} sites have no room here`;
    return `${new Intl.ListFormat('en').format(names)} have no room here`;
  });

  let folded = $state(false);
  // Arrange sites, or Done: whichever is there.
  let foldButton = $state<HTMLElement | null>(null);
  let hidingSome = $state<string | null>(null);
  let hidingSite = $derived(hidingSome === null ? null : sitesStore.get(hidingSome));

  const showLoading = delayedShow(() => !sitesStore.loaded && !sitesStore.failed, 150);

  function say(message: string, action?: ToastAction) {
    toastStore.update(toastStore.add(''), 'success', message, action);
  }

  function markRead(from: Site, post: SitePost) {
    if (from.kind === 'document') {
      const author = post.id.split('/')[2] ?? '';
      void itemLabelsStore.markSocialAsRead(
        'document',
        post.id,
        author,
        post.url ?? '',
        post.title,
        !post.read
      );
    } else {
      void itemLabelsStore.markAsRead(from.rkey, post.id, post.url ?? '', post.title, !post.read);
    }
  }

  // The post an answer is awaited for: another one opened meanwhile takes its place.
  let opening: string | null = null;

  async function open(from: Site, post: SitePost) {
    markRead(from, post);
    opening = post.id;
    const item =
      resolveReaderItem(post.id, {
        saves: savesStore.articles,
        getArticle: (guid) => articlesStore.getByGuid(guid),
        documents: socialStore.documents,
      }) ??
      sitesStore.itemFor(post.id) ??
      (await fetchReaderDocument(post.id, fetchCollectionDoc));
    if (opening !== post.id) return;
    opening = null;
    if (item) {
      reader.openReader(item);
      return;
    }
    toastStore.update(
      toastStore.add(''),
      'error',
      'Couldn’t open that.',
      post.url ? { label: 'Open web page', href: post.url } : undefined
    );
  }

  function save(from: Site, post: SitePost) {
    const url = post.url ?? '';
    const about = { url, title: post.title, publishedAt: new Date(post.publishedAt).toISOString() };
    if (from.kind === 'document') {
      void itemLabelsStore.toggleSave(post.id, 'document', url, post.title, {
        type: 'document',
        recordUri: post.id,
        description: post.excerpt || undefined,
        ...about,
      });
    } else {
      void itemLabelsStore.toggleSave(post.id, 'article', url, post.title, {
        type: 'article',
        guid: post.id,
        subscriptionId: subscriptionsStore.getByRkey(from.rkey)?.id,
        author: post.author ?? undefined,
        summary: post.excerpt || undefined,
        imageUrl: post.image ?? undefined,
        ...about,
      });
    }
  }

  function saveOpen(item: FeedDisplayItem) {
    if (item.type === 'saved') {
      void toggleSavedItemSave(item.item);
    } else if (item.type === 'document') {
      const doc = item.item;
      const url = doc.canonicalUrl || doc.path || '';
      void itemLabelsStore.toggleSave(doc.recordUri, 'document', url, doc.title, {
        type: 'document',
        recordUri: doc.recordUri,
        url,
        title: doc.title,
        description: doc.description,
        publishedAt: doc.publishedAt,
      });
    } else {
      const { guid, subscriptionId, url, title, author, summary, imageUrl, publishedAt } =
        item.item;
      void itemLabelsStore.toggleSave(guid, 'article', url, title, {
        type: 'article',
        ...{ guid, subscriptionId, url, title, author, summary, imageUrl, publishedAt },
      });
    }
  }

  async function addRules(to: Site, rules: SiteRule[], message: string) {
    const added = rules.filter((rule) => !to.rules.some((r) => sameRule(r, rule)));
    const landed = await sitesStore.setRules(to.rkey, [...to.rules, ...added].slice(0, MAX_RULES));
    if (!landed) return;
    const undo = () => {
      const rules = sitesStore.get(to.rkey)?.rules ?? [];
      void sitesStore.setRules(
        to.rkey,
        rules.filter((rule) => !added.some((r) => sameRule(r, rule)))
      );
    };
    say(message, { label: 'Undo', run: undo });
  }

  function hide(from: Site, post: SitePost) {
    const alike = sharedOpening(from, post);
    // The next one has the focus then, not the page's start.
    if (focused()?.post.id === post.id) void tick().then(() => moveFocus(1));
    void sitesStore.setHidden(from, post.id, true);
    say('Hidden', {
      label: 'Undo',
      run: () => void sitesStore.setHidden(from, post.id, false),
      also: alike
        ? {
            label: `Hide every “${alike.slice(0, -1)}”`,
            run: () =>
              void addRules(
                sitesStore.get(from.rkey) ?? from,
                [{ title: alike }],
                'Hidden, and any that come'
              ),
          }
        : undefined,
    });
  }

  async function setRoom(of: Site, room: Room) {
    const landed = await sitesStore.setRoom(of.rkey, room);
    // In the list of names it's still there to change back.
    if (!landed || room !== 0 || folded || rkey !== null) return;
    say(`${of.title} is off your page`, {
      label: 'Undo',
      run: () => void sitesStore.setRoom(of.rkey, of.room),
    });
  }

  async function unfollow(from: Site) {
    const id = subscriptionsStore.getByRkey(from.rkey)?.id;
    if (id === undefined || !confirm(`Unfollow ${from.title}?`)) return;
    // Without the subscription, this has no page to be on.
    const onItsPage = rkey !== null;
    await subscriptionsStore.remove(id);
    if (onItsPage) void goto(FEEDS_PATH);
  }

  const actions: SiteActions = {
    pathTo: (to) => feedPath(subscriptionsStore.getByRkey(to.rkey)?.id ?? ''),
    open: (from, post) => void open(from, post),
    save,
    hide,
    hideSome: (from) => (hidingSome = from.rkey),
    setRoom: (of, room) => void setRoom(of, room),
    unfollow: (from) => void unfollow(from),
    menu: (from) => [
      ...ROOM_NAMES.map((label, room) => ({
        label,
        section: 'Room on your page',
        active: from.room === room,
        onclick: () => {
          if (from.room !== room) void setRoom(from, room as Room);
        },
      })),
      {
        label: 'All its posts',
        icon: 'list',
        onclick: () => void goto(actions.pathTo(from)),
      },
      ...(from.rules.length < MAX_RULES
        ? [{ label: 'Hide some posts…', icon: 'eye-off', onclick: () => actions.hideSome(from) }]
        : []),
      {
        label: 'Unfollow',
        icon: 'trash',
        variant: 'danger' as const,
        onclick: () => void unfollow(from),
      },
    ],
  };

  // The keyboard goes from title to title, as j and k do in a list, and on from
  // where it was after the reader, or after the post it was on is hidden.
  let pageEl = $state<HTMLElement | null>(null);
  let place: { id: string; index: number } | null = null;

  // Another page has its own start.
  $effect(() => {
    void showing;
    place = null;
  });

  function keepPlace(e: FocusEvent) {
    const row = (e.target as Element).closest<HTMLElement>('[data-post]');
    const index = titles().findIndex((title) => row?.contains(title));
    if (index >= 0) place = { id: row!.dataset.post!, index };
  }

  function titles(): HTMLElement[] {
    return [...(pageEl?.querySelectorAll<HTMLElement>('[data-post] .title') ?? [])];
  }

  function focused(): { site: Site; post: SitePost } | null {
    const id = document.activeElement?.closest<HTMLElement>('[data-post]')?.dataset.post;
    if (id === undefined || !pageEl?.contains(document.activeElement)) return null;
    const near = document.activeElement?.closest<HTMLElement>('[data-site]')?.dataset.site ?? rkey;
    const at = near ? sitesStore.get(near) : null;
    const post = at && sitesStore.postsOf(at).posts.find((p) => p.id === id);
    const latest = at?.posts.find((p) => p.id === id);
    return at && (latest ?? post) ? { site: at, post: (latest ?? post)! } : null;
  }

  export function moveFocus(by: 1 | -1) {
    const all = titles();
    if (all.length === 0) return;
    const ids = all.map((title) => title.closest<HTMLElement>('[data-post]')?.dataset.post);
    let to = 0;
    if (place) {
      // Where it was, the next one is now.
      const isThere = ids[place.index] === place.id;
      const at = isThere ? place.index : ids.indexOf(place.id);
      to = at >= 0 ? at + by : place.index + Math.min(by, 0);
    }
    const next = all[Math.max(0, Math.min(all.length - 1, to))];
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
  }

  export function hasFocus(): boolean {
    return reader.isOpen || focused() !== null;
  }

  export function saveFocused() {
    const at = focused();
    if (at) save(at.site, at.post);
  }

  export function openFocusedInNewTab() {
    const open = reader.readerItem;
    const at = open ? null : focused();
    if (at) markRead(at.site, at.post);
    const url =
      open?.type === 'document' ? open.item.canonicalUrl : (open?.item.url ?? at?.post.url);
    const href = url && safeHref(url);
    if (href) window.open(href, '_blank', 'noopener');
  }

  async function fold(to: boolean) {
    folded = to;
    await tick();
    pageEl?.scrollIntoView({ block: 'start' });
    foldButton?.focus({ preventScroll: true });
  }
</script>

{#if reader.readerItem}
  {@const item = reader.readerItem}
  <SavedReader readerItem={item} onClose={reader.closeReader} onToggleSave={() => saveOpen(item)} />
{/if}

{#if hidingSite}
  <HidePosts
    site={hidingSite}
    onclose={() => (hidingSome = null)}
    onhide={(rules) => {
      if (hidingSite) void addRules(hidingSite, rules, 'Hidden from your page');
      hidingSome = null;
    }}
  />
{/if}

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="sites"
  class:lies-on-ground={newDesign.active}
  class:hidden-behind-reader={reader.isOpen}
  bind:this={pageEl}
  onfocusin={keepPlace}
>
  {#if rkey !== null}
    {#if site}
      <SitePage {site} {now} {marker} {actions} />
    {:else if sitesStore.failed}
      {@render unreachable()}
    {:else if showLoading.current || sitesStore.loaded}
      <LoadingState />
    {/if}
  {:else if !sitesStore.loaded}
    {#if sitesStore.failed}
      {@render unreachable()}
    {:else if showLoading.current}
      <LoadingState />
    {/if}
  {:else if sites.length === 0}
    <EmptyState
      title="Nothing here yet"
      description="The latest from each site you follow stands here."
      onAction={() => sidebarStore.openAddFeedModal()}
      actionText="Add a site"
    />
  {:else}
    <div class="page">
      {#if folded}
        <div class="arranging">
          <div class="top">
            <h2>Your sites</h2>
            <button
              type="button"
              class="quiet"
              bind:this={foldButton}
              onclick={() => void fold(false)}>Done</button
            >
          </div>
          <SiteNames {sites} {now} {actions} />
          <button type="button" class="quiet add" onclick={() => sidebarStore.openAddFeedModal()}
            >Add a site</button
          >
        </div>
      {:else}
        {#each groups as group, i (group.title)}
          <div class="top">
            <h2>{group.title}</h2>
            {#if i === 0}{@render arrange()}{/if}
          </div>
          <div class="cards" use:packCards={16}>
            {#each group.sites as shown (shown.rkey)}
              <SiteCard site={shown} {now} {marker} {actions} />
            {/each}
          </div>
        {:else}
          <div class="top">
            <h2>Nothing to show</h2>
            {@render arrange()}
          </div>
        {/each}
        <p class="end">
          {#if groups.length > 0}That’s all of it.{/if}
          {#if awayLine}
            <button type="button" class="quiet" onclick={() => void fold(true)}>{awayLine}</button>
          {/if}
        </p>
      {/if}
    </div>
  {/if}
</div>

{#snippet arrange()}
  <button type="button" class="quiet" bind:this={foldButton} onclick={() => void fold(true)}
    >Arrange sites</button
  >
{/snippet}

{#snippet unreachable()}
  <EmptyState
    title="Couldn’t get your sites"
    description="They need a connection the first time."
    onAction={() => void sitesStore.refresh()}
    actionText="Try again"
  />
{/snippet}

<style>
  .page {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    padding: 0.5rem 1rem 1.5rem;
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
  }

  /* As many columns as fit, newest across the top. `packCards` gives each card
     its rows, so the next one starts where it ends. */
  :global(html.new-design) .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 19rem), 1fr));
    grid-auto-rows: 4px;
    align-items: start;
    gap: 0 1rem;
  }

  .top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 1rem;
  }

  .top:not(:first-child) {
    margin-top: 1rem;
  }

  h2 {
    margin: 0;
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
  }

  .quiet {
    padding: 0.25rem 0;
    border: none;
    background: none;
    font: inherit;
    font-size: var(--text-sm);
    color: var(--color-primary);
    cursor: pointer;
  }

  /* The blue that reads on the ground itself. */
  :global(html.new-design) .page > :not(.arranging) .quiet {
    color: var(--color-primary-dark);
  }

  .quiet:hover {
    text-decoration: underline;
  }

  .arranging {
    display: contents;
  }

  /* On the ground, a sheet of its own. */
  :global(html.new-design) .arranging {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    width: 100%;
    max-width: 50rem;
    margin: 0 auto;
    padding: 1rem 1.25rem;
    border-radius: 14px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .add {
    align-self: flex-start;
  }

  .end {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
    margin: 1.25rem 0 0;
    font-size: var(--text-sm);
    text-align: center;
    color: var(--color-text-secondary);
  }

  .hidden-behind-reader {
    visibility: hidden;
    position: fixed;
    pointer-events: none;
  }
</style>
