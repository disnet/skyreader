<script lang="ts">
  import { formatReadTime, minutesToRead } from '$lib/utils/readTime';
  import { goto } from '$app/navigation';
  import { isSavedRowArchived, type FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import {
    normalizeDisplayItem,
    getAuthorLabel,
    getDisplayContent,
    extractSembleMetadata,
    extractMarginMetadata,
  } from '$lib/utils/displayItem';
  import { getExternalArticleLink } from '$lib/utils/linkPost';
  import { linkPageUrl } from '$lib/constants/linkPages';
  import { linkPostContentStore } from '$lib/stores/linkPostContent.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import { shelfStore } from '$lib/stores/shelf.svelte';
  import { integrationSaveStore } from '$lib/stores/integrationSave.svelte';
  import { sembleConnectionStore } from '$lib/stores/sembleConnection.svelte';
  import { mentionLaneItemsStore } from '$lib/stores/mentionLaneItems.svelte';
  import { socialStore } from '$lib/stores/social.svelte';
  import { db } from '$lib/services/db';
  import { saveCollectionPiece, isCollectionPieceSaved } from '$lib/utils/collectionPiece';
  import { sanitizeHtml } from '$lib/utils/sanitize';
  import { formatRelativeDate } from '$lib/utils/date';
  import { siteOf, subscriptionIconUrl } from '$lib/utils/subscriptionDisplay';
  import { subscriptionsStore } from '$lib/stores/subscriptions.svelte';
  import { loadStoredBody } from '$lib/services/itemBody';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { profileService } from '$lib/services/profiles';
  import { bskyEmbed } from '$lib/actions/bsky-embed';
  import { failedSaveBody, hasReadableContent, isFailedSaveBody } from '$lib/utils/saveAnywhere';
  import { mathRender } from '$lib/actions/math-render';
  import { imageLightbox } from '$lib/actions/image-lightbox';
  import { noteMarkers } from '$lib/utils/footnoteNav';
  import { videoTranscript } from '$lib/actions/video-transcript';
  import Icon, { type IconName } from '$lib/components/Icon.svelte';
  import {
    api,
    savedAssetUrl,
    savedFileUrl,
    snapshotImageUrl,
    type SavedSnapshot,
  } from '$lib/services/api';
  import { captureLine, fallBackToKeptImage, withWaybackLink } from '$lib/utils/snapshot';
  import { resolveEpubImages } from '$lib/utils/epubContent';
  import { epubViewMode, setEpubViewMode } from '$lib/utils/epubViewMode';
  import PdfViewer from '$lib/components/feed/PdfViewer.svelte';
  import ReaderToc from '$lib/components/feed/ReaderToc.svelte';
  import ReaderHighlights from '$lib/components/feed/ReaderHighlights.svelte';
  import ReaderFold from '$lib/components/feed/ReaderFold.svelte';
  import FoldTools from '$lib/components/feed/FoldTools.svelte';
  import { domainFromUrl, highlightQuote } from '$lib/utils/highlightSource';
  import { highlightsMarkdown } from '$lib/utils/highlightsMarkdown';
  import { buildReaderToc, currentTocIndex, type TocEntry } from '$lib/utils/readerToc';
  import type { PdfOutlineEntry } from '$lib/utils/pdfOutline';
  import PopoverMenu from '$lib/components/PopoverMenu.svelte';
  import TagMenu from '$lib/components/feed/TagMenu.svelte';
  import LinkContextMenu from '$lib/components/feed/LinkContextMenu.svelte';
  import BottomSheet from '$lib/components/common/BottomSheet.svelte';
  import StyleMenu from '$lib/components/feed/StyleMenu.svelte';
  import StyleOptions from '$lib/components/feed/StyleOptions.svelte';
  import ReaderEnd from '$lib/components/feed/ReaderEnd.svelte';
  import DeskCards from '$lib/components/feed/DeskCards.svelte';
  import ReaderLift, {
    type LiftAction,
    type LiftPlace,
  } from '$lib/components/feed/ReaderLift.svelte';
  import ReaderGround, {
    type GroundAction,
    type GroundRow,
  } from '$lib/components/feed/ReaderGround.svelte';
  import type { DeskEntry } from '$lib/utils/desk';
  import { pageCopy } from '$lib/utils/deskPage';
  import { deskItem, type Leaf } from '$lib/services/deskPageText';
  import { useReaderDesk } from '$lib/hooks/useReaderDesk.svelte';
  import { useReaderStage } from '$lib/hooks/useReaderStage.svelte';
  import { closeFootnotePreview } from '$lib/utils/footnotePreview';
  import { passageText } from '$lib/utils/textSelector';
  import type { Highlight, SavedItem, Subscription } from '$lib/types';
  import { useReaderFold, type FoldView } from '$lib/hooks/useReaderFold.svelte';
  import { STAGE_TOP } from '$lib/utils/readerStage';
  import ReaderDiscussion from '$lib/components/feed/ReaderDiscussion.svelte';
  import SavedFromHere from '$lib/components/feed/SavedFromHere.svelte';
  import ComeBackLater from '$lib/components/feed/ComeBackLater.svelte';
  import { resurfaceStore } from '$lib/stores/resurface.svelte';
  import { savedWatchesStore } from '$lib/stores/savedWatches.svelte';
  import { isResurfaceDue, resurfaceMenuLabel } from '$lib/utils/resurface';
  import { savedFromLabel } from '$lib/utils/savedFrom';
  import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
  import { openKeyInReader, switchKeyInReader } from '$lib/utils/openInReader';
  import { page } from '$app/state';
  import { beforeNavigate } from '$app/navigation';
  import { deskEntryFor, deskStore, isArchived as isArchivedPiece } from '$lib/stores/desk.svelte';
  import { deskPlace, setDone, type DeskPlace } from '$lib/services/finish';
  import ReaderDesk from '$lib/components/feed/ReaderDesk.svelte';
  import { toggleItemRead } from '$lib/services/toggleRead';
  import { safeHref } from '$lib/utils/sanitize';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { samePiece } from '$lib/utils/desk';
  import { copyPage, growPage, shrinkPage } from '$lib/utils/pageGrow';
  import { useOpenPage } from './openPage';
  import { useParagraphTracking } from '$lib/hooks/useParagraphTracking.svelte';
  import { useLinkInterception } from '$lib/hooks/useLinkInterception.svelte';
  import { markSavedLinks } from '$lib/utils/savedLinkMarks';
  import { useHighlights } from '$lib/hooks/useHighlights.svelte';
  import { useSavePanel } from '$lib/hooks/useSavePanel.svelte';
  import { useCommunityHighlights } from '$lib/hooks/useCommunityHighlights.svelte';
  import type { CommunityHighlightGroup } from '$lib/stores/communityHighlights.svelte';
  import { visibleClientRect } from '$lib/utils/paginatedSelection';
  import { auth } from '$lib/stores/auth.svelte';
  import { syncStore } from '$lib/stores/sync.svelte';
  import { linkblogStore } from '$lib/stores/linkblog.svelte';
  import { shareComposerStore } from '$lib/stores/shareComposer.svelte';
  import { blueskyComposerStore } from '$lib/stores/blueskyComposer.svelte';
  import { PUBLIC_APP_HINTS } from '$lib/constants/publicApps';
  import ShareMenu, { type ShareMenuItem } from '$lib/components/feed/ShareMenu.svelte';
  import { shareDraftsStore } from '$lib/stores/shareDrafts.svelte';
  import { recommendsStore, isRecommendable } from '$lib/stores/recommends.svelte';
  import { toastStore } from '$lib/stores/toast.svelte';
  import { shareTargetForDisplayItem } from '$lib/utils/shareTarget';
  import { askAgentMenuItems } from '$lib/utils/askAgentMenu';
  import { isSavedItemSaved, toggleItemSave } from '$lib/utils/readerSave';
  import { readProgressKeys } from '$lib/utils/readProgressKeys';
  import {
    PARAGRAPH_MIN_TEXT,
    PARAGRAPH_SELECTOR,
    sameParagraph,
  } from '$lib/utils/readerParagraphs';
  import HighlightPopover from '$lib/components/feed/HighlightPopover.svelte';
  import OtherVersions from '$lib/components/feed/OtherVersions.svelte';
  import FollowSource from '$lib/components/feed/FollowSource.svelte';
  import { isFollowableSave } from '$lib/utils/saveSiteSuggestions';
  import TouchSelectionBar from '$lib/components/feed/TouchSelectionBar.svelte';
  import HighlightHandles from '$lib/components/feed/HighlightHandles.svelte';
  import CommunityHighlightPopover from '$lib/components/feed/CommunityHighlightPopover.svelte';
  import Marginalia, { MIN_MARGIN_ROOM } from '$lib/components/feed/Marginalia.svelte';
  import { installMarginaliaInk } from '$lib/utils/marginaliaInk';
  import CollectionMagazine from '$lib/components/feed/CollectionMagazine.svelte';
  import QuickCollect from '$lib/components/shelf/QuickCollect.svelte';
  import SaveToLibraryPanel, {
    waitingPicks,
  } from '$lib/components/shelf/SaveToLibraryPanel.svelte';
  import PagedView, { type PagedController } from '$lib/components/feed/PagedView.svelte';
  import { debouncedWrite, lastIndexOnOrBefore, paragraphCache } from '$lib/utils/pagedProgress';
  import { magazineThemeVars } from '$lib/utils/magazineTheme';
  import { preferences, type ReaderViewMode } from '$lib/stores/preferences.svelte';
  import { mobileStore } from '$lib/stores/mediaQuery.svelte';
  import { tick, flushSync, onMount, onDestroy, untrack } from 'svelte';
  import { holdFocus, offerToWorkspace, workspace } from '$lib/workspace/bridge.svelte';
  import { itemForReader } from '$lib/workspace/items';
  import ThenAndNow from './ThenAndNow.svelte';
  import { isWelcomeKey, WELCOME_FEEDBACK_URL } from '$lib/content/welcome';
  import { haveReadIt } from '$lib/utils/sharedCollection';
  import { formatReadingWhen, ordinal, readingLayers, readingTallies } from '$lib/utils/readings';

  let {
    readerItem,
    onClose,
    onArchive: onArchiveProp,
    onRemove: onRemoveProp,
    onToggleSave: onToggleSaveProp,
    onMarkRead,
    markedRead = false,
    shared,
  }: {
    readerItem: FeedDisplayItem;
    onClose: () => void;
    onArchive?: () => void;
    onRemove?: () => void;
    onToggleSave?: () => void;
    // Done with a piece that isn't a save, in a shared collection: a one-way mark,
    // which `markedRead` says is made.
    onMarkRead?: () => void;
    markedRead?: boolean;
    // Read in a shared collection: how many have, and what's next in it. `counts`:
    // whether Done adds this reader to that.
    shared?: {
      name: string;
      readCount: number;
      counts: boolean;
      done: boolean;
      next?: { title: string; onclick: () => void };
    };
  } = $props();

  // Where this page lies, and whether it's the one the reader is in.
  const at = useOpenPage();

  // The welcome tour lives in the app with no save behind it, wherever it opens
  // (the Desk carries it to other surfaces): its host's Save, Archive and Remove
  // would act on a save that doesn't exist, or make one, so it gets none.
  let isWelcome = $derived(isWelcomeKey(readerItem.key));
  let onArchive = $derived(isWelcome ? undefined : onArchiveProp);
  // The Desk carries unsaved pieces to pages that expect only saves (Home, the Queue),
  // which give no way to make one, so the reader has its own. It's kept once used: those
  // pages' Remove knows only the save they opened, not one made here.
  let savedHere = $state<string | null>(null);
  let unsaved = $derived.by(() => {
    if (isSaved || comeBackSave) return false;
    // An upload has nothing to save it again from.
    return readerItem.type !== 'saved' || Boolean(readerItem.item.itemGuid || readerItem.item.url);
  });
  let savesItself = $derived.by(
    () => !isWelcome && !onToggleSaveProp && (unsaved || savedHere === itemKey)
  );
  function saveItself() {
    savedHere = itemKey;
    void toggleItemSave(readerItem);
  }
  let onToggleSave = $derived(
    isWelcome ? undefined : (onToggleSaveProp ?? (savesItself ? saveItself : undefined))
  );
  let onRemove = $derived(isWelcome || savesItself ? undefined : onRemoveProp);

  // Saving out to Semble / Margin. The picker is global (mounted in AppShell),
  // so the reader offers these wherever it is hosted rather than only on the
  // pages that used to own the picker's state.
  function saveToSemble() {
    integrationSaveStore.openPicker('semble', extractSembleMetadata(shownItem));
  }

  function saveToMargin() {
    integrationSaveStore.openPicker('margin', extractMarginMetadata(shownItem));
  }

  // Drawing an edge from what you just read. The discussion at the end of the
  // article offers this too, but only there — and an article nobody has written
  // about is exactly when the connection you can draw is the only thing to add.
  // So it also sits in the reader's own menus, where it never depends on what
  // the Atmosphere happened to return.
  function sembleSource() {
    const data = extractSembleMetadata(shownItem);
    return {
      url: data.url,
      title: data.title,
      // Semble keys cards by the exact URL string. If the discussion below has
      // already resolved this article's card page, that page carries the variant
      // Semble actually holds — a plain cache read, null until then.
      cardUrl: mentionLaneItemsStore.get(data.url, 'semble')?.sembleContext?.cardUrl ?? null,
    };
  }

  function connectOnSemble() {
    sembleConnectionStore.openFor(sembleSource());
  }

  let styleMenuOpen = $state(false);
  let styleBtnEl = $state<HTMLButtonElement | null>(null);
  // The bar's menus are desktop-only; crossing to the phone layout closes them
  // rather than leaving one open, unseen, to take keys and reopen on the way back.
  // Crossing the other way, the header shows, whether or not the page was lifted.
  $effect(() => {
    if (mobileStore.isMobile) styleMenuOpen = tagMenuOpen = shareMenuOpen = false;
    else controlsVisible = true;
  });
  let tagMenuOpen = $state(false);
  let overflowMenuOpen = $state(false);
  let overflowRef = $state<HTMLDivElement | null>(null);
  // Desktop: the header is on screen. On a phone: the page is lifted off the
  // ground, with its controls under it (ReaderLift).
  let controlsVisible = $state(!mobileStore.isMobile);
  // Contents and highlights fold the page itself (`fold`, below) where it
  // scrolls. Where it doesn't (pages, an original PDF): a panel under the
  // desktop header, a sheet on mobile.
  let tocOpen = $state(false);
  let tocSheetOpen = $state(false);
  let highlightsOpen = $state(false);
  let highlightsSheetOpen = $state(false);
  let lastScrollY = $state(0);
  let suppressScrollHide = $state(false);
  let overlayEl: HTMLElement | undefined = $state();
  let readerBodyEl: HTMLElement | undefined = $state();
  let headerRef = $state<HTMLElement | undefined>(undefined);
  // A playing video pins beneath the desktop bar, and rises to the top when the
  // bar slides away (0 on mobile, where the bar isn't shown).
  let headerHeight = $state(0);

  // Reading-progress indicator: fills left-to-right as the reader scrolls through
  // the article body. Scroll-driven (not paragraph-driven) for smooth
  // frame-by-frame motion; measured against the body's end rather than raw
  // scrollHeight so it hits ~100% at the end of the text, not the bottom of the
  // discussion section below it. It is drawn twice: as the bar's own bottom rail,
  // and as a bare hairline that takes over once the bar slides away.
  let readingProgress = $state(0); // 0–1
  let progressVisible = $state(false);
  let progressRaf: number | null = null;

  // The bar's title slot stays empty while the article's own H1 is on screen and
  // fades in once it scrolls away, so the full-bleed bar always says what you're
  // in without duplicating the headline right beneath it.
  let articleHeaderEl: HTMLElement | undefined = $state();
  let titleVisible = $state(false);

  // Paged mode has nothing to scroll, so the rail tracks page position instead.
  let pagedPage = $state(0);
  let pagedTotal = $state(1);

  let itemKey = $derived(readerItem.key);
  // Every key this item's place may be filed under (see readProgressKeys).
  let progressKeys = $derived(readProgressKeys(readerItem, savesStore.find));
  function savedProgress() {
    return paragraphTracking.savedProgress();
  }
  let itemTags = $derived(itemLabelsStore.getTagsForItem(itemKey));

  let labelItemType = $derived.by((): 'article' | 'document' | 'saved' => readerItem.type);

  // Compute reading progress as scrollTop / (article-body-end − clientHeight),
  // clamped to 0–1. The overlay scrolls past the body into the discussion +
  // bottom padding, so measuring against the body's bottom edge makes the bar
  // reach ~100% at the end of the text. If the article fits on screen (or isn't
  // meaningfully scrollable), hide the bar rather than pinning it at 100%.
  function updateReadingProgress() {
    if (!overlayEl || !readerBodyEl || fold.view) return;
    const clientHeight = overlayEl.clientHeight;
    const scrollTop = overlayEl.scrollTop;
    // Body bottom in the overlay's scroll coordinate space. Rects are drawn
    // sizes, so undo the scale of a stepped back page.
    const view = overlayEl.getBoundingClientRect();
    const scale = view.height / overlayEl.offsetHeight || 1;
    const bodyBottom = (readerBodyEl.getBoundingClientRect().bottom - view.top) / scale + scrollTop;
    const denom = bodyBottom - clientHeight;
    if (denom <= 8) {
      progressVisible = false;
      readingProgress = 0;
      return;
    }
    progressVisible = true;
    readingProgress = Math.min(1, Math.max(0, scrollTop / denom));
  }

  // Hand the title to the bar once the article's own header has left the top of
  // the overlay. Measured against the overlay (not the bar) so the handoff point
  // doesn't move when the bar itself slides in and out.
  function updateTitleVisibility() {
    if (paged) return; // page position drives it there
    if (!overlayEl || !articleHeaderEl) return;
    const overlayTop = overlayEl.getBoundingClientRect().top;
    titleVisible = articleHeaderEl.getBoundingClientRect().bottom < overlayTop + 8;
  }

  function scheduleProgressUpdate() {
    if (progressRaf != null) return;
    progressRaf = requestAnimationFrame(() => {
      progressRaf = null;
      updateReadingProgress();
      updateTitleVisibility();
    });
  }

  // On a phone the page lifts when scrolling back up and at its end, and settles
  // down when reading on. Travel is added up, so a slow scroll counts the same
  // as a flick; `turn` is how far this way since the last change of direction.
  let turn = 0;
  // The page ends in blank room, more than the strip needs. Stopping anywhere in
  // the rest of it is the end: nothing shows there's further to go.
  const END_ROOM = 38;
  function liftOnScroll(el: HTMLElement) {
    if (stage.posed) return;
    const end = el.scrollHeight - el.clientHeight;
    // iOS bounces past both ends; coming back from a bounce isn't scrolling.
    const currentY = Math.min(end, Math.max(0, el.scrollTop));
    const delta = currentY - lastScrollY;
    if (!delta) return;
    lastScrollY = currentY;
    turn = Math.sign(turn) === Math.sign(delta) ? turn + delta : delta;
    if (turn < -24 || currentY >= end - END_ROOM) controlsVisible = true;
    else if (turn > 10) controlsVisible = false;
  }

  function handleScroll() {
    if (!overlayEl) return;
    scheduleProgressUpdate();

    // Folded, the controls stay: they're how to get back.
    if (suppressScrollHide || fold.view) return;
    if (mobileStore.isMobile) return liftOnScroll(overlayEl);
    const currentY = overlayEl.scrollTop;
    const delta = currentY - lastScrollY;
    // Ignore tiny fluctuations (momentum settling on mobile)
    if (Math.abs(delta) < 3) return;
    if (delta > 0 && currentY > 60) {
      controlsVisible = false;
    } else if (delta < -10) {
      // Require meaningful upward scroll to show controls
      controlsVisible = true;
    }
    lastScrollY = currentY;
  }

  // Feed info (articles only)
  const subOf = (of: FeedDisplayItem) =>
    of.type === 'article'
      ? subscriptionsStore.subscriptions.find((s) => s.id === of.item.subscriptionId)
      : undefined;
  let sub = $derived(subOf(readerItem));
  let feedTitle = $derived(sub?.customTitle || sub?.title || '');

  // A saved PDF reads as reflowed text by default, and can be flipped to the
  // original pages, drawn by PDF.js, for the figures, tables, equations and
  // layout a reflow can't carry. Highlights are shared: the pages match the same
  // quotes, so a passage marked in either view is marked in both. The server keeps
  // the original of every saved PDF, uploaded or saved by link; a link save's is a
  // Supporter feature like PDFs themselves.
  let pdfSave = $derived(
    readerItem.type === 'saved' && readerItem.item.contentType === 'pdf' ? readerItem.item : null
  );
  const originalPdfOf = (save: SavedItem) =>
    save.contentType === 'pdf' &&
    save.rkey &&
    (save.source === 'upload' || (Boolean(save.url) && Boolean(auth.user?.limits?.pdfSaves)))
      ? savedFileUrl(save.rkey)
      : null;
  let originalPdfSrc = $derived(pdfSave && originalPdfOf(pdfSave));
  // Where "open in a new tab" goes: the stored file, or the PDF's own address.
  let originalPdfHref = $derived(
    pdfSave ? (pdfSave.source === 'upload' ? originalPdfSrc : pdfSave.url || null) : null
  );

  // The choice sticks across PDFs (a reader who wants pages wants them every
  // time). A per-device convenience, so it lives in localStorage.
  const PDF_VIEW_KEY = 'skyreader-pdf-view';
  let pdfViewPref = $state<'text' | 'original'>(
    (() => {
      try {
        return localStorage.getItem(PDF_VIEW_KEY) === 'original' ? 'original' : 'text';
      } catch {
        return 'text';
      }
    })()
  );
  function setPdfView(view: 'text' | 'original') {
    pdfViewPref = view;
    try {
      localStorage.setItem(PDF_VIEW_KEY, view);
    } catch {
      // Private mode: the choice lasts this session.
    }
  }
  let showOriginalPdf = $derived(Boolean(originalPdfSrc) && pdfViewPref === 'original');

  // A save's metadata as it stands now: the host may hold the row it opened
  // with, from before the reader edited its details. The body stays the
  // host's (the store's in-memory rows carry none).
  // By rkey first (an upload has no guid or url to find it by), then the way
  // the Shelf actions find it, which follows a re-save under a new rkey.
  let liveSave = $derived.by(() => {
    if (readerItem.type !== 'saved') return undefined;
    const save = readerItem.item;
    return (
      savesStore.getByRkey(save.rkey) ??
      (save.itemGuid ? savesStore.find(save.itemGuid) : undefined) ??
      (save.url ? savesStore.find(save.url) : undefined)
    );
  });
  let shownItem = $derived.by((): FeedDisplayItem => {
    if (readerItem.type !== 'saved' || !liveSave) return readerItem;
    const { title, author, description, publishedAt } = liveSave;
    return { ...readerItem, item: { ...readerItem.item, title, author, description, publishedAt } };
  });

  // Normalize data from different item types using shared utility
  let normalized = $derived(normalizeDisplayItem(shownItem, sub));

  // Where this save came from: the article it was saved out of, if it was.
  let savedFrom = $derived(
    shownItem.type === 'saved' && shownItem.item.savedFromUrl
      ? { url: shownItem.item.savedFromUrl, label: savedFromLabel(shownItem.item) }
      : null
  );

  // The source opens in the reader when it's a save of its own (Back returns
  // here), else as the web page.
  function openSavedFrom(e: MouseEvent) {
    if (!savedFrom || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    const source = savesStore.getByUrl(savedFrom.url);
    if (source && openKeyInReader(savedItemDisplayKey(source))) e.preventDefault();
  }
  let title = $derived(normalized.title);
  let itemUrl = $derived(normalized.url);
  // The article's public link page (read.skyreader.app/<url>): who across the
  // Atmosphere wrote about it, readable signed out. Null for an item with no web
  // address.
  let discussionPageUrl = $derived(linkPageUrl(itemUrl));

  // Inside a workspace: what this reader shows, as the shell's other apps see it.
  let workspaceItem = $derived(workspace.connected ? itemForReader(shownItem, title) : null);
  $effect(() => {
    if (workspaceItem && at.current) return holdFocus(workspaceItem);
  });
  // Semble and Margin both key on the URL, so an emailed newsletter with no web
  // copy has nothing to save there (or open in a browser).
  let canSaveToIntegration = $derived(Boolean(auth.user) && Boolean(itemUrl));
  let publishedAt = $derived(normalized.publishedAt);
  // The welcome tour is Skyreader's own piece: its icon, not the docs site's.
  let faviconUrl = $derived(isWelcome ? '/icons/icon-192.svg' : normalized.faviconUrl);

  // Link post: the external article URL, if this reader item is one. Opening the
  // reader fetches the full article in-app (the leaflet note + card is the
  // fallback shown until it arrives).
  let linkPostUrl = $derived(
    readerItem.type === 'document' ? getExternalArticleLink(readerItem.item) : undefined
  );

  // A curated Collection (Standard Reader "edition"): render the structured
  // editorial → pieces → colophon layout in place of the document body.
  let collection = $derived(
    readerItem.type === 'document' ? readerItem.item.readerCollection : undefined
  );
  // The edition title for the magazine masthead (the document's own title).
  let collectionTitle = $derived(
    readerItem.type === 'document' ? readerItem.item.title : undefined
  );
  // An edition always renders as the themed magazine; its publication palette +
  // fonts paint the whole reader surface (not just the content column).
  let magazineVars = $derived(collection ? magazineThemeVars(collection) : '');

  $effect(() => {
    if (linkPostUrl) linkPostContentStore.fetch(linkPostUrl);
  });

  // The fetched external article for a link post (carries the real author).
  let linkPostArticle = $derived(
    linkPostUrl && readerItem.type === 'document'
      ? linkPostContentStore.get(linkPostUrl)
      : undefined
  );

  // Saved items keep only metadata in memory (the body was stripped to keep the
  // saved store small); pull the full text back from IndexedDB by rkey when the
  // reader opens. Resets and refetches whenever the reader item changes.
  let lazySavedContent = $state<string | null>(null);
  // Whether that read has answered (with a body or without one). Until then the
  // reader shows the description, which paged mode must not restore into.
  let lazySavedSettled = $state(false);
  $effect(() => {
    lazySavedContent = null;
    lazySavedSettled = false;
    if (readerItem.type !== 'saved' || !readerItem.item.rkey) return;
    const rkey = readerItem.item.rkey;
    let cancelled = false;
    savesStore.getContent(rkey, { opening: true }).then((c) => {
      if (cancelled) return;
      lazySavedContent = c;
      lazySavedSettled = true;
    });
    return () => {
      cancelled = true;
    };
  });

  // An article's full body, lazy-loaded for saved feed articles shown via the
  // 'article' path (a save whose source article is still in the feed renders as
  // type 'article', not 'saved'). Prefer the saved copy's stored body — that's
  // the full extracted text captured at save time, whereas the feed's own RSS
  // body is often just an excerpt. Fall back to the feed body in IndexedDB (the
  // in-memory article is "light", its content stripped — see toLightArticle).
  let lazyArticleContent = $state<string | null>(null);
  // Whether that body is the user's own saved snapshot rather than the feed's —
  // the display ladder below treats the two differently.
  let lazyArticleIsSavedCopy = $state(false);
  // Every source of the body has been tried and none had text — the reader
  // shows a note linking the original rather than a blank page.
  let lazyArticleMissing = $state(false);
  let lazyArticleKey: string | null = null;
  $effect(() => {
    // Any change to the saves runs this again. For the article already open, its
    // text stays up until the new one is read: blanked, the page would lose its
    // height, and the reader their place.
    const key = itemKey;
    if (lazyArticleKey !== key) {
      lazyArticleKey = key;
      lazyArticleContent = null;
      lazyArticleIsSavedCopy = false;
      lazyArticleMissing = false;
    }
    if (readerItem.type !== 'article') return;
    const {
      id,
      guid,
      subscriptionId,
      content: inMemoryContent,
      contentTruncated,
      url,
    } = readerItem.item;
    let cancelled = false;
    (async () => {
      try {
        const saved = savesStore.getByGuid(guid);
        if (saved?.rkey) {
          const savedBody = await savesStore.getContent(saved.rkey);
          if (savedBody) {
            if (!cancelled) {
              lazyArticleContent = savedBody;
              lazyArticleIsSavedCopy = true;
            }
            return;
          }
        }
        // Not saved (or no stored body): use the in-memory body if present, else
        // read the feed body back from IndexedDB by id, or by guid for rows
        // merged this session that don't have an id yet.
        if (inMemoryContent) {
          if (!cancelled) {
            lazyArticleContent = null;
            lazyArticleIsSavedCopy = false;
          }
          return;
        }
        let row = id != null ? await db.articles.get(id) : undefined;
        if (!row && guid) {
          row = await db.articles
            .where('guid')
            .equals(guid)
            .filter((a) => a.subscriptionId === subscriptionId)
            .first();
        }
        const cachedContent = row?.content ?? '';
        if (!cancelled && (cachedContent || !contentTruncated)) {
          lazyArticleContent = cachedContent;
          lazyArticleIsSavedCopy = false;
        }
        if (!cancelled && !cachedContent && !contentTruncated) lazyArticleMissing = true;
        if (!cancelled && !cachedContent && contentTruncated) {
          // The archive dropped the body from the row but may hold it out-of-row
          // (see services/itemBody.ts). Prefer that stored copy — the feed's own
          // body — and extract the page only when there isn't one (and there is
          // a page: an emailed newsletter may have no web copy).
          const feedUrl = subscriptionsStore.getById(subscriptionId)?.feedUrl;
          const stored = feedUrl
            ? await loadStoredBody({ id: row?.id ?? id, guid, subscriptionId }, feedUrl)
            : null;
          if (cancelled) return;
          if (stored?.status === 'found') {
            lazyArticleContent = stored.content;
            lazyArticleIsSavedCopy = false;
            return;
          }
          // Keep the store's reactive entry map out of this effect's dependency
          // graph. Failed extracts delete their entry so a later open can retry;
          // tracking that deletion here would create an immediate retry loop.
          if (url) await untrack(() => linkPostContentStore.fetch(url));
          if (!cancelled) {
            lazyArticleContent = '';
            lazyArticleIsSavedCopy = false;
            lazyArticleMissing = true;
          }
        }
      } catch {
        if (!cancelled) {
          lazyArticleContent = '';
          lazyArticleIsSavedCopy = false;
        }
        if (!cancelled && contentTruncated && url) {
          await untrack(() => linkPostContentStore.fetch(url));
        }
        if (!cancelled) lazyArticleMissing = true;
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // The save's captures (services/archive/snapshots.ts on the backend): the
  // reader shows when and how the body it's reading was captured. Account-only
  // and online-only; a save with none (from before captures were kept, or still
  // being kept) shows nothing.
  let captureSaveRkey = $derived.by(() => {
    if (readerItem.type === 'saved') return readerItem.item.rkey || null;
    if (readerItem.type !== 'article' || !lazyArticleIsSavedCopy) return null;
    // Without a uri the server doesn't have it yet, nor its captures.
    const save = savesStore.getByGuid(readerItem.item.guid);
    return save?.uri ? save.rkey : null;
  });
  let captures = $state.raw<SavedSnapshot[]>([]);
  $effect(() => {
    captures = [];
    const rkey = captureSaveRkey;
    if (!rkey || !auth.user || !syncStore.isOnline) return;
    let cancelled = false;
    api
      .getSavedSnapshots(rkey)
      .then((res) => {
        if (!cancelled) captures = res.snapshots;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });
  let latestCapture = $derived(captures.at(-1) ?? null);

  // A document's flat text, lazy-loaded for stripped social-feed docs whose body
  // isn't recognized structured content (rare). Resets per reader item.
  let lazyDocText = $state<string | null>(null);
  $effect(() => {
    lazyDocText = null;
    if (readerItem.type !== 'document' || readerItem.item.textContent) return;
    const recordUri = readerItem.item.recordUri;
    let cancelled = false;
    socialStore.getTextContent(recordUri).then((t) => {
      if (!cancelled) lazyDocText = t;
    });
    return () => {
      cancelled = true;
    };
  });

  let displayContent = $derived.by(() => {
    // In the reader we show the external article itself — not the sharer's note.
    if (linkPostArticle?.content) return linkPostArticle.content;
    // Prefer the lazily-loaded body for saved items; normalized.displayContent
    // falls back to the description until it arrives.
    if (readerItem.type === 'saved' && lazySavedContent != null) {
      if (hasReadableContent(lazySavedContent)) return lazySavedContent;
      // A URL save stored with nothing to read (from before an empty extraction
      // became a note) opens to the note, never to a blank page. Other saves
      // keep their description when they have one, as they always have.
      const isUrlSave = readerItem.item.source === 'url';
      if (itemUrl && (isUrlSave || !hasReadableContent(normalized.displayContent))) {
        return failedSaveBody(itemUrl, 'empty');
      }
    }
    // A save's own snapshot still outranks everything — it's the body the user
    // kept (and what their highlights are anchored in).
    if (readerItem.type === 'article' && lazyArticleIsSavedCopy && lazyArticleContent)
      return lazyArticleContent;
    // Otherwise an extract of the original wins over the feed's body, matching
    // ArticleCard: the entry only exists because something asked for it (Shift+F,
    // the ⋯ menu, the truncated-article nudge), and an RSS body is often just an
    // excerpt. It's also how an oversized body — dropped at ingest — gets here.
    const extractedArticle =
      readerItem.type === 'article' ? linkPostContentStore.get(readerItem.item.url) : undefined;
    if (extractedArticle?.content) return extractedArticle.content;
    // Else the feed body for an article rendered via the 'article' path — it was
    // stripped from memory and is read back from IndexedDB above.
    if (readerItem.type === 'article' && lazyArticleContent) return lazyArticleContent;
    // Nothing anywhere had the text (an article opened from search, say, that
    // this device never kept): point at the page instead of a blank reader.
    // Held while an extract is still in flight, since it may yet bring the text.
    if (
      readerItem.type === 'article' &&
      lazyArticleMissing &&
      itemUrl &&
      !hasReadableContent(normalized.displayContent) &&
      !linkPostContentStore.isFetching(itemUrl)
    ) {
      return failedSaveBody(itemUrl, 'empty');
    }
    // For a stripped document, re-render with the lazily-loaded textContent fed
    // back in — structured `content` still wins inside getDisplayContent, so this
    // only changes the unrecognized-format fallback (description → full text).
    if (readerItem.type === 'document' && lazyDocText && !readerItem.item.textContent) {
      return getDisplayContent({
        type: 'document',
        item: { ...readerItem.item, textContent: lazyDocText },
        key: readerItem.key,
      });
    }
    return normalized.displayContent;
  });

  // Author info (documents)
  let authorProfile = $state<{ handle?: string } | null>(null);
  $effect(() => {
    const did = normalized.authorDid;
    if (did) {
      profileService.getProfile(did).then((p) => {
        authorProfile = p;
      });
    } else {
      authorProfile = null;
    }
  });
  // For a link post the reader shows the external article, so attribute its
  // real author (from the extract) rather than the person who shared it.
  let authorLabel = $derived.by(() => {
    if (linkPostUrl && readerItem.type === 'document') {
      return linkPostArticle?.author ? `by ${linkPostArticle.author}` : '';
    }
    return getAuthorLabel(shownItem, authorProfile);
  });

  // A save of a web page can offer to follow the site it came from (the title
  // area's Follow button). Not an upload, a PDF or a book: those have no site
  // worth following (a book's link is a store page), and discovering one in a
  // PDF or EPUB would fetch the whole file.
  let followableSave = $derived(
    readerItem.type === 'saved' && isFollowableSave(readerItem.item) ? readerItem.item : null
  );

  let itemHost = $derived.by(() => {
    try {
      return new URL(itemUrl).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  });
  // The bar's subtitle: the most specific source we know — the feed, then the
  // author, then the bare domain.
  let sourceLabel = $derived.by(() => {
    if (feedTitle) return feedTitle;
    if (authorLabel) return authorLabel.replace(/^by\s+/i, '');
    return itemHost;
  });

  let isArchived = $derived(isSavedRowArchived(readerItem));

  // The Desk (stores/desk.svelte.ts): the pieces open in this sitting. Offered
  // only on a reader stack, since switching swaps the stack's open level, and not
  // in a themed edition, whose bar acts on the issue.
  let canDesk = $derived((page.state.readerDepth ?? 0) > 0 && !collection);
  // `shownItem`, so an edited save's title shows on its row.
  let deskCurrent = $derived(deskEntryFor(shownItem, sourceLabel));
  let deskPanelOpen = $state(false);
  let deskSheetOpen = $state(false);
  // The phone bar's Desk button shows once there's something to switch to.
  let deskHasOthers = $derived(
    deskStore.entries.some((e) => e.key !== itemKey) || deskStore.previous(itemKey) !== null
  );

  // Remember what's open for the back-and-forth toggle (and refresh its Desk row).
  $effect(() => {
    if (!canDesk) return;
    const entry = deskCurrent;
    const item = readerItem;
    untrack(() => deskStore.noteOpened(entry, item));
  });

  // Each newly opened piece clears the Desk of what's been archived.
  $effect(() => {
    if (!canDesk) return;
    const key = itemKey;
    untrack(() => deskStore.tidy(key));
  });

  // A piece opened lies on the Desk, loose, in place of the loose one before it.
  // Not in the old design on a computer: there the Desk is what the reader put there.
  let laysDown = $derived(canDesk && (newDesign.active || mobileStore.isMobile));
  // An upload has neither guid nor address: only its rkey finds it.
  const isKept = (item: FeedDisplayItem) =>
    item.type === 'saved' &&
    (!!savesStore.getByRkey(item.item.rkey) || isSavedItemSaved(item.item));
  // One never saved (a room's or a shared link's page) couldn't be opened from there
  // after a reload, and the welcome tour there would end the first run it's part of.
  let canLie = $derived(
    (readerItem.type !== 'saved' || isKept(readerItem)) && !isWelcomeKey(itemKey)
  );
  let onDesk = $derived(deskStore.holds(deskCurrent));
  let loose = $derived(deskStore.isLoose(deskCurrent));
  // Put down once: taken off, archived or unsaved since, it stays off. One that only
  // made way for another opened beside or over it lies there again once it's gone to.
  let laid: DeskEntry | null = null;
  let followed: DeskEntry | null = null;
  $effect(() => {
    void page.state.searchOpen;
    if (!laysDown || !at.current) return;
    const entry = deskCurrent;
    const lies = canLie && !itemLabelsStore.isLoading;
    untrack(() => {
      const from = at.source();
      if (from && !(followed && samePiece(followed, entry))) deskStore.follow(entry, from);
      followed = entry;
      if (!lies) return;
      const again = laid !== null && samePiece(laid, entry);
      if (!again || deskStore.hasMadeWay(entry)) deskStore.lay(entry, from);
      laid = entry;
    });
  });

  // Archived while it was open, here or anywhere else, it goes once it's left.
  let leaving: { entry: DeskEntry; fromArchive: boolean } | null = null;
  $effect(() => {
    if (!laysDown) return;
    const entry = deskCurrent;
    const archived = isArchivedPiece(entry);
    const labelsIn = !itemLabelsStore.isLoading;
    untrack(() => {
      if (leaving && !samePiece(leaving.entry, entry)) putAway();
      leaving = { entry, fromArchive: archived && (!leaving || leaving.fromArchive || !labelsIn) };
    });
  });
  function putAway() {
    const left = leaving;
    leaving = null;
    if (left && isArchivedPiece(left.entry) && !left.fromArchive) takeOffDesk(left.entry);
  }
  function toggleKept() {
    if (onDesk && !loose) deskStore.loosen(deskCurrent, true);
    else deskStore.keep(deskCurrent);
  }
  /** It may be there as its save, under another key. */
  function takeOffDesk(entry: DeskEntry) {
    for (const e of deskStore.entries) if (samePiece(e, entry)) deskStore.remove(e.key);
  }
  // Once the close is done, though not yet painted: the Desk's own list can't take a
  // change from inside the update that takes the reader away.
  onDestroy(() => queueMicrotask(putAway));

  // Chosen in the list beside the page, at a highlight in this piece.
  function showHighlight(id: string) {
    if (fold.view) fold.unfold({ highlight: id });
    else void goToHighlight(id);
  }
  $effect(() => {
    void itemKey;
    const highlight = untrack(() => at.headedFor([itemKey, ...deskCurrent.progressKeys]));
    if (!highlight) return;
    // Its text comes first, then the reader's own place in it: this one was asked for.
    // A mark still missing a while after the text is there isn't coming.
    let tries = 0;
    let marked = 0;
    const timer = setInterval(() => {
      if (marksOf(highlight).length > 0) marked += 1;
      if (marked === 3) void untrack(() => goToHighlight(highlight));
      if (paragraphTracking.totalParagraphs > 0) tries += 1;
      if (marked === 3 || tries > 50) clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  });

  function switchDesk(key: string) {
    void stage.close();
    deskPanelOpen = false;
    deskSheetOpen = false;
    if (key === itemKey) return;
    if (grounded) return at.go(key);
    deskStore.goOn(deskCurrent, key);
    swapPiece(key, false);
  }
  /** A place still waiting out its debounce belongs to this piece: write it now,
   *  before a swap makes it look stale and drops it. */
  function flushPlace() {
    flushPagedSave();
    paragraphTracking.flushPendingSave();
  }
  /** Open another piece over this one, or in its place. */
  function swapPiece(key: string, over: boolean) {
    flushPlace();
    if (over) openKeyInReader(key);
    else switchKeyInReader(key);
  }

  function switchToPrevious(): boolean {
    if (at.goAcross()) return true;
    const previous = deskStore.previous(itemKey);
    if (!canDesk || !previous) return false;
    switchDesk(previous.key);
    return true;
  }
  // A `'saved'` item is keyed by the save's `at://` record uri, which the saves
  // store indexes by neither guid nor url — asking about that key would answer
  // "Save" for something plainly already saved. Ask about the save itself.
  let isSaved = $derived(
    readerItem.type === 'saved'
      ? isSavedItemSaved(readerItem.item)
      : itemLabelsStore.isSaved(itemKey)
  );

  // The live save behind this item, for the Shelf actions — the same pair the
  // Saved list's ⋯ menu offers. Looked up by guid/url (never the display key, see
  // `readerSave.ts`) so it tracks an unsave or a re-save under a new rkey.
  let shelfSave = $derived.by(() => {
    if (readerItem.type === 'saved') {
      const save = readerItem.item;
      return (
        (save.itemGuid ? savesStore.find(save.itemGuid) : undefined) ??
        (save.url ? savesStore.find(save.url) : undefined)
      );
    }
    return savesStore.find(itemKey) ?? (itemUrl ? savesStore.find(itemUrl) : undefined);
  });

  // "Come back to this": on a save, or on anything Save can make one of (the
  // picker saves it first). An upload has no guid or url for `shelfSave` to
  // find it by, so the rkey lookup comes first.
  let comeBackSave = $derived(liveSave ?? shelfSave);
  let comesBack = $derived(comeBackSave ? resurfaceStore.get(comeBackSave) : null);
  let canComeBack = $derived(Boolean(comeBackSave) || Boolean(onToggleSave));
  // Opening a piece that's come back is the reread it asked for: it leaves the
  // Back again lane. Only a due one: setting a date while reading keeps it.
  $effect(() => {
    const save = comeBackSave;
    const due = comesBack !== null && isResurfaceDue(comesBack, Date.now());
    if (save && due) untrack(() => void resurfaceStore.clear(save));
  });
  // "Watch for updates", beside it: on a save with a page to watch, or on a
  // page Save can make one of (saved first, as Come back does). Signed in only;
  // an upload has no URL to watch.
  let watchSave = $derived(comeBackSave);
  let canWatch = $derived(
    Boolean(auth.user) && (watchSave ? Boolean(watchSave.url) : Boolean(onToggleSave && itemUrl))
  );
  let watching = $derived(watchSave ? savedWatchesStore.isWatched(watchSave.rkey) : false);
  // The item a save-then-watch is waiting on; the reader can move on meanwhile.
  let watchSavingKey = $state<string | null>(null);
  let watchSaving = $derived(watchSavingKey !== null && watchSavingKey === itemKey);
  const WATCH_SAVE_LANDING_MS = 30_000;
  $effect(() => {
    // Again on reconnecting: the list loads online only, and a reader opened
    // before the app knew it was online would otherwise keep the switch off.
    if (canWatch && syncStore.isOnline) untrack(() => void savedWatchesStore.load());
  });
  async function toggleWatch() {
    const save = watchSave;
    if (watchSaving) return;
    if (save?.uri || (save && watching)) {
      void savedWatchesStore.setWatching([save.rkey], !watching);
      return;
    }
    // Not on the server yet: save it first if it isn't saved at all (as Come
    // back does), then wait. The save shows here at once but reaches the server
    // only after its text is fetched, and the server watches only a save it
    // holds: wait for its record (uri), which arrives with the server's rkey.
    const toggle = !save && !isSaved ? onToggleSave : undefined;
    if (!save && !isSaved && !toggle) return;
    const keys = [save?.itemGuid, save?.url, itemKey, itemUrl].filter((k): k is string => !!k);
    const find = () => keys.map((k) => savesStore.find(k)).find(Boolean);
    watchSavingKey = itemKey;
    try {
      toggle?.();
      const started = Date.now();
      let landed = find();
      let seen = Boolean(landed);
      while (!landed?.uri && Date.now() - started < WATCH_SAVE_LANDING_MS) {
        await new Promise((r) => setTimeout(r, 200));
        landed = find();
        // Shown, then gone: the save was refused or undone; it said why.
        if (seen && !landed) return;
        seen ||= Boolean(landed);
      }
      if (landed?.uri) await savedWatchesStore.setWatching([landed.rkey], true);
      else {
        const message = "It isn't saved yet, so it can't be watched. Try again in a moment.";
        toastStore.update(toastStore.add(message), 'error');
      }
    } finally {
      watchSavingKey = null;
    }
  }
  function openComeBack() {
    // Pinned to this item, not to whatever the reader shows by the time a save
    // made from the picker lands (the reader can move on meanwhile).
    const rkey = comeBackSave?.rkey;
    const key = itemKey;
    const url = itemUrl;
    const toggle = onToggleSave;
    resurfaceStore.open({
      title: normalized.title || url || 'Untitled',
      getSave: () =>
        (rkey ? savesStore.getByRkey(rkey) : undefined) ??
        savesStore.find(key) ??
        (url ? savesStore.find(url) : undefined),
      save: !comeBackSave && !isSaved && toggle ? toggle : undefined,
    });
  }

  // One Save control, for saving and for where a save is. Where there's
  // a toggle (onToggleSave), it's split: the button saves and unsaves, and the
  // arrow beside it opens the panel with its Queue box and its collections
  // (saving first if need be). Without one, the one button opens the panel. It
  // shows wherever there's a save to file, or a way to make one.
  let saveTitle = $derived(
    !isSaved ? 'Save to your Queue (s)' : isArchived ? 'On your Shelf' : 'Saved to your Queue'
  );
  // Saved with no row to file is the one case Save stays a plain toggle: the
  // panel would have nothing to show (yet), so no caret, no popup.
  let saveOpensPanel = $derived(!(isSaved && !shelfSave));
  let showSaveControl = $derived(Boolean(onToggleSave) || Boolean(shelfSave));
  let saveSplit = $derived(Boolean(onToggleSave));
  let saveToggleTitle = $derived(
    isSaved ? `${saveTitle}. Click to remove it (s)` : 'Save to your Queue (s)'
  );
  let saveMenuTitle = $derived(isSaved ? 'Queue and collections' : 'Save to a collection');
  let saveBtnEl = $state<HTMLButtonElement | undefined>(undefined);
  // Where the panel hangs, when it isn't that: the short row's or the end's Saved.
  let saveAnchorEl = $state<HTMLElement | undefined>(undefined);
  const savePanel = useSavePanel({
    isSaved: () => isSaved,
    shelfSave: () => shelfSave,
    onToggleSave: () => onToggleSave,
    opensPanel: () => saveOpensPanel,
    focusControl: () => (saveAnchorEl ?? saveBtnEl)?.focus(),
  });

  // What a save made from here is found by. A save's own `at://` key isn't one
  // (see `shelfSave`): saved again, it has another.
  let landingKey = $derived(
    readerItem.type === 'saved'
      ? readerItem.item.itemGuid || readerItem.item.url || itemKey
      : itemKey || itemUrl
  );

  // Which of the reader's collections it's in, or could be: said under the title and,
  // once that has scrolled away, in the short row. Not for an edition, which has a look
  // of its own. On a phone the strip says it.
  let canCollect = $derived(
    Boolean(auth.user) &&
      !mobileStore.isMobile &&
      !collection &&
      Boolean(comeBackSave || onToggleSave)
  );
  let collectedIn = $derived.by(() => {
    const ids = comeBackSave
      ? shelfStore.collectionIdsFor(comeBackSave)
      : (waitingPicks(landingKey)?.collections ?? []);
    return shelfStore.collections
      .filter((c) => ids.includes(c.id))
      .map((c) => c.name)
      .join(', ');
  });
  let collectBtnEl = $state<HTMLButtonElement | undefined>(undefined);
  let collectBarBtnEl = $state<HTMLButtonElement | undefined>(undefined);
  let collectAnchorEl = $state<HTMLElement | undefined>(undefined);
  function toggleCollect(from: HTMLElement | undefined) {
    savePanel.close();
    controlsVisible = true;
    collectAnchorEl = collectAnchorEl ? undefined : from;
  }

  // A new article (the reader stack moves in place), or the bar switching
  // between desktop and phone: the panel belonged to the old one.
  $effect(() => {
    void itemKey;
    void mobileStore.isMobile;
    untrack(() => {
      savePanel.reset();
      collectAnchorEl = undefined;
    });
  });

  // ── Share from the reader chrome ────────────────────────────────────────────
  // A share control lives in the bar (desktop and mobile) so sharing is in
  // reach at any scroll position — and on any page in paged mode — instead of
  // only at the end of the article. It opens the same composer drawer the
  // Discussion rail uses; drafting docks under the article.
  let canShareLinkblog = $derived(
    Boolean(auth.user) && !preferences.linkblogDisabled && Boolean(itemUrl)
  );
  let sharedNow = $derived(itemUrl ? linkblogStore.isShared(itemUrl) : false);
  let hasShareDraft = $derived(itemUrl ? shareDraftsStore.hasDraft(itemUrl) : false);

  // Recommend: the one-tap public "worth reading", beside Share. For a link post
  // it's the external article the reader shows; a standard.site document (not a
  // link post) also carries its record, so the recommend reaches its author.
  let recommendUrl = $derived(linkPostUrl ?? itemUrl);
  let canRecommend = $derived(Boolean(auth.user) && isRecommendable(recommendUrl));
  let isRecommended = $derived(recommendsStore.isRecommended(recommendUrl));
  function toggleRecommend() {
    if (!isRecommendable(recommendUrl)) return;
    void recommendsStore.toggle({
      url: recommendUrl,
      title,
      documentUri:
        readerItem.type === 'document' &&
        !linkPostUrl &&
        readerItem.item.recordUri.includes('/site.standard.document/')
          ? readerItem.item.recordUri
          : undefined,
    });
  }

  function openShareComposer() {
    const target = shareTargetForDisplayItem(
      readerItem,
      { url: itemUrl, title, publishedAt },
      linkPostArticle?.author ?? undefined
    );
    if (!target) return;
    if (sharedNow) {
      shareComposerStore.open({
        article: target.article,
        itemKey: readerItem.key,
        mode: 'edit',
        initialNote: linkblogStore.getNote(itemUrl) ?? '',
      });
    } else {
      shareComposerStore.open({
        article: target.article,
        repostUri: target.repostUri,
        itemKey: readerItem.key,
        mode: 'create',
      });
    }
  }
  // Share opens a menu of where the piece can go: your linkblog, Bluesky, and
  // its public discussion page on the read site.
  let shareMenuOpen = $state(false);
  let shareBtnEl = $state<HTMLButtonElement | null>(null);

  function postToBluesky() {
    if (!itemUrl) return;
    const target = shareTargetForDisplayItem(
      readerItem,
      { url: itemUrl, title, publishedAt },
      linkPostArticle?.author ?? undefined
    );
    blueskyComposerStore.open({
      source: target?.article ?? { url: itemUrl, title },
      itemKey: readerItem.key,
    });
  }

  function openDiscussionPage() {
    if (discussionPageUrl) window.open(discussionPageUrl, '_blank', 'noopener');
  }

  let shareItems = $derived.by(() => {
    const items: ShareMenuItem[] = [];
    if (canShareLinkblog) {
      items.push({
        label: sharedNow
          ? 'Edit your linkblog share'
          : hasShareDraft
            ? 'Resume your linkblog draft'
            : 'Share to your linkblog',
        hint: sharedNow ? 'Shared' : undefined,
        icon: 'share',
        active: sharedNow,
        onclick: openShareComposer,
      });
    }
    if (itemUrl) {
      items.push({ label: 'Post to Bluesky', icon: 'bluesky', onclick: postToBluesky });
    }
    if (discussionPageUrl) {
      items.push({
        label: 'Open discussion page',
        icon: 'message-circle',
        onclick: openDiscussionPage,
      });
    }
    items.push(...askAgentMenuItems(askSubject));
    return items;
  });

  // What "Ask an agent" names in its prompt: the article, and how an agent with
  // the Skyreader connector reads it (by the save's rkey, or the feed item's
  // feed and guid).
  let askSubject = $derived({
    title,
    url: itemUrl,
    // The live save only: an unsaved one would send the agent to a missing rkey.
    rkey: liveSave?.rkey ?? shelfSave?.rkey,
    ...(readerItem.type === 'article' && sub?.feedUrl && !sub.sourceType?.startsWith('atproto.')
      ? { feedUrl: sub.feedUrl, guid: readerItem.item.guid }
      : {}),
  });
  let showShareMenu = $derived(shareItems.length > 0);
  let shareLabel = $derived(sharedNow ? 'Shared' : hasShareDraft ? 'Draft' : 'Share');

  // While the composer drawer is open for this article, the highlight popover
  // offers "quote in your share draft".
  let composerOpenHere = $derived(itemUrl ? shareComposerStore.isOpenFor(itemUrl) : false);

  function quoteSelectionToShare() {
    const state = highlightsHook.popoverState;
    if (!state) return;
    const text =
      state.pendingSelector?.exact ??
      (state.highlightId
        ? itemLabelsStore.getHighlights(itemKey).find((h) => h.id === state.highlightId)?.selector
            .exact
        : undefined);
    if (text) shareComposerStore.appendQuote(text);
  }

  // A saved EPUB's pictures are references into the kept book, given their
  // addresses here (after sanitizing, so the address is ours). Its links are
  // anchors in this text, so it takes no base URL to resolve them against; the
  // link interception's footnote jump (utils/footnoteNav.ts) follows them.
  let epubSave = $derived(
    readerItem.type === 'saved' && readerItem.item.contentType === 'epub' ? readerItem.item : null
  );
  // A book's pictures are read out of its kept original. When storage is full
  // there is none, and each picture fails alone; ask once why, so the reader
  // isn't left with silent gaps.
  let epubPicturesNote = $state<string | null>(null);
  $effect(() => {
    const rkey = epubSave?.rkey;
    const root = overlayEl;
    epubPicturesNote = null;
    if (!rkey || !root) return;
    let asked = false;
    const onError = (e: Event) => {
      const img = e.target;
      if (asked || !(img instanceof HTMLImageElement) || !img.dataset.epubSrc) return;
      asked = true;
      fetch(savedAssetUrl(rkey, img.dataset.epubSrc), { credentials: 'include' })
        .then(async (response) => {
          if (response.status !== 403) return;
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          if (body?.error === 'pdf_storage_full') {
            epubPicturesNote = 'Pictures need room in your saved-file storage, which is full.';
          }
        })
        .catch(() => {});
    };
    // Image errors don't bubble; listen on the way down.
    root.addEventListener('error', onError, true);
    return () => root.removeEventListener('error', onError, true);
  });
  // A saved article's pictures still load from its site. One that fails online
  // (the site moved it, or is gone) switches to the copy the save's snapshot
  // kept, when there is one. A book's pictures are its own (above).
  $effect(() => {
    const rkey = epubSave ? null : captureSaveRkey;
    const root = readerBodyEl;
    if (!rkey || !root || !auth.user) return;
    const onError = (e: Event) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || img.dataset.epubSrc) return;
      // Offline, the kept copy can't load either; the switch is once per picture,
      // so it waits for a load that could work.
      if (!syncStore.isOnline) return;
      fallBackToKeptImage(img, (address) => snapshotImageUrl(rkey, address));
    };
    // Image errors don't bubble; listen on the way down.
    root.addEventListener('error', onError, true);
    return () => root.removeEventListener('error', onError, true);
  });
  // A save whose capture failed points at the Wayback Machine's copy from when
  // it was saved, beside the note (which already links the live page).
  let readerBody = $derived(
    itemUrl && isFailedSaveBody(displayContent)
      ? withWaybackLink(
          displayContent,
          itemUrl,
          readerItem.type === 'saved' ? readerItem.item.savedAt : null
        )
      : displayContent
  );
  let sanitizedContent = $derived.by(() => {
    if (!epubSave) return sanitizeHtml(readerBody, itemUrl);
    const rkey = epubSave.rkey;
    return resolveEpubImages(sanitizeHtml(displayContent), (path) =>
      rkey ? savedAssetUrl(rkey, path) : ''
    );
  });

  // Kindle-style paged reading. When on, the article flows into columns turned a
  // page at a time instead of scrolling; the scroll-driven paragraph highlight and
  // progress bar are disabled (see the `enabled`/`!paged` guards below) and the
  // Discussion section is dropped for a focused read.
  // The original PDF view scrolls its pages; paging applies to the text.
  // A saved EPUB opens in pages whatever the reader-wide preference, and a switch
  // made while reading it is remembered for that book alone (utils/epubViewMode).
  let epubBook = $derived(epubSave ? epubSave.rkey || epubSave.url : null);
  // Re-read when another book opens; a switch overrides it until then.
  let epubMode = $derived<ReaderViewMode>(epubBook ? epubViewMode(epubBook) : 'paged');
  let viewMode = $derived<ReaderViewMode>(epubBook ? epubMode : preferences.readerViewMode);
  function setViewMode(mode: ReaderViewMode) {
    if (!epubBook) return preferences.setReaderViewMode(mode);
    epubMode = mode;
    setEpubViewMode(epubBook, mode);
  }
  let paged = $derived(viewMode === 'paged' && !showOriginalPdf);
  let pagedController = $state<PagedController>();
  let pagedRestoredForKey = $state<string | null>(null);
  // Opening an item pulls label deltas (see the effect after the scroll
  // restore); this keeps flipping quickly between items from re-asking.
  const OPEN_DELTA_MIN_INTERVAL_MS = 10_000;
  const pagedSave = debouncedWrite(500);
  // The page the restore left the reader on, so a place that syncs in later
  // can tell whether they have turned a page since.
  let pagedLandedPage = 0;
  // Whether the reader has left the page this piece landed on. Until then a page
  // change is the pager measuring, not reading, and isn't saved: opening a piece
  // in paged mode used to record the first page's last paragraph as progress.
  let pagedTurned = false;

  // One value feeds both drawings of the rail: scroll fraction while scrolling,
  // page position while paged. The bar's bottom edge means the same thing either
  // way, which is what makes it readable as a single edge.
  let railProgress = $derived(
    paged ? (pagedTotal > 1 ? pagedPage / (pagedTotal - 1) : 0) : readingProgress
  );
  let railVisible = $derived(paged ? pagedTotal > 1 : progressVisible);

  // Table of contents. The text view's (an article, a PDF's reflowed text, an
  // EPUB) is read off the rendered body: the TOC a PDF or book carries, which
  // the conversion marked on the text, else the headings (utils/readerToc.ts).
  // The original PDF's is its outline, read by PdfViewer.
  let textToc = $state.raw<TocEntry[]>([]);
  let pdfOutline = $state.raw<PdfOutlineEntry[]>([]);
  let pdfViewer = $state<ReturnType<typeof PdfViewer>>();
  let tocCurrent = $state(-1);
  $effect(() => {
    // The body re-renders with the content, and is a new element across a
    // switch between scroll and paged.
    void sanitizedContent;
    const root = readerBodyEl;
    const markers = Boolean(pdfSave || epubSave);
    const articleTitle = untrack(() => title);
    if (!root) {
      textToc = [];
      return;
    }
    let stale = false;
    void tick().then(() => {
      if (!stale) textToc = buildReaderToc(root, { markers, articleTitle });
    });
    return () => {
      stale = true;
    };
  });
  $effect(() => {
    void originalPdfSrc;
    pdfOutline = [];
  });
  let tocEntries = $derived<readonly { title: string; level: number }[]>(
    showOriginalPdf ? pdfOutline : textToc
  );
  // One entry is no map.
  let hasToc = $derived(tocEntries.length >= 2);
  $effect(() => {
    if (!hasToc) tocOpen = tocSheetOpen = false;
  });

  /** The entry being read: the last one at or above the top third of the view. */
  function findTocCurrent(): number {
    if (showOriginalPdf) {
      const page = pdfViewer?.pageInView() ?? 1;
      return currentTocIndex(pdfOutline, (e) => e.page + 1 <= page);
    }
    const pager = paged ? pagedController : undefined;
    if (pager) {
      const page = pager.currentPage;
      return currentTocIndex(textToc, (e) => pager.pageOfElement(e.el) <= page);
    }
    const view = overlayEl?.getBoundingClientRect();
    const line = view ? view.top + view.height / 3 : window.innerHeight / 3;
    return currentTocIndex(textToc, (e) => e.el.getBoundingClientRect().top <= line);
  }

  function toggleToc() {
    if (tocOpen || tocSheetOpen) {
      tocOpen = tocSheetOpen = false;
      return;
    }
    if (!hasToc) return;
    if (canFold) return void foldTo('contents');
    highlightsOpen = highlightsSheetOpen = false;
    deskPanelOpen = deskSheetOpen = false;
    tocCurrent = findTocCurrent();
    if (mobileStore.isMobile) tocSheetOpen = true;
    else tocOpen = true;
  }

  async function goToTocEntry(index: number) {
    tocOpen = tocSheetOpen = false;
    if (stage.posed) await stage.close();
    if (showOriginalPdf) {
      const entry = pdfOutline[index];
      if (entry) pdfViewer?.goTo(entry);
      return;
    }
    const el = textToc[index]?.el;
    if (!el?.isConnected) return;
    if (paged && pagedController) pagedController.goToElement(el);
    else el.scrollIntoView({ block: 'start' });
  }

  // --- Highlights: this article's, in reading order, to go back to or act on together.

  /** The marks of one highlight in the article, first to last. */
  function marksOf(id: string): HTMLElement[] {
    if (!readerBodyEl) return [];
    return Array.from(
      readerBodyEl.querySelectorAll<HTMLElement>(
        `mark.highlight[data-highlight-id="${CSS.escape(id)}"]`
      )
    );
  }

  // Ordered by where each first appears in the article (re-read whenever the
  // marks are redrawn); one that didn't anchor goes last, oldest first.
  let articleHighlights = $derived.by(() => {
    void highlightsHook.marksVersion;
    const list = itemLabelsStore.getHighlights(itemKey);
    const order = new Map<string, number>();
    readerBodyEl
      ?.querySelectorAll<HTMLElement>('mark.highlight[data-highlight-id]')
      .forEach((mark, i) => {
        const id = mark.dataset.highlightId;
        if (id && !order.has(id)) order.set(id, i);
      });
    return [...list].sort(
      (a, b) =>
        (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) || a.createdAt - b.createdAt
    );
  });

  // The ones with a passage on the page now, to go to (re-read with the marks).
  let anchoredHighlightIds = $derived.by(() => {
    void highlightsHook.marksVersion;
    void articleHighlights;
    const ids = new Set<string>();
    readerBodyEl
      ?.querySelectorAll<HTMLElement>('mark.highlight[data-highlight-id]')
      .forEach((mark) => mark.dataset.highlightId && ids.add(mark.dataset.highlightId));
    return ids;
  });

  $effect(() => {
    if (articleHighlights.length === 0) highlightsOpen = highlightsSheetOpen = false;
    if (short && !hasInside) tocOpen = false;
  });

  /** Fold the page down to its highlights or contents; the same one again unfolds it. */
  async function foldTo(view: FoldView) {
    if (fold.view === view) return fold.unfold();
    if (stage.posed) await stage.close();
    if (!canFold) return;
    deskPanelOpen = deskSheetOpen = tocOpen = false;
    controlsVisible = true;
    fold.fold(view);
  }

  function toggleHighlights() {
    if (highlightsOpen || highlightsSheetOpen) {
      highlightsOpen = highlightsSheetOpen = false;
      return;
    }
    if (articleHighlights.length === 0) return;
    if (canFold) return void foldTo('highlights');
    tocOpen = tocSheetOpen = false;
    deskPanelOpen = deskSheetOpen = false;
    if (mobileStore.isMobile) highlightsSheetOpen = true;
    else highlightsOpen = true;
  }

  /** Take the reader to a highlight and put its own toolbar on it. */
  async function goToHighlight(id: string) {
    const first = marksOf(id)[0];
    if (!first) return;
    highlightsOpen = highlightsSheetOpen = tocOpen = false;
    if (stage.posed) await stage.close();
    if (paged && pagedController) pagedController.goToElement(first, { instant: true });
    else first.scrollIntoView({ block: 'center' });
    // Once the page has settled under it: the toolbar measures where the mark is.
    requestAnimationFrame(() => requestAnimationFrame(() => highlightsHook.selectHighlight(id)));
  }

  function chosenHighlights(ids: string[]) {
    const wanted = new Set(ids);
    return articleHighlights.filter((h) => wanted.has(h.id));
  }

  function postHighlights(ids: string[]) {
    const chosen = chosenHighlights(ids);
    if (!itemUrl || chosen.length === 0) return;
    highlightsOpen = highlightsSheetOpen = tocOpen = false;
    blueskyComposerStore.open({
      source: { url: itemUrl, title },
      // As recorded: the dialog lists the article's highlights by the same text.
      // One quote per passage: the dialog keys them by text.
      quotes: [...new Set(chosen.map((h) => highlightsHook.quoteFor(h.id) ?? highlightQuote(h)))],
      // One highlight's note is the post's words, as from its own toolbar.
      note: chosen.length === 1 ? chosen[0].note : undefined,
      itemKey,
    });
  }

  async function copyHighlights(ids: string[]) {
    const text = highlightsMarkdown(
      chosenHighlights(ids).map((h) => ({ ...h, passage: highlightsHook.quoteFor(h.id) })),
      { title, url: itemUrl }
    );
    try {
      await navigator.clipboard.writeText(text);
      const toast = toastStore.add(ids.length === 1 ? 'Highlight copied' : 'Highlights copied');
      toastStore.update(toast, 'success');
    } catch {
      const toast = toastStore.add('Couldn’t copy');
      toastStore.update(toast, 'error');
    }
  }

  // Paged mode: the H1 lives on page one, so the bar takes the title from page two.
  $effect(() => {
    if (paged) {
      titleVisible = pagedPage > 0;
      return;
    }
    // Leaving paged mode: re-measure against the restored scroll position rather
    // than inheriting the page-based answer until the reader happens to scroll.
    void tick().then(updateTitleVisibility);
  });

  function detectReaderParagraphs(): HTMLElement[] {
    if (!readerBodyEl) return [];
    return (Array.from(readerBodyEl.querySelectorAll(PARAGRAPH_SELECTOR)) as HTMLElement[]).filter(
      (el) => (el.textContent?.trim().length ?? 0) >= PARAGRAPH_MIN_TEXT
    );
  }

  const pagedParas = paragraphCache();
  const pagedParagraphs = () => pagedParas(readerBodyEl, sanitizedContent, detectReaderParagraphs);

  // Save the furthest paragraph that has been paged past, reusing the same
  // read-progress store the scroll reader writes — so position is stable across
  // reflows (font size / width changes repaginate but the paragraph is unchanged).
  function handlePagedPageChange(page: number) {
    if (!paged || !pagedController) return;
    // Until this piece's place is restored, a page change is the pager settling
    // (or leaving the last piece's page), not reading: saving it would overwrite
    // the place about to be restored.
    if (pagedRestoredForKey !== itemKey) return;
    if (!pagedTurned) {
      if (page === pagedLandedPage) return;
      pagedTurned = true;
    }
    // Work out the place now, while this piece is laid out, and only debounce
    // the write. Worked out at flush time, a close right after a turn found the
    // reader half torn down (its item gone, so the check against it failed) and
    // dropped the turn: the piece reopened on page 1. The paragraph list is
    // cached, so a turn pays only the binary search.
    const paras = pagedParagraphs();
    if (!paras.length) return;
    const controller = pagedController;
    const furthest = lastIndexOnOrBefore(paras, page, (el) => controller.pageOfElement(el));
    const total = paras.length;
    const key = itemKey;
    const type = labelItemType;
    pagedSave.schedule(() => itemLabelsStore.setReadProgress(key, type, furthest, total));
  }

  // Leaving pages (for Scroll or the original PDF) writes a turn still waiting,
  // so it lands before the scroll view hands over a newer place.
  $effect(() => {
    if (!paged) untrack(flushPagedSave);
  });

  /** Write a page turn still waiting out its debounce (closing, or hidden). */
  function flushPagedSave() {
    if (pagedSave.flush()) itemLabelsStore.flushReadProgress();
  }

  // A saved item's body is still being read back: what's shown is its
  // description, which has paragraphs of its own to restore into by mistake.
  let savedBodyPending = $derived(
    readerItem.type === 'saved' && !!readerItem.item.rkey && !lazySavedSettled
  );

  // Declared before the paged restore below, so the pager is back on its first
  // page before that restore reads it.
  // A new piece in the same reader (a Desk switch, or one opened over another)
  // starts at the top; the restore below then takes it to its saved place.
  // Without this, a piece with no saved place opened at the last one's scroll.
  let scrolledForKey: string | null = null;
  $effect(() => {
    const key = itemKey;
    if (!overlayEl) return;
    if (scrolledForKey !== null && scrolledForKey !== key) {
      overlayEl.scrollTop = 0;
      lastScrollY = turn = 0;
      // Paged, the pager keeps its page across a new body: back to the first,
      // and the restore starts over (it may have run for this key before, if
      // the reader is coming back to it).
      untrack(() => {
        pagedRestoringKey = null;
        pagedRestoredForKey = null;
        pagedRevealedForKey = null;
        pagedController?.goToPage(0);
      });
    }
    pagedTurned = false;
    scrolledForKey = key;
  });

  // Restore the saved page once the paginator has measured. Retries on content
  // settle (lazy bodies) until the paragraphs exist, mirroring the scroll reader's
  // 'partial' handling.
  let pagedRestoringKey: string | null = null;
  $effect(() => {
    void sanitizedContent;
    if (!paged || !pagedController || !readerBodyEl || savedBodyPending) return;
    const key = itemKey;
    if (pagedRestoredForKey === key || pagedRestoringKey === key) return;
    const saved = savedProgress();
    if (!saved || saved.paragraphIndex <= 0 || untrack(() => startsFresh(key))) {
      pagedRestoredForKey = key;
      // The controller's own page: the bound `pagedPage` may still hold the last
      // piece's until the reset above propagates.
      pagedLandedPage = pagedController.currentPage;
      return;
    }
    const timer = setTimeout(() => {
      const paras = detectReaderParagraphs();
      const controller = pagedController;
      if (!paras.length || !controller) return; // body not loaded yet — retry on next settle
      const idx = Math.min(saved.paragraphIndex, paras.length - 1);
      controller.goToElement(paras[idx], { instant: true });
      pagedRestoringKey = key;
      // Stay hidden while the pictures before this page arrive: each one
      // reflows the book and moves the page, and shown, that reads as the
      // book flicking between pages before it settles.
      void controller.whenImagesSettled(1500).then(() => {
        if (pagedRestoringKey === key) {
          pagedRestoredForKey = key;
          pagedLandedPage = pagedPage;
        }
      });
    }, 300);
    return () => clearTimeout(timer);
  });

  // Pages stay hidden until that restore lands, so opening a book partway
  // through doesn't show its cover (page one) and then jump away from it. A
  // body that never yields paragraphs is shown anyway a moment after it loads.
  let pagedRevealedForKey = $state<string | null>(null);
  let pagedRestorePending = $derived(
    paged &&
      pagedRestoredForKey !== itemKey &&
      pagedRevealedForKey !== itemKey &&
      (savedProgress()?.paragraphIndex ?? 0) > 0
  );
  $effect(() => {
    if (!pagedRestorePending || savedBodyPending) return;
    const key = itemKey;
    const timer = setTimeout(() => (pagedRevealedForKey = key), 2500);
    return () => clearTimeout(timer);
  });

  function flushPagedSaveWhenHidden() {
    if (document.visibilityState === 'hidden') flushPagedSave();
  }
  onMount(() => {
    document.addEventListener('visibilitychange', flushPagedSaveWhenHidden);
    return () => document.removeEventListener('visibilitychange', flushPagedSaveWhenHidden);
  });
  onDestroy(flushPagedSave);

  let readTimeMinutes = $derived(minutesToRead(displayContent));

  // The new desktop design's bar: four things, whatever the page.
  let short = $derived(newDesign.active);
  let saysCollections = $derived(short && canCollect && shelfStore.ready);
  let hasInside = $derived(hasToc || articleHighlights.length > 0);
  let insideLabel = $derived(
    !hasToc ? 'Highlights' : articleHighlights.length > 0 ? 'Contents and highlights' : 'Contents'
  );
  function toggleInside() {
    if (fold.view) return void fold.unfold();
    deskPanelOpen = highlightsOpen = false;
    tocCurrent = findTocCurrent();
    tocOpen = !tocOpen;
  }

  /** Save what isn't saved yet; Done (or Mark read, in a room) what is. */
  let mainAction = $derived.by(
    ():
      | (Omit<LiftAction, 'onclick'> & {
          title: string;
          toggles?: boolean;
          onclick: (e: MouseEvent) => void;
        })
      | undefined => {
      if (onArchive && (isSaved || !onToggleSave)) {
        return {
          label: isArchived ? 'Put back' : 'Done',
          icon: isArchived ? 'inbox-up' : 'check',
          title: isArchived
            ? 'Put back in the Queue (e)'
            : isSaved
              ? 'Done. It stays on your Shelf (e)'
              : 'Done (e)',
          onclick: () => onArchive(),
        };
      }
      if (onMarkRead || markedRead) {
        return {
          label: 'Done',
          icon: 'check',
          title: 'Done',
          active: markedRead,
          disabled: markedRead,
          onclick: () => onMarkRead?.(),
        };
      }
      if (!showSaveControl) return undefined;
      return {
        label: isSaved ? 'Saved' : 'Save',
        icon: isSaved ? 'inbox' : 'inbox-down',
        title: saveSplit ? saveToggleTitle : saveTitle,
        active: isSaved,
        toggles: saveSplit,
        onclick: (e) => {
          if (saveSplit) return savePanel.toggle();
          saveAnchorEl = e.currentTarget as HTMLElement;
          savePanel.press();
        },
      };
    }
  );

  let menuItems = $derived.by((): ShareMenuItem[] => {
    const items: ShareMenuItem[] = [
      paged
        ? {
            label: 'Read by scrolling',
            icon: 'align-justify',
            onclick: () => setViewMode('scroll'),
          }
        : { label: 'Read in pages', icon: 'book-open', onclick: () => setViewMode('paged') },
    ];

    const keep: ShareMenuItem[] = [];
    if (showSaveControl && saveOpensPanel) {
      keep.push({
        label: saveMenuTitle,
        hint: !isSaved ? undefined : isArchived ? 'Done' : 'In your Queue',
        icon: 'shelf',
        onclick: () => {
          saveAnchorEl = undefined;
          savePanel.press();
        },
      });
    }
    keep.push({
      label: 'Tag',
      hint: itemTags.join(', ') || undefined,
      icon: 'tag',
      onclick: () => (tagMenuOpen = true),
    });
    if (canComeBack) {
      keep.push({
        label: resurfaceMenuLabel(comesBack, Date.now()),
        icon: 'clock',
        active: Boolean(comesBack),
        onclick: openComeBack,
      });
    }
    if (canDesk) {
      keep.push({
        label: 'Desk',
        hint: deskStore.has(itemKey) ? 'This is on it' : undefined,
        icon: 'layers',
        onclick: () => {
          tocOpen = highlightsOpen = false;
          deskPanelOpen = true;
        },
      });
    }

    const share: ShareMenuItem[] = [
      { label: 'Copy link', icon: 'link', onclick: handleCopyLink },
      ...shareItems,
    ];
    if (discussionPageUrl) {
      share.push({
        label: 'Copy discussion link',
        icon: 'message-circle',
        onclick: handleCopyDiscussionLink,
      });
    }
    const pass: ShareMenuItem[] = [
      { label: 'Share', icon: 'share', active: sharedNow, submenu: share },
    ];
    if (canRecommend) {
      pass.push({
        label: isRecommended ? 'Recommended' : 'Recommend',
        hint: isRecommended ? 'Publicly. Choose to take it back' : 'Publicly',
        icon: 'thumbs-up',
        active: isRecommended,
        onclick: toggleRecommend,
      });
    }
    if (itemUrl) {
      pass.push({ label: 'Open in browser', icon: 'external-link', onclick: handleOpenUrl });
    }

    const rest: ShareMenuItem[] = [];
    if (canSaveToIntegration) {
      rest.push(
        {
          label: 'Save to Semble',
          hint: PUBLIC_APP_HINTS.semble,
          icon: 'semble',
          onclick: saveToSemble,
        },
        {
          label: 'Save to Margin',
          hint: PUBLIC_APP_HINTS.margin,
          icon: 'margin',
          onclick: saveToMargin,
        },
        {
          label: 'Connect on Semble',
          hint: PUBLIC_APP_HINTS.connect,
          icon: 'link',
          onclick: connectOnSemble,
        }
      );
    }
    if (workspaceItem) {
      const item = workspaceItem;
      rest.push({ label: 'Send to…', icon: 'send', onclick: () => offerToWorkspace(item) });
    }
    if (liveSave) {
      const { rkey } = liveSave;
      rest.push({
        label: 'Edit details',
        icon: 'edit',
        onclick: () => savesStore.openEditor(rkey),
      });
    }
    if (onRemove) {
      rest.push({
        label: deleteConfirming ? 'Confirm delete?' : 'Delete',
        icon: 'trash',
        danger: true,
        keepOpen: !deleteConfirming,
        onclick: handleDeleteClick,
      });
    }

    for (const group of [keep, pass]) {
      items.push(...group.map((item, i) => (i === 0 ? { ...item, rule: true } : item)));
    }
    if (rest.length) {
      items.push({ label: 'More', icon: 'more-horizontal', rule: true, submenu: rest });
    }
    return items;
  });

  let overflowItems = $derived.by(() => {
    const items: {
      label: string;
      hint?: string;
      icon?: string;
      variant?: 'default' | 'danger';
      active?: boolean;
      keepOpen?: boolean;
      onclick: () => void;
    }[] = [];

    items.push({
      label: `Tag${itemTags.length > 0 ? ` (${itemTags.length})` : ''}`,
      icon: 'tag',
      onclick: () => {
        tagMenuOpen = true;
      },
    });

    if (canSaveToIntegration) {
      items.push({
        label: 'Save to Semble',
        hint: PUBLIC_APP_HINTS.semble,
        icon: 'semble',
        onclick: saveToSemble,
      });
      items.push({
        label: 'Save to Margin',
        hint: PUBLIC_APP_HINTS.margin,
        icon: 'margin',
        onclick: saveToMargin,
      });
      items.push({
        label: 'Connect on Semble',
        hint: PUBLIC_APP_HINTS.connect,
        icon: 'link',
        onclick: connectOnSemble,
      });
    }

    if (canComeBack) {
      items.push({
        label: resurfaceMenuLabel(comesBack, Date.now()),
        icon: 'clock',
        active: Boolean(comesBack),
        onclick: openComeBack,
      });
    }

    if (liveSave) {
      const rkey = liveSave.rkey;
      items.push({
        label: 'Edit details',
        icon: 'edit',
        onclick: () => savesStore.openEditor(rkey),
      });
    }

    if (onRemove) {
      items.push({
        label: deleteConfirming ? 'Confirm delete?' : 'Delete',
        icon: 'trash',
        variant: deleteConfirming ? 'danger' : 'default',
        keepOpen: !deleteConfirming,
        onclick: handleDeleteClick,
      });
    }

    if (itemUrl) {
      items.push({
        label: 'Open in browser',
        icon: 'external-link',
        onclick: handleOpenUrl,
      });
    }

    items.push({
      label: 'Copy link',
      icon: 'link',
      onclick: handleCopyLink,
    });

    if (discussionPageUrl) {
      items.push({
        label: 'Open discussion page',
        icon: 'message-circle',
        onclick: openDiscussionPage,
      });
      items.push({
        label: 'Copy discussion link',
        icon: 'message-circle',
        onclick: handleCopyDiscussionLink,
      });
    }

    if (workspaceItem) {
      const item = workspaceItem;
      items.push({
        label: 'Send to…',
        icon: 'send',
        onclick: () => offerToWorkspace(item),
      });
    }

    return items;
  });

  const barHasKeys = () =>
    grounded && !!document.querySelector('.modal-backdrop, .notif-panel, .account-menu');

  function handleKeydown(e: KeyboardEvent) {
    // The other page's keys.
    if (!at.takes(e)) return;
    // This runs in the capture phase (so it beats the feed's own shortcuts), which
    // means a textarea's bubble-phase stopPropagation can't shield it — guard here
    // instead. Ignore keystrokes coming from an editable element (e.g. the share
    // note box) so letters like t/e/s type normally rather than firing shortcuts.
    const target = e.target as HTMLElement | null;
    // A ticked row's checkbox in the Highlights panel still lets Escape and
    // Shift+H put the panel away, and one on the folded page every key.
    const panelCheckbox =
      target instanceof HTMLInputElement &&
      target.type === 'checkbox' &&
      (!!target.closest('.reader-fold') ||
        (!!target.closest('.reader-highlights') && (e.key === 'Escape' || e.key === 'H')));
    if (
      target &&
      !panelCheckbox &&
      (target.isContentEditable ||
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT')
    ) {
      return;
    }
    // On the ground the places bar is in reach: what it opens takes the keys.
    if (barHasKeys()) return;
    // And so does the list beside the page, for what moves in it.
    const inList = !!target?.closest('.place-list');
    if (inList && /^(Escape|Enter| |j|k|ArrowUp|ArrowDown)$/.test(e.key)) return;
    // And a highlight's Share list.
    if (target?.closest('.highlight-popover.share-view')) return;
    // The details editor floats over the reader: its keys are its own.
    if (savesStore.editing) return;
    // So are the link menu's, and the Save panel it opens: Escape there puts
    // that away, not the reader.
    if (linkInterception.menuState) return;
    // Closed to its spine, it has only the way out. What its other keys do would
    // happen in the list behind it.
    if (at.folded) {
      if (
        e.key !== 'Escape' &&
        !(/^[osth]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey)
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.repeat) at.leave();
      return;
    }
    if (tagMenuOpen) {
      e.stopPropagation();
      return;
    }
    // Escape puts the Style menu away, wherever focus is, not the reader.
    if (styleMenuOpen && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      styleMenuOpen = false;
      styleBtnEl?.focus();
      return;
    }
    // The Style rows' arrows move the font, not the paragraph.
    if (target?.closest('.style-options') && !(stage.level > 0 && e.key === 'Escape')) return;
    // Escape puts the Save panel away (it listens for it), not the reader.
    if (savePanel.open && e.key === 'Escape') return;
    // The collection picker's field has the keys. If the focus has got out of it, they
    // still aren't the page's.
    if (collectAnchorEl) {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      collectAnchorEl.focus({ preventScroll: true });
      collectAnchorEl = undefined;
      return;
    }
    // And a highlight's menu, a selection's or a selected highlight, the same way.
    if (
      e.key === 'Escape' &&
      (e.defaultPrevented ||
        highlightsHook.popoverState ||
        highlightsHook.selectedHighlightId ||
        communityHighlightsHook.popoverState)
    ) {
      return;
    }
    // The short row's ⋯, and Share: their keys are their own.
    // Escape puts the menu away wherever focus has got to.
    if (short && (overflowMenuOpen || shareMenuOpen)) {
      if (e.key === 'Escape' && !target?.closest('.share-menu')) {
        e.preventDefault();
        e.stopPropagation();
        (overflowMenuOpen ? saveBtnEl : shareBtnEl)?.focus();
        overflowMenuOpen = shareMenuOpen = false;
      }
      return;
    }
    const noMod = !e.metaKey && !e.ctrlKey && !e.altKey;
    // Nor with a dialog over it.
    const alone = noMod && !document.querySelector('.modal-backdrop');
    if (e.key === 'Escape' && deskPanelOpen) {
      e.preventDefault();
      e.stopPropagation();
      deskPanelOpen = false;
    } else if (fold.view && (overflowMenuOpen || shareMenuOpen)) {
      return;
    } else if (noMod && fold.key(e)) {
      e.preventDefault();
      e.stopPropagation();
    } else if (desk.moving) {
      // On the way to another piece: neither is there to act on.
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'Escape' && desk.picking) {
      e.preventDefault();
      e.stopPropagation();
      desk.closePicker();
    } else if (e.key === 'Escape' && (tocOpen || tocSheetOpen)) {
      // Close the contents, not the reader.
      e.preventDefault();
      e.stopPropagation();
      tocOpen = tocSheetOpen = false;
    } else if (e.key === 'Escape' && (highlightsOpen || highlightsSheetOpen)) {
      e.preventDefault();
      e.stopPropagation();
      highlightsOpen = highlightsSheetOpen = false;
    } else if (e.key === 'Escape' && (deskPanelOpen || deskSheetOpen)) {
      e.preventDefault();
      e.stopPropagation();
      deskPanelOpen = deskSheetOpen = false;
    } else if (
      stage.level > 0 &&
      (e.key === 'Escape' || /^(j|k|h|ArrowUp|ArrowDown)$/.test(e.key))
    ) {
      // Off the page: Escape goes back a step, and there's no text to move in.
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      stage.back();
    } else if ((e.key === '`' || e.code === 'Backquote') && noMod && canDesk) {
      // Back to the piece open before this one.
      e.preventDefault();
      e.stopPropagation();
      switchToPrevious();
    } else if ((e.key === '[' || e.key === ']') && alone && newDesign.active && canDesk) {
      // The piece to the left or right on the Desk.
      e.preventDefault();
      e.stopPropagation();
      const next = at.along(e.key === ']' ? 1 : -1);
      if (next && !e.repeat) switchDesk(next);
    } else if (e.key === 'p' && alone && newDesign.on && laysDown && canLie) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggleKept();
    } else if (e.key === 'o' && alone) {
      // This piece's, not the one selected in the list behind.
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) handleOpenUrl();
    } else if (e.key === 'm' && alone && newDesign.on) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && readerItem.type !== 'saved') toggleItemRead(readerItem);
    } else if (e.key === '-' && noMod && folds) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) foldPage();
    } else if ((e.key === 'f' && noMod && grounded) || (e.key === 'Escape' && full)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) at.setFull(!full);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      // Held, it closes one thing, not the next one too.
      if (!e.repeat) onClose();
    } else if (e.key === 'e' && noMod && onArchive) {
      e.preventDefault();
      e.stopPropagation();
      onArchive();
    } else if (e.key === 's' && noMod && onToggleSave) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) savePanel.toggle();
    } else if (e.key === 'l' && noMod && canCollect) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat)
        toggleCollect(collectBarBtnEl ?? collectBtnEl ?? saveBtnEl ?? overflowRef ?? undefined);
    } else if (e.key === 'c' && noMod && hasToc) {
      e.preventDefault();
      e.stopPropagation();
      toggleToc();
    } else if (e.key === 'H' && noMod && articleHighlights.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      toggleHighlights();
    } else if (e.key === 't' && noMod) {
      e.preventDefault();
      e.stopPropagation();
      if (mobileStore.isMobile) stage.open('tags');
      else tagMenuOpen = !tagMenuOpen;
    } else if ((e.key === 'j' || e.key === 'k') && noMod) {
      // Vim-style: step paragraphs, or turn pages when paged (where paragraph
      // tracking is off). Stopping them here also keeps the feed's own j/k from
      // moving the selection hidden behind the reader.
      e.preventDefault();
      e.stopPropagation();
      const forward = e.key === 'j';
      if (paged && pagedController) {
        if (forward) pagedController.next();
        else pagedController.prev();
      } else if (forward) paragraphTracking.nextParagraph();
      else paragraphTracking.prevParagraph();
    } else if (e.key === 'ArrowDown' && noMod) {
      e.preventDefault();
      e.stopPropagation();
      paragraphTracking.nextParagraph();
    } else if (e.key === 'ArrowUp' && noMod) {
      e.preventDefault();
      e.stopPropagation();
      paragraphTracking.prevParagraph();
    } else if (e.key === 'h' && noMod) {
      e.preventDefault();
      e.stopPropagation();
      highlightsHook.toggleParagraphHighlight(paragraphTracking.currentParagraphIndex);
    }
  }

  // Prevent touch events from bubbling to PullToRefresh while the reader overlay
  // is open.
  function stopTouchPropagation(e: TouchEvent) {
    e.stopPropagation();
  }

  // Dismiss the contents panel when clicking outside the header. (The Style
  // menu puts itself away.)
  function handleClickOutside(e: MouseEvent) {
    if (!tocOpen && !deskPanelOpen && !highlightsOpen) return;
    const target = e.target as Node;
    // A Desk row's × removes its own row before this runs: a detached target
    // was inside the panel, not outside the header.
    if (!target.isConnected) return;
    if (headerRef && !headerRef.contains(target)) {
      tocOpen = false;
      deskPanelOpen = false;
      highlightsOpen = false;
    }
  }

  onMount(() => {
    installMarginaliaInk();
    document.addEventListener('keydown', handleKeydown, true);
    document.addEventListener('click', handleClickOutside);
    // The reader is a DOM child of PullToRefresh, so touch events bubble up
    // and trigger pull-to-refresh even though the reader is a fixed overlay.
    overlayEl?.addEventListener('touchstart', stopTouchPropagation, {
      passive: true,
    });
    overlayEl?.addEventListener('touchmove', stopTouchPropagation, {
      passive: true,
    });
    overlayEl?.addEventListener('touchend', stopTouchPropagation, {
      passive: true,
    });
  });
  onDestroy(() => {
    if (progressRaf != null) {
      cancelAnimationFrame(progressRaf);
      progressRaf = null;
    }
    document.removeEventListener('keydown', handleKeydown, true);
    document.removeEventListener('click', handleClickOutside);
    overlayEl?.removeEventListener('touchstart', stopTouchPropagation);
    overlayEl?.removeEventListener('touchmove', stopTouchPropagation);
    overlayEl?.removeEventListener('touchend', stopTouchPropagation);
  });

  // Readings (utils/readings.ts): opening a piece after a long gap starts a new
  // reading, and the marks from before it show as an earlier layer. Counted
  // once per piece opened, before this opening records any progress of its own.
  // A book is read over many sittings, so an EPUB has one reading.
  const readingsOn = $derived(!epubSave);
  // Decided on fresh labels: once the cache has loaded, from what this device
  // knew when the piece opened plus what the open-time pull brings from other
  // devices, so a laptop asleep for weeks doesn't call yesterday's read on the
  // phone a new reading. Activity is counted from before the opening, so this
  // opening's own progress never hides the gap.
  let openedFor: { key: string; at: number } | null = null;
  let readingNotedFor: string | null = null;
  $effect(() => {
    const key = itemKey;
    if (openedFor?.key !== key) openedFor = { key, at: Date.now() };
    if (!readingsOn || readingNotedFor === key) return;
    if (itemLabelsStore.isLoading || savesStore.loading) return;
    readingNotedFor = key;
    const openedAt = openedFor.at;
    untrack(() => {
      const keys = progressKeys;
      const type = labelItemType;
      const earlier = itemLabelsStore.readingActivity(key, keys, openedAt);
      const pull = auth.isAuthenticated
        ? itemLabelsStore.pullDelta(OPEN_DELTA_MIN_INTERVAL_MS)
        : Promise.resolve();
      void pull
        .then(() => itemLabelsStore.noteReadingOpened(key, type, keys, openedAt, earlier))
        .then((started) => {
          // Not a new reading after all (another device read it lately): go
          // back to the place, unless the reader has already moved.
          if (started || resumePlace?.key !== key || openedFor?.key !== key) return;
          const moved = paged ? pagedTurned : paragraphTracking.readerMoved;
          if (!moved) resumeEarlierPlace();
        });
    });
  });
  let layers = $derived(
    readingsOn
      ? readingLayers(itemLabelsStore.getReadings(itemKey), itemLabelsStore.getHighlights(itemKey))
      : null
  );
  // Worth a word only when there's something from before to show.
  let rereading = $derived(
    layers && layers.count > 1 && layers.earlier.size + layers.markedAgain.size > 0 ? layers : null
  );
  let tallies = $derived(
    rereading
      ? readingTallies(itemLabelsStore.getReadings(itemKey), itemLabelsStore.getHighlights(itemKey))
      : []
  );
  function readingLine(l: { count: number; firstReadAt: number | null }): string {
    const first = l.firstReadAt ? ` · first read ${formatReadingWhen(l.firstReadAt)}` : '';
    return `Your ${ordinal(l.count)} reading${first}`;
  }
  // The first opening of a new reading starts at the top, not where the last
  // reading stopped; the old place is kept here for "Back to where you were".
  // Asked before restoring, from what this device holds; if the decision made
  // on fresh labels says it isn't a new reading after all, the place comes back
  // by itself while the reader hasn't moved.
  let resumePlace = $state<{ key: string; paragraphIndex: number; total: number } | null>(null);
  function startsFresh(key: string): boolean {
    if (!readingsOn || itemLabelsStore.isLoading) return false;
    const saved = savedProgress();
    if (!saved || saved.paragraphIndex <= 0) return false;
    const openedAt = openedFor?.key === key ? openedFor.at : Date.now();
    // This opening may already have been counted (the decision can land before
    // the body does): a reading begun since it opened is this one.
    const readings = itemLabelsStore.getReadings(key);
    const begunNow = readings.length > 1 && readings[readings.length - 1].startedAt >= openedAt;
    if (!begunNow && !itemLabelsStore.wouldStartReading(key, progressKeys, openedAt)) return false;
    resumePlace = { key, paragraphIndex: saved.paragraphIndex, total: saved.totalParagraphs };
    return true;
  }
  function resumeEarlierPlace() {
    const place = resumePlace;
    if (!place || place.key !== itemKey) return;
    resumePlace = null;
    // The page may be folded down: the place is in the text.
    flushSync(() => fold.drop());
    if (paged && pagedController) {
      const paras = detectReaderParagraphs();
      const el = paras[Math.min(place.paragraphIndex, paras.length - 1)];
      if (el) pagedController.goToElement(el, { instant: true });
    } else {
      paragraphTracking.scrollToParagraph(place.paragraphIndex, { instant: true });
    }
  }
  let resumeLabel = $derived.by(() => {
    if (!resumePlace || resumePlace.key !== itemKey) return null;
    const { paragraphIndex, total } = resumePlace;
    const pct = total > 0 ? Math.round((paragraphIndex / total) * 100) : 0;
    return pct > 0 && pct < 100 ? `Back to where you were (${pct}%)` : 'Back to where you were';
  });

  // Show or hide the earlier marks: per device, like the PDF view.
  const EARLIER_MARKS_KEY = 'skyreader-earlier-marks';
  let hideEarlier = $state(
    (() => {
      try {
        return localStorage.getItem(EARLIER_MARKS_KEY) === 'hide';
      } catch {
        return false;
      }
    })()
  );
  function toggleEarlier() {
    hideEarlier = !hideEarlier;
    try {
      localStorage.setItem(EARLIER_MARKS_KEY, hideEarlier ? 'hide' : 'show');
    } catch {
      // Private mode: the choice lasts this session.
    }
  }
  // When an earlier highlight was made, for its note and its toolbar.
  function earlierWhen(highlightId: string): string | null {
    if (!layers?.earlier.has(highlightId) && !layers?.markedAgain.has(highlightId)) return null;
    const h = itemLabelsStore.getHighlights(itemKey).find((x) => x.id === highlightId);
    return h ? formatReadingWhen(h.createdAt) : null;
  }

  // Paragraph tracking for read progress
  const paragraphTracking = useParagraphTracking({
    contentEl: () => readerBodyEl,
    scrollRoot: () => overlayEl,
    itemKey: () => itemKey,
    itemType: () => labelItemType,
    progressKeys: () => progressKeys,
    // Scroll-driven — disabled in paged mode (paged position is tracked by page).
    enabled: () => !paged,
    paused: () => Boolean(fold.view),
  });

  // Link interception for showing context menu on link clicks
  const linkInterception = useLinkInterception({
    contentEl: () => readerBodyEl,
    enabled: () => true,
    // Paged mode: a footnote jump turns to the target's page (scrolling would
    // slide the paged viewport sideways and desync every later page turn).
    pagedController: () => pagedController,
    // From a crease of the folded page, the text comes back to jump in.
    beforeJump: () => flushSync(() => fold.drop()),
    // The tour's Feedback link is the app's own board: go there, no menu.
    follow: (href) => {
      if (!isWelcome || href !== WELCOME_FEEDBACK_URL) return false;
      void goto('/feedback');
      return true;
    },
  });

  // A link to a page already saved carries a tray before it. Runs again
  // when the body is re-rendered and when a save comes or goes (isSaved reads
  // the store), so a link saved from its menu is marked at once.
  $effect(() => {
    const body = readerBodyEl;
    void sanitizedContent;
    if (!body) return;
    const changed = markSavedLinks(body, itemUrl, (u) => savesStore.isSaved(u));
    // A mark can rewrap a line, and the pager doesn't watch attributes.
    if (changed && paged) untrack(() => pagedController?.recalc());
  });

  // Room beside the paged spread, measured by PagedView.
  let pagedSideRoom = $state(0);

  /** It scrolls as one page of text, so it folds. */
  let canFold = $derived(!paged && !showOriginalPdf && !collection);
  /** The new desktop design: it lies on the ground. */
  let grounded = $derived(newDesign.active && canDesk && canFold && !epubSave);
  // In pages, or a book, it has the window already.
  let full = $derived(grounded && at.full);

  // One that wouldn't lie on the Desk has no spine to close to.
  let folds = $derived(grounded && canLie);
  /** Close the page to its spine: it stays on the Desk, where it is. */
  function foldPage() {
    if (!folds) return;
    deskStore.keep(deskCurrent);
    flushPlace();
    // What floats over the page would stay behind.
    highlightsHook.closePopover();
    highlightsHook.deselectHighlight();
    highlightsHook.closeNote();
    communityHighlightsHook.closePopover();
    linkInterception.closeMenu();
    // Nor should it play on with nothing in sight to stop it.
    for (const el of readerBodyEl?.querySelectorAll<HTMLMediaElement>('audio, video') ?? []) {
      el.pause();
    }
    for (const el of readerBodyEl?.querySelectorAll<HTMLIFrameElement>(
      'iframe[src*="enablejsapi=1"]'
    ) ?? []) {
      const pause = { event: 'command', func: 'pauseVideo', args: [] };
      el.contentWindow?.postMessage(JSON.stringify(pause), new URL(el.src).origin);
    }
    at.fold();
  }

  // Where notes live: in the page margin when reading on a wide screen, or
  // unfolded under their paragraph (a gloss) where there is no margin — on
  // mobile, beside another page, and in paged mode when the spread leaves no
  // room beside it.
  const marginaliaLayout = $derived<'margin' | 'gloss'>(
    mobileStore.isMobile ||
      (grounded && at.place.notesEnd === null) ||
      (paged && pagedSideRoom < MIN_MARGIN_ROOM)
      ? 'gloss'
      : 'margin'
  );
  const communityEnabled = $derived(readerItem.type === 'saved' && preferences.communityHighlights);

  // Highlights hook
  const highlightsHook = useHighlights({
    contentEl: () => readerBodyEl,
    itemKey: () => itemKey,
    itemType: () => labelItemType,
    enabled: () => true,
    itemUrl: () => itemUrl,
    itemTitle: () => title,
    layout: () => marginaliaLayout,
    earlier: () => layers?.earlier ?? new Set(),
    hideEarlier: () => hideEarlier,
    takes: at.takes,
  });
  const communityHighlightsHook = useCommunityHighlights({
    contentEl: () => readerBodyEl,
    itemUrl: () => itemUrl,
    enabled: () => communityEnabled,
    // Paged, other readers' notes stay inline: the left margin is the spread's.
    inMargin: () => marginaliaLayout === 'margin' && !paged,
  });

  // Where the reader's own highlight covers other readers' marks, a tap there
  // opens the reader's toolbar, not their card. Without a margin (the gloss
  // layout, or paged) nothing else leads to those readers, so the toolbar
  // names them, a row per passage, and each row opens that passage's card.
  function communityUnder(highlightId: string) {
    const body = readerBodyEl;
    if (!body) return [];
    const byGroup = new Map<string, HTMLElement[]>();
    const add = (el: HTMLElement) => {
      const id = el.dataset.communityId;
      if (!id) return;
      const list = byGroup.get(id) ?? [];
      if (!list.includes(el)) list.push(el);
      byGroup.set(id, list);
    };
    const own = body.querySelectorAll<HTMLElement>(
      `mark.highlight[data-highlight-id="${CSS.escape(highlightId)}"]`
    );
    for (const mark of own) {
      // Every enclosing community mark (two passages can nest), then any inside.
      let outer = mark.parentElement?.closest<HTMLElement>('mark.community-highlight');
      while (outer && body.contains(outer)) {
        add(outer);
        outer = outer.parentElement?.closest<HTMLElement>('mark.community-highlight');
      }
      mark.querySelectorAll<HTMLElement>('mark.community-highlight').forEach(add);
    }
    const groups = communityHighlightsHook.groups;
    return [...byGroup].flatMap(([id, marks]) => {
      const group = groups.find((g) => g.id === id);
      return group ? [{ group, marks }] : [];
    });
  }

  function readerNames(group: CommunityHighlightGroup): string {
    const seen = new Set<string>();
    const named: string[] = [];
    let unnamed = 0;
    for (const person of group.people) {
      if (seen.has(person.did)) continue;
      seen.add(person.did);
      const name = person.displayName || person.handle;
      if (name) named.push(name);
      else unnamed++;
    }
    const names = [...named, ...Array<string>(unnamed).fill('a reader')];
    if (names.length <= 2) return names.join(' and ');
    return `${names[0]} and ${names.length - 1} others`;
  }

  // An earlier reading's highlight, tapped: when it was, and "Still matters",
  // which marks it into this reading (and a second tap takes that back).
  const fromReading = $derived.by(() => {
    const state = highlightsHook.popoverState;
    const id = state?.mode === 'remove' ? state.highlightId : undefined;
    if (!id || !layers) return undefined;
    const markedAgain = layers.markedAgain.has(id);
    if (!markedAgain && !layers.earlier.has(id)) return undefined;
    const when = earlierWhen(id);
    return {
      label: when ? `Marked in ${when}` : 'Marked in an earlier reading',
      markedAgain,
      onToggle: () => {
        void itemLabelsStore.setHighlightMarkedAgain(itemKey, id, !markedAgain);
      },
    };
  });

  const alsoHighlightedBy = $derived.by(() => {
    const state = highlightsHook.popoverState;
    void communityHighlightsHook.version;
    if (state?.mode !== 'remove' || !state.highlightId) return undefined;
    if (marginaliaLayout === 'margin' && !paged) return undefined;
    const highlightId = state.highlightId;
    const rows = communityUnder(highlightId).map(({ group }) => ({
      label: readerNames(group),
      open: () => {
        // Look again: the marks may have been re-drawn since the toolbar opened.
        const marks = communityUnder(highlightId).find((c) => c.group.id === group.id)?.marks;
        if (!marks?.length) return;
        // Paged, anchor on a mark on the page in view, not one a page away; if
        // none of theirs is on it, on the highlight the toolbar was open on.
        const viewport = readerBodyEl?.closest('.paged-viewport');
        const onPage = (m: HTMLElement) =>
          !!viewport && !!visibleClientRect(m.getClientRects(), viewport.getBoundingClientRect());
        const own = readerBodyEl?.querySelectorAll<HTMLElement>(
          `mark.highlight[data-highlight-id="${CSS.escape(highlightId)}"]`
        );
        const anchor = viewport
          ? (marks.find(onPage) ?? [...(own ?? [])].find(onPage) ?? marks[0])
          : marks[0];
        highlightsHook.closePopover();
        highlightsHook.deselectHighlight();
        communityHighlightsHook.open(group.id, anchor);
        // The row that had focus is gone with the toolbar: hand it to the card.
        void tick().then(() => document.querySelector<HTMLElement>('.community-popover')?.focus());
      },
    }));
    return rows.length ? rows : undefined;
  });

  // Which marks are earlier, or whether they show, changed (a reading began, a
  // highlight was marked again, the toggle): re-draw. Keyed on the set's
  // contents, since a new Set comes with every highlight change.
  let lastEarlierKey: string | null = null;
  $effect(() => {
    const next = `${hideEarlier}|${[...(layers?.earlier ?? [])].sort().join(',')}`;
    if (lastEarlierKey !== null && lastEarlierKey !== next) {
      untrack(() => highlightsHook.applyHighlights());
    }
    lastEarlierKey = next;
  });

  // Switching between margin and gloss (a resize across the mobile breakpoint,
  // or toggling paged reading) changes what's drawn inline, so re-draw.
  let lastMarginaliaLayout: 'margin' | 'gloss' | null = null;
  $effect(() => {
    const next = marginaliaLayout;
    if (lastMarginaliaLayout && lastMarginaliaLayout !== next) {
      untrack(() => {
        highlightsHook.closeNote();
        highlightsHook.applyHighlights();
        communityHighlightsHook.apply();
      });
    }
    lastMarginaliaLayout = next;
  });

  // Set up observer when the reader body is mounted — and re-run it whenever the
  // rendered content changes. Saved/article bodies load lazily (see the lazy*
  // effects above), so the first frame shows only the short description fallback;
  // depending on `sanitizedContent` here re-detects paragraphs against the full
  // body once it lands. `restoredForKey` gates the position restore to once per
  // item, but keeps retrying while a restore comes back `'partial'` (the saved
  // paragraph isn't in the detected set yet because the body is still loading).
  let restoredForKey: string | null = null;
  $effect(() => {
    void sanitizedContent; // re-run when the lazily-loaded body settles
    const bodyPending = savedBodyPending;
    const key = itemKey;
    if (readerBodyEl && overlayEl) {
      tick().then(() => {
        paragraphTracking.setupObserver();
        linkInterception.attach();
        highlightsHook.attach();
        communityHighlightsHook.attach();
        // The scroll-driven progress bar + paragraph position restore only apply
        // to scroll mode; paged mode handles its own page restore (see above).
        if (paged) return;
        holdPlace?.();
        // Re-measure now that the (possibly lazily-loaded) body has settled, so
        // the bar reflects the current scroll position immediately.
        updateReadingProgress();
        if (restoredForKey === key) return;
        // Under its card on the Desk, the page waits for the text the card shows.
        if (bodyPending && desk.loading) return;
        setTimeout(() => {
          if (restoredForKey === key) return;
          restoreScrollPosition(key);
        }, 100);
      });
    }
    return () => {
      paragraphTracking.cleanup();
      linkInterception.detach();
      highlightsHook.detach();
      communityHighlightsHook.detach();
    };
  });

  // A place that arrived while the page was folded down, for when the text is back.
  let restoreUnfolded: string | null = null;
  $effect(() => {
    if (fold.shown) return;
    const key = restoreUnfolded;
    restoreUnfolded = null;
    if (key !== null && key === untrack(() => itemKey)) untrack(() => restoreScrollPosition(key));
  });

  // A saved place is a paragraph, lined up near the top. Back on a piece left a
  // moment ago on the Desk, the page goes just where its card shows it instead,
  // unless its place has moved since (on another device).
  function matchCard(): boolean {
    const leaf = desk.loading ? desk.leafOf(deskCurrent.key) : undefined;
    if (leaf?.top === undefined || !overlayEl) return false;
    if (leaf.place !== (savedProgress()?.paragraphIndex ?? 0)) return false;
    const first = detectReaderParagraphs()[leaf.first];
    if (!first) return false;
    const top = first.getBoundingClientRect().top - overlayEl.getBoundingClientRect().top;
    paragraphTracking.jumpTo(overlayEl.scrollTop + top - leaf.top);
    return true;
  }

  function restoreScrollPosition(key: string) {
    if (untrack(() => fold.shown)) {
      restoreUnfolded = key;
      return;
    }
    if (untrack(() => startsFresh(key))) {
      restoredForKey = key;
      return;
    }
    suppressScrollHide = true;
    const result = paragraphTracking.restorePosition();
    // 'exact'/'none' are terminal; 'partial' means retry on the next
    // content settle (the full body hasn't arrived yet).
    restoredForKey = result !== 'partial' ? key : null;
    const matched = result !== 'partial' && matchCard();
    if (result !== 'none' || matched) {
      // Let the jump's scroll events pass before re-enabling header hide
      setTimeout(() => {
        if (overlayEl) lastScrollY = overlayEl.scrollTop;
        suppressScrollHide = false;
        updateReadingProgress();
      }, 600);
    } else {
      suppressScrollHide = false;
    }
  }

  // Another device's place may not have reached this one yet: label deltas are
  // pulled on a timer and when the tab comes back, and a tab left open on a
  // laptop may not have asked since the reader put their phone down. So opening
  // an item asks now, and a newer place that arrives is restored — but only
  // while the reader hasn't started scrolling or paging here, so a late answer
  // never moves someone who is already reading.
  $effect(() => {
    const key = itemKey;
    if (!auth.isAuthenticated) return;
    // Cleared when the item changes or the reader closes; once closed, the
    // item prop is gone and reading `itemKey` would throw.
    let current = true;
    untrack(() => {
      const before = savedProgress()?.lastReadAt ?? 0;
      void itemLabelsStore.pullDelta(OPEN_DELTA_MIN_INTERVAL_MS).then(() => {
        if (!current || (savedProgress()?.lastReadAt ?? 0) <= before) return;
        if (paged) {
          // Not yet restored: the paged restore reads the new place itself.
          if (pagedRestoredForKey !== key || pagedPage !== pagedLandedPage) return;
          pagedRestoringKey = null;
          pagedRestoredForKey = null;
          return;
        }
        // Not yet restored (or still waiting on the body): that restore reads
        // the new place when it runs.
        if (restoredForKey !== key || paragraphTracking.readerMoved) return;
        restoreScrollPosition(key);
      });
    });
    return () => {
      current = false;
    };
  });

  // --- On a phone: the page as a card, and what's on the ground under it.

  /** What the progress line along the bottom edge takes from pages. */
  const PROGRESS_INSET = 6;
  /** What the strip covers while the page is lifted (ReaderLift's `--strip`). */
  const STRIP_INSET = 74;

  const stage = useReaderStage({
    page: () => overlayEl,
    enabled: () => mobileStore.isMobile && !fold.view,
    pullAnywhere: () => paged && preferences.pageTurnSwipe !== 'vertical',
    pullAtEnd: () => !paged,
    pinch: () => !showOriginalPdf,
    busy: () =>
      Boolean(
        highlightsHook.popoverState ||
        highlightsHook.selectedHighlightId ||
        highlightsHook.touchSelectionLive ||
        communityHighlightsHook.popoverState ||
        linkInterception.menuState
      ),
    onTap: () => (controlsVisible = !controlsVisible),
    onLower: () => (controlsVisible = false),
    onLeave: () => {
      highlightsHook.closePopover();
      highlightsHook.deselectHighlight();
      communityHighlightsHook.closePopover();
      linkInterception.closeMenu();
      measureMarks();
    },
    onArchive: () => (onArchive && !isArchived ? archiveFromStage : undefined),
    along: () => desk.along,
  });

  /** The title and what's under it, for a card: Back isn't on one. */
  function headerCopy(): string {
    const copy = articleHeaderEl?.cloneNode(true) as HTMLElement | undefined;
    copy?.querySelector('.page-back')?.remove();
    copy?.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    return copy?.innerHTML ?? '';
  }
  // However the open piece is read: a book has its own say, and isn't drawn on a card.
  let articlesPaged = $derived(preferences.readerViewMode === 'paged');
  // The other pieces on the Desk, on either side of it.
  const desk = useReaderDesk({
    stage,
    enabled: () => mobileStore.isMobile && canDesk && !fold.view,
    current: () => deskCurrent,
    go: swapPiece,
    stay: () => switchKeyInReader(itemKey),
    ready: () =>
      !savedBodyPending &&
      (showOriginalPdf || (paged ? pagedRestoredForKey === itemKey : restoredForKey === itemKey)),
    onScreen: () => {
      if (!overlayEl || !readerBodyEl || showOriginalPdf) return undefined;
      const view = overlayEl.getBoundingClientRect();
      const onPage = (el: Element) => {
        const r = el.getBoundingClientRect();
        return (
          r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right
        );
      };
      flushPlace();
      const paragraphs = detectReaderParagraphs();
      let first = paragraphs.findIndex(onPage);
      // Nothing but a picture, or the title: it's placed by what comes next.
      if (first < 0 && !paged) {
        first = paragraphs.findIndex((p) => p.getBoundingClientRect().top >= view.bottom);
      }
      if (first < 0) return undefined;
      const scale = view.height / overlayEl.offsetHeight || 1;
      // One that began a page back in Pages starts that much above this one.
      const rects = [...paragraphs[first].getClientRects()];
      const before = rects.filter((r) => paged && r.right <= view.left);
      const top = Math.min(...rects.filter((r) => !before.includes(r)).map((r) => r.top));
      return {
        ...pageCopy(
          readerBodyEl,
          paragraphs,
          first,
          Math.max(first, paragraphs.findLastIndex(onPage))
        ),
        top: (top - before.reduce((sum, r) => sum + r.height, 0) - view.top) / scale,
        first,
        place: savedProgress()?.paragraphIndex ?? 0,
        header: headerCopy(),
      };
    },
    lifted: () => lifted || stage.posed,
    paged: () => articlesPaged,
    printed: (entry) => {
      const item = pdfViewPref === 'original' ? deskItem(entry.key) : null;
      return item?.type === 'saved' && originalPdfOf(item.item) !== null;
    },
  });

  // --- The page folded down to its highlights or its contents, where it scrolls.

  let foldAwayEl = $state<HTMLElement>();
  const fold = useReaderFold({
    page: () => overlayEl,
    text: () => foldAwayEl,
    highlights: () => foldedHighlights,
    marksOf,
    headings: () => textToc.map((e) => e.el),
    blocks: detectReaderParagraphs,
    // On a phone, Back floats over the page's top.
    covered: () => (mobileStore.isMobile ? 40 : headerHeight),
    onLeave: () => {
      highlightsHook.closePopover();
      highlightsHook.deselectHighlight();
      highlightsHook.closeNote();
      communityHighlightsHook.closePopover();
      linkInterception.closeMenu();
    },
    onJump: (target) => {
      closeFootnotePreview();
      // They went somewhere else themselves: a place still to restore is stale.
      if (target && restoreUnfolded !== null) {
        restoredForKey = restoreUnfolded;
        restoreUnfolded = null;
      }
      if (overlayEl) lastScrollY = overlayEl.scrollTop;
      scheduleProgressUpdate();
    },
  });
  let lifted = $derived((controlsVisible || Boolean(fold.view)) && !linkInterception.menuState);
  // Found in the text, in reading order.
  let foldedHighlights = $derived(
    articleHighlights.filter((h) => anchoredHighlightIds.has(h.id)).map((h) => h.id)
  );
  /** The passage as the marks in the text have it, without searching the text for each. */
  function foldedQuote(h: Highlight): string {
    if (h.passage) return h.passage;
    const marks = marksOf(h.id);
    if (!marks.length) return highlightQuote(h);
    const range = document.createRange();
    range.setStartBefore(marks[0]);
    range.setEndAfter(marks[marks.length - 1]);
    return passageText(range) || highlightQuote(h);
  }
  async function removeFolded(ids: string[]) {
    highlightsHook.removeHighlightsWithUndo(ids);
    await tick();
    fold.refocus();
  }
  // Nothing left to fold to, or nothing that folds: the text comes back.
  $effect(() => {
    void itemKey;
    void canFold;
    untrack(() => fold.drop());
  });
  $effect(() => {
    const empty = fold.view === 'highlights' ? !articleHighlights.length : !hasToc;
    if (fold.view && empty) untrack(() => fold.unfold());
  });

  // --- The new desktop design: the page lies on the ground, with the places bar
  // over it, its notes and the rest of the Desk beside it. Pages turned one by
  // one, an original PDF, a book and an edition have the window to themselves.
  onDestroy(
    at.register({
      get grounded() {
        return grounded;
      },
      get entry() {
        return deskCurrent;
      },
      get keys() {
        return [itemKey, ...deskCurrent.progressKeys];
      },
      get parts() {
        return sheetEl && overlayEl ? { sheet: sheetEl, scroller: overlayEl } : null;
      },
      focus: () => overlayEl?.focus({ preventScroll: true }),
      show: showHighlight,
      flush: flushPlace,
    })
  );
  let groundVars = $derived.by(() => {
    if (!grounded) return '';
    const { top, left, width, pad, from, to } = at.place;
    return `--ground-top:${top}px;--page-left:${left}px;--page-width:${width}px;--page-pad:${pad}px;--page-from:${from}px;--page-to:${to}px`;
  });
  let noteRoom = $derived.by(() => {
    if (!grounded || at.place.notesEnd === null) return undefined;
    return {
      inset: at.place.pad + 18,
      start: at.place.notesStart,
      end: at.place.notesEnd,
    };
  });
  let sheetEl = $state<HTMLElement>();

  // It grows from the card it was opened from, and goes back to where it lies.
  onMount(() => {
    if (grounded && at.first() && sheetEl && overlayEl) growPage(sheetEl, [overlayEl]);
  });
  let leavingPage: { copy: HTMLElement; keys: string[] } | null = null;
  // By the time the depth has dropped, `grounded` has too.
  let wasGrounded = false;
  $effect(() => {
    wasGrounded = grounded && !at.folded;
  });
  function keepPage() {
    const content = overlayEl?.querySelector<HTMLElement>('.reader-container');
    const copy = wasGrounded && sheetEl && content ? copyPage(sheetEl, content) : null;
    leavingPage = copy && { copy, keys: [itemKey, ...deskCurrent.progressKeys] };
  }
  // Before the reader is taken down, while there's still a page to copy.
  $effect.pre(() => {
    if (at.leaves() && !leavingPage) untrack(keepPage);
  });
  beforeNavigate(({ willUnload }) => {
    if (!willUnload) keepPage();
  });
  onDestroy(() => {
    if (leavingPage) void shrinkPage(leavingPage.copy, leavingPage.keys);
  });

  // Desktop header hides on scroll-down, but stays put while a header-anchored
  // menu (Style/Tag/overflow ⋯) is open so its popover doesn't slide off-screen,
  // and while the page is folded down.
  let headerHidden = $derived(
    !controlsVisible &&
      !styleMenuOpen &&
      !tagMenuOpen &&
      !overflowMenuOpen &&
      !tocOpen &&
      !highlightsOpen &&
      !fold.view
  );

  // Leaving (Back, another piece) while the page is still flying off: the
  // reader chose to archive it, and the host is no longer there to.
  let archiving: { item: FeedDisplayItem; place: DeskPlace } | null = null;
  $effect(() => {
    if (stage.archiving) {
      untrack(() => (archiving ??= { item: readerItem, place: deskPlace(itemKey) }));
    }
  });
  function finishArchive() {
    if (!archiving) return;
    const { item, place } = archiving;
    archiving = null;
    setDone(item, true, { place, fly: false });
    deskStore.remove(item.key);
  }
  onDestroy(finishArchive);

  // Another piece in the same reader starts on its page: full on a phone, with
  // the header on desktop. Moving along the Desk leaves the lift as it was.
  $effect(() => {
    void itemKey;
    untrack(() => {
      finishArchive();
      if (desk.moving) return;
      void stage.close();
      controlsVisible = !mobileStore.isMobile;
    });
  });
  // Turning a page is reading on.
  let shownPage = 0;
  $effect(() => {
    const at = pagedPage;
    if (at === shownPage) return;
    shownPage = at;
    if (mobileStore.isMobile && paged && untrack(() => pagedRestoredForKey === itemKey)) {
      controlsVisible = false;
    }
  });

  // Down the small page's edge: where the highlights are, and what was on screen.
  let ticks = $state.raw<number[]>([]);
  let here = $state.raw<{ top: number; height: number } | null>(null);
  function measureMarks() {
    const el = overlayEl;
    ticks = [];
    here = null;
    if (!el || paged || el.scrollHeight < el.clientHeight * 1.5) return;
    const { scrollTop, scrollHeight } = el;
    const top = el.getBoundingClientRect().top;
    here = { top: scrollTop / scrollHeight, height: el.clientHeight / scrollHeight };
    ticks = articleHighlights.flatMap((h) => {
      const mark = marksOf(h.id)[0];
      return mark ? [(mark.getBoundingClientRect().top - top + scrollTop) / scrollHeight] : [];
    });
  }

  /** Change the type without losing the reader's place: Safari doesn't hold it. */
  async function keepPlace(apply: () => void) {
    const el = overlayEl;
    const top = el?.getBoundingClientRect().top ?? 0;
    const anchor = paged
      ? undefined
      : detectReaderParagraphs().find((p) => p.getBoundingClientRect().bottom > top + 4);
    if (!el || !anchor) return apply();
    const offset = () => anchor.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const before = offset();
    apply();
    await tick();
    const scale = el.getBoundingClientRect().height / el.clientHeight || 1;
    el.scrollTop += (offset() - before) / scale;
  }

  // The text can be swapped under the reader: saving a feed article replaces the
  // feed's excerpt with the page's full text. What they were reading stays put.
  $effect.pre(() => {
    void sanitizedContent;
    return untrack(holdPlaceInNewText);
  });

  let holdPlace: (() => void) | null = null;
  function holdPlaceInNewText() {
    const el = overlayEl;
    const body = readerBodyEl;
    const key = itemKey;
    if (!el || !body || paged || fold.view || restoredForKey !== key || el.scrollTop <= 0) return;
    // In the page's own pixels, whether or not it's drawn small.
    const inPage = (y: number) => {
      const view = el.getBoundingClientRect();
      return (y - view.top) / (view.height / el.clientHeight || 1);
    };
    const topOf = (p: Element) => inPage(p.getBoundingClientRect().top);
    const textOf = (p: Element) => p.textContent?.trim() ?? '';
    const before = detectReaderParagraphs();
    const was = before.map((p) => ({ text: textOf(p), top: topOf(p) }));
    const at = before.findIndex((p) => inPage(p.getBoundingClientRect().bottom) > 4);
    const end = inPage(body.getBoundingClientRect().bottom);

    if (at < 0 && end > 4) return;

    const holding = new AbortController();
    // Called once the new text is in and followed, or the jump would count as reading.
    holdPlace = () => {
      holdPlace = null;
      const now = detectReaderParagraphs();
      const texts = was.map((p) => p.text);
      const same = at < 0 ? null : sameParagraph(texts, at, now.map(textOf));
      if (at >= 0 && !same) return;
      let held = el.scrollTop;
      const hold = () => {
        // They've scrolled on since.
        if (Math.abs(el.scrollTop - held) > 1) return holding.abort();
        const moved = same
          ? topOf(now[same.to]) - was[same.from].top
          : inPage(body.getBoundingClientRect().bottom) - end; // past the text
        if (Math.abs(moved) < 1) return;
        // Someone who was reading has their place counted anew in the new text.
        if (paragraphTracking.readerMoved) el.scrollTop += moved;
        else paragraphTracking.jumpTo(el.scrollTop + moved);
        held = lastScrollY = el.scrollTop;
      };
      hold();
      // Pictures above it still arrive.
      body.addEventListener('load', hold, { capture: true, signal: holding.signal });
    };
    return () => {
      holdPlace = null;
      holding.abort();
    };
  }

  // Making room for another page, or getting it back, reflows the text.
  let laidAt: number | null = null;
  $effect.pre(() => {
    const width = grounded ? at.place.width : null;
    const moves = laidAt !== null && width !== null && width !== laidAt;
    laidAt = width;
    if (moves && untrack(() => !fold.view)) void untrack(() => keepPlace(() => {}));
  });

  let minutesLeft = $derived.by(() => {
    if (isFailedSaveBody(displayContent) || collection || showOriginalPdf) return '';
    if (railVisible && railProgress > 0.99) return 'Finished';
    return `${formatReadTime(readTimeMinutes * (1 - railProgress))} left`;
  });

  // As on the iPhone: a save says where it's filed, except from Feeds, where a piece,
  // saved or not, says which site it's from.
  let liftPlace = $derived.by((): LiftPlace => {
    const save = comeBackSave;
    if (!save || (onToggleSave && !onArchive)) {
      const site = siteOf(shownItem, subscriptionsStore.subscriptions);
      return {
        label: site?.customTitle || site?.title || itemHost || sourceLabel || 'More',
        icon: 'globe',
        image: site ? subscriptionIconUrl(site) : faviconUrl,
        detail: publishedAt ? formatRelativeDate(publishedAt).replace(/^just | ago$/, '') : '',
      };
    }
    return {
      label: collectedIn || 'Add to a collection',
      icon: 'folder',
      detail: minutesLeft,
    };
  });

  /** Done closes the reader; the host says so, with the way back (services/finish.ts). */
  function archiveHere() {
    archiving = null;
    onArchive?.();
  }
  /** From the stepped back page, the next piece on the Desk takes its place. A loose
   *  one was only looked into, from the list it goes back to. */
  async function archiveFromStage() {
    const next = loose && !deskStore.isUnpinned(deskCurrent) ? undefined : desk.next;
    if (next && (await desk.step(next))) return;
    // Null once it's done: they left for another piece, or closed the reader, on the way.
    if (!next || archiving) archiveHere();
  }

  // The one thing to do with a finished piece, at the strip's end and on the
  // ground: Done where the host has it, else Save.
  let liftAction = $derived.by((): LiftAction | undefined => {
    if (onArchive) {
      return isArchived
        ? { label: 'Put back in the Queue', icon: 'inbox-up', onclick: archiveHere }
        : { label: 'Done', icon: 'check', onclick: stage.archive };
    }
    if (onMarkRead || markedRead) {
      return {
        label: 'Done',
        icon: 'check',
        active: markedRead,
        disabled: markedRead,
        onclick: () => onMarkRead?.(),
      };
    }
    if (onToggleSave) {
      return {
        label: isSaved ? 'Saved' : 'Save',
        icon: isSaved ? 'inbox' : 'inbox-down',
        worded: true,
        active: isSaved,
        onclick: savePanel.toggle,
      };
    }
    return undefined;
  });

  let groundActions = $derived.by((): GroundAction[] => {
    const items: GroundAction[] = [];
    if (articleHighlights.length > 0) {
      items.push({
        label: 'Highlights',
        icon: 'highlighter',
        count: articleHighlights.length,
        onclick: toggleHighlights,
      });
    }
    items.push(
      { label: 'Appearance', glyph: 'Aa', onclick: () => stage.open('look') },
      { label: 'Share', icon: 'share-2', onclick: () => stage.open('share') }
    );
    if (liftAction) {
      const short = {
        'Put back in the Queue': 'Put back',
      };
      const { label } = liftAction;
      items.push({ ...liftAction, id: 'done', label: short[label as keyof typeof short] ?? label });
    }
    items.push({
      id: 'more',
      label: stage.level === 2 ? 'Less' : 'More',
      icon: 'more-horizontal',
      onclick: () => stage.settle(stage.level === 2 ? 1 : 2),
    });
    return items;
  });

  let groundRows = $derived.by((): GroundRow[] => {
    const rows: GroundRow[] = [];
    // Where the round button is something else, saving is a row.
    if (onToggleSave && (onArchive || onMarkRead || markedRead)) {
      rows.push({
        label: 'Saved',
        icon: 'inbox-down',
        on: isSaved,
        onclick: savePanel.toggle,
      });
    }
    rows.push({
      label: 'Tags',
      hint: itemTags.join(', ') || undefined,
      icon: 'tag',
      onclick: () => stage.open('tags'),
    });
    const save = comeBackSave;
    // Where Done isn't the round button.
    if (save && !onArchive) {
      const on = !shelfStore.isDone(save);
      rows.push({
        label: 'In your Queue',
        hint: "It's on your Shelf either way",
        icon: 'inbox',
        on,
        onclick: () => void shelfStore.setDone(save, on),
      });
    }
    if (canDesk) {
      if (canLie) {
        rows.push({
          label: 'Pin to your Desk',
          hint: 'Or the next thing you open takes its place',
          icon: 'pin',
          on: onDesk && !loose,
          onclick: toggleKept,
        });
      }
      if (deskHasOthers) {
        const others = deskStore.entries.filter((e) => e.key !== itemKey).length;
        rows.push({
          label: 'Switch to another piece',
          hint: others > 0 ? `${others} more on your Desk` : 'The last one you had open',
          icon: 'arrow-right',
          onclick: () => (deskSheetOpen = true),
        });
      }
    }
    if (canComeBack) {
      rows.push({
        id: 'come-back',
        label: resurfaceMenuLabel(comesBack, Date.now()),
        icon: 'clock',
        onclick: openComeBack,
      });
    }
    if (canWatch) {
      rows.push({
        label: 'Watch for updates',
        icon: 'bell',
        on: watching,
        disabled: watchSaving || !syncStore.isOnline,
        onclick: () => void toggleWatch(),
      });
    }
    if (hasToc) rows.push({ label: 'Contents', icon: 'list', onclick: toggleToc });
    if (liveSave) {
      const { rkey } = liveSave;
      rows.push({
        label: 'Edit details',
        icon: 'edit',
        onclick: () => savesStore.openEditor(rkey),
      });
    }
    if (itemUrl) {
      rows.push({ label: 'Open in browser', icon: 'external-link', onclick: handleOpenUrl });
    }
    if (workspaceItem) {
      const item = workspaceItem;
      rows.push({ label: 'Send to…', icon: 'send', onclick: () => offerToWorkspace(item) });
    }
    if (onRemove) {
      rows.push({
        id: 'delete',
        label: deleteConfirming ? 'Confirm delete?' : 'Delete',
        icon: 'trash',
        danger: true,
        onclick: handleDeleteClick,
      });
    }
    return rows;
  });

  const canShareSheet = typeof navigator !== 'undefined' && Boolean(navigator.share);
  async function openShareSheet() {
    try {
      await navigator.share({ title, url: itemUrl });
    } catch {
      // Put away without choosing, or refused by the browser: nothing to say.
    }
  }

  function asRow(item: ShareMenuItem): GroundRow {
    const { label, hint, icon, onclick, submenu } = item;
    return { label, hint, icon, onclick, submenu: submenu?.map(asRow) };
  }

  let shareRows = $derived.by((): GroundRow[] => {
    const rows: GroundRow[] = [];
    if (canShareSheet && /^https?:\/\//i.test(itemUrl)) {
      rows.push({ label: 'Share…', icon: 'share-2', onclick: () => void openShareSheet() });
    }
    rows.push({ label: 'Copy link', icon: 'link', onclick: handleCopyLink });
    rows.push(...askAgentMenuItems(askSubject).map(asRow));
    return rows;
  });

  let publicRows = $derived.by((): GroundRow[] => {
    const rows: GroundRow[] = [];
    if (canRecommend) {
      rows.push({
        label: 'Recommend',
        icon: 'thumbs-up',
        on: isRecommended,
        onclick: toggleRecommend,
      });
    }
    // Linkblog, Bluesky and the discussion page, as in the desktop Share menu.
    const places = shareItems.filter((i) =>
      ['share', 'bluesky', 'message-circle'].includes(i.icon)
    );
    rows.push(...places.map(asRow));
    if (discussionPageUrl) {
      rows.push({
        label: 'Copy discussion link',
        icon: 'link',
        onclick: handleCopyDiscussionLink,
      });
    }
    if (canSaveToIntegration) {
      rows.push(
        {
          label: 'Save to Semble',
          hint: PUBLIC_APP_HINTS.semble,
          icon: 'semble',
          onclick: saveToSemble,
        },
        {
          label: 'Save to Margin',
          hint: PUBLIC_APP_HINTS.margin,
          icon: 'margin',
          onclick: saveToMargin,
        },
        {
          label: 'Connect on Semble',
          hint: PUBLIC_APP_HINTS.connect,
          icon: 'link',
          onclick: connectOnSemble,
        }
      );
    }
    return rows;
  });

  onMount(() => {
    // For the collections on the ground and the strip.
    if (mobileStore.isMobile) void shelfStore.load();
  });

  let deleteConfirming = $state(false);
  let deleteTimer: ReturnType<typeof setTimeout> | undefined;

  function handleDeleteClick() {
    if (deleteConfirming) {
      clearTimeout(deleteTimer);
      deleteConfirming = false;
      deskStore.remove(itemKey);
      onRemove?.();
    } else {
      deleteConfirming = true;
      deleteTimer = setTimeout(() => {
        deleteConfirming = false;
      }, 3000);
    }
  }

  async function handleCopyDiscussionLink() {
    if (!discussionPageUrl) return;
    const toastId = toastStore.add('Copying link…');
    try {
      await navigator.clipboard.writeText(discussionPageUrl);
      toastStore.update(toastId, 'success', 'Discussion link copied');
    } catch {
      toastStore.update(toastId, 'error', 'Could not copy link');
    }
  }

  function handleOpenUrl() {
    const url = safeHref(itemUrl);
    if (url) window.open(url, '_blank', 'noopener');
  }

  // Copies the article's own URL. An item with no web copy (an emailed newsletter,
  // an uploaded PDF, a document whose url is only a relative path) falls back to
  // the Skyreader link, which is just the current location since the reader is
  // shallow-routed (see `useReaderStack`).
  async function handleCopyLink() {
    const toastId = toastStore.add('Copying link…');
    const link = /^https?:\/\//i.test(itemUrl) ? itemUrl : window.location.href;
    try {
      await navigator.clipboard.writeText(link);
      toastStore.update(toastId, 'success', 'Link copied');
    } catch {
      toastStore.update(toastId, 'error', 'Could not copy link');
    }
  }
</script>

{#snippet highlightsList()}
  <ReaderHighlights
    highlights={articleHighlights}
    onjump={showOriginalPdf ? undefined : goToHighlight}
    anchored={anchoredHighlightIds}
    onpost={highlightsHook.postPopoverHighlightToBluesky ? postHighlights : undefined}
    oncopy={copyHighlights}
    onimage={highlightsHook.downloadHighlightImage}
    onremove={highlightsHook.removeHighlightsWithUndo}
    isPublic={highlightsHook.isOnMargin}
    onpublic={highlightsHook.makeHighlightsPublic}
    onprivate={highlightsHook.makeHighlightsPrivate}
  />
{/snippet}

{#snippet comeBack()}
  <ComeBackLater
    at={comesBack?.at ?? null}
    onOpen={openComeBack}
    watch={canWatch
      ? {
          watching,
          // Watching is online-only (the store keeps no offline queue).
          disabled: !savedWatchesStore.loaded || watchSaving || !syncStore.isOnline,
          onToggle: toggleWatch,
        }
      : undefined}
  />
{/snippet}

<!-- Where it's filed, and the way to file it. -->
{#snippet collectButton(inBar: boolean)}
  <button
    type="button"
    class="collect"
    class:in-bar={inBar}
    class:filed={collectedIn}
    aria-haspopup="dialog"
    aria-expanded={Boolean(collectAnchorEl)}
    aria-label={collectedIn ? `In ${collectedIn}` : undefined}
    title={collectedIn ? `In ${collectedIn} (l)` : 'Add to a collection (l)'}
    onclick={(e) => toggleCollect(e.currentTarget)}
    {@attach (el) => {
      if (inBar) collectBarBtnEl = el as HTMLButtonElement;
      else collectBtnEl = el as HTMLButtonElement;
      return () => {
        if (inBar) collectBarBtnEl = undefined;
        else collectBtnEl = undefined;
      };
    }}
  >
    <Icon name={collectedIn ? 'folder' : 'folder-plus'} size={14} />
    <span>{collectedIn || 'Add to a collection'}</span>
  </button>
{/snippet}

{#snippet barTitle()}
  <!-- Takes over from the article's H1 once that scrolls away. Decorative:
           the heading itself is the accessible name for the article. -->
  <div class="reader-bar-title" class:visible={titleVisible} aria-hidden="true">
    <span class="reader-bar-title-text">{title}</span>
    {#if sourceLabel && !saysCollections}
      <span class="reader-bar-title-source">{sourceLabel}</span>
    {/if}
  </div>
{/snippet}

{#snippet foldTools(strip: boolean)}
  <FoldTools
    {fold}
    {strip}
    highlights={articleHighlights}
    sections={hasToc ? tocEntries.length : 0}
    isPublic={highlightsHook.isOnMargin}
    oncopy={copyHighlights}
    onpost={highlightsHook.postPopoverHighlightToBluesky ? postHighlights : undefined}
    onimage={highlightsHook.downloadHighlightImage}
    onpublic={highlightsHook.makeHighlightsPublic}
    onprivate={highlightsHook.makeHighlightsPrivate}
    onremove={removeFolded}
  />
{/snippet}
{#snippet foldBar()}{@render foldTools(false)}{/snippet}
{#snippet foldStrip()}{@render foldTools(true)}{/snippet}

{#if mobileStore.isMobile}
  <ReaderGround
    {stage}
    {title}
    source={sourceLabel}
    left={minutesLeft}
    save={comeBackSave}
    onSave={!isSaved ? onToggleSave : undefined}
    {itemKey}
    itemType={labelItemType}
    actions={groundActions}
    rows={groundRows}
    {shareRows}
    {publicRows}
    look={{ mode: viewMode, onmode: setViewMode, swipe: !showOriginalPdf, change: keepPlace }}
    {desk}
  />
{/if}

{#if grounded}
  <div
    class="reader-sheet page-on-ground"
    class:current={at.current}
    class:hidden-page={at.hidden}
    style={groundVars}
    bind:this={sheetEl}
  ></div>
{/if}

<div
  class="reader-overlay"
  class:grounded
  class:current={at.current}
  class:hidden-page={at.hidden}
  class:page-on-ground={grounded}
  class:magazine-mode={!!collection}
  class:paged
  class:posed={stage.posed}
  class:still={stage.dragging}
  class:flying={stage.flying}
  style={collection ? `${magazineVars};background:var(--mag-bg);color:var(--mag-fg)` : groundVars}
  style:--stage-top={stage.posed ? STAGE_TOP : undefined}
  class:arriving={desk.loading}
  class:covered={desk.over !== null}
  style:transform={desk.loading ? undefined : stage.transform}
  style:border-radius={stage.radius}
  inert={stage.level > 0}
  tabindex={grounded ? -1 : undefined}
  bind:this={overlayEl}
  onpointerdowncapture={at.enter}
  onfocusincapture={at.enter}
  onscroll={handleScroll}
>
  <!-- Reading progress, drawing two. A bare One-Blue hairline that stands in for
       the bar's own rail while that bar is off-screen, so progress is never lost
       mid-read. It pins to whichever edge the bar occupies: the top on desktop
       (clearing the notch), the bottom on mobile (clearing the home indicator). -->
  <div
    class="reading-progress"
    class:visible={railVisible && !fold.view}
    class:detached={headerHidden}
    class:bar-hidden={!controlsVisible}
    role="progressbar"
    aria-label="Reading progress"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={Math.round(railProgress * 100)}
  >
    <div class="reading-progress-fill" style:transform={`scaleX(${railProgress})`}></div>
  </div>

  <!-- Desktop: top bar — full-bleed, spanning the viewport rather than tracking
       the reading column, so it frames the page identically in scroll and paged
       mode (which use different content widths). -->
  <header
    class="reader-header desktop-only"
    class:hidden={headerHidden}
    class:movable={grounded && at.movable}
    onpointerdown={(e) => {
      const on = e.target as HTMLElement;
      if (
        grounded &&
        on.closest('.reader-header-bar') &&
        (on.closest('.reader-bar-fold') || !on.closest('button, a, input, [role]'))
      ) {
        at.grab(e);
      }
    }}
    bind:this={headerRef}
    bind:offsetHeight={headerHeight}
  >
    {#if short}
      <!-- The new desktop design: leaving, finding your way in it, and the one
           thing to do with it. The rest is in ⋯, and at the end of the piece. -->
      <div class="reader-header-bar">
        <div class="reader-actions-left">
          <button class="action-btn" onclick={onClose} aria-label="Back" title="Back (Escape)">
            <Icon name="arrow-left" size={16} />
          </button>
          {#if hasInside}
            <button
              class="action-btn"
              class:active={tocOpen || fold.view}
              aria-haspopup="dialog"
              aria-expanded={tocOpen}
              onclick={toggleInside}
              aria-label={insideLabel}
              title={fold.view ? 'Back to the text' : insideLabel}
            >
              <Icon name="list" size={16} />
            </button>
          {/if}
        </div>

        {#if folds}
          <button
            class="reader-bar-fold"
            onclick={foldPage}
            aria-label="Minimize"
            title={`Minimize${loose ? ', which pins it to your Desk' : ''} (-)`}
          >
            {@render barTitle()}
          </button>
        {:else}
          {@render barTitle()}
        {/if}
        {#if saysCollections && titleVisible}{@render collectButton(true)}{/if}

        <div class="reader-actions-right">
          {#if laysDown && canLie}
            {@const kept = onDesk && !loose}
            <button
              class="action-btn main-action desk-pin"
              class:active={kept}
              aria-pressed={kept}
              onclick={toggleKept}
              title={kept
                ? 'On your Desk until you take it off. Press to let it go. (p)'
                : 'Pin it to your Desk, or the next piece you open takes its place (p)'}
            >
              <Icon name="pin" size={16} />
              <span>{kept ? 'Pinned' : 'Pin'}</span>
            </button>
          {/if}
          {#if grounded}
            <button
              class="action-btn"
              class:active={full}
              aria-pressed={full}
              onclick={() => at.setFull(!full)}
              aria-label="Full screen"
              title={full ? 'Leave full screen (f)' : 'Full screen (f)'}
            >
              <Icon name={full ? 'minimize' : 'maximize'} size={16} />
            </button>
          {/if}
          {#if mainAction}
            <button
              class="action-btn main-action"
              class:active={mainAction.active}
              aria-pressed={mainAction.toggles ? mainAction.active : undefined}
              disabled={mainAction.disabled}
              onclick={mainAction.onclick}
              title={mainAction.title}
            >
              <Icon name={mainAction.icon} size={16} />
              <span>{mainAction.label}</span>
            </button>
          {/if}
          <div class="overflow-menu-wrapper" bind:this={overflowRef}>
            <button
              class="action-btn"
              class:active={overflowMenuOpen}
              aria-haspopup="menu"
              aria-expanded={overflowMenuOpen}
              onclick={() => (overflowMenuOpen = !overflowMenuOpen)}
              aria-label="More"
              title="Text, tags, sharing and more"
              bind:this={saveBtnEl}
            >
              <Icon name="more-horizontal" size={16} />
            </button>
          </div>
        </div>
      </div>
    {:else}
      <div class="reader-header-bar">
        <div class="reader-actions-left">
          <button class="action-btn" onclick={onClose} title="Back (Escape)">
            <Icon name="arrow-left" size={16} />
            <span class="action-label">Back</span>
          </button>
          {#if hasToc}
            <button
              class="action-btn"
              class:active={tocOpen || fold.view === 'contents'}
              aria-expanded={canFold ? undefined : tocOpen}
              aria-pressed={canFold ? fold.view === 'contents' : undefined}
              onclick={toggleToc}
              title="Contents (c)"
            >
              <Icon name="list" size={16} />
              <span class="action-label">Contents</span>
            </button>
          {/if}
          {#if articleHighlights.length > 0}
            <button
              class="action-btn"
              class:active={highlightsOpen || fold.view === 'highlights'}
              aria-haspopup={canFold ? undefined : 'dialog'}
              aria-expanded={canFold ? undefined : highlightsOpen}
              aria-pressed={canFold ? fold.view === 'highlights' : undefined}
              onclick={toggleHighlights}
              title="Highlights in this article (Shift+H)"
            >
              <Icon name="highlighter" size={16} />
              <span class="action-label">Highlights · {articleHighlights.length}</span>
            </button>
          {/if}
          {#if canDesk}
            <button
              class="action-btn"
              class:active={deskPanelOpen}
              aria-haspopup="dialog"
              aria-expanded={deskPanelOpen}
              onclick={() => {
                tocOpen = false;
                highlightsOpen = false;
                deskPanelOpen = !deskPanelOpen;
              }}
              title="Desk: what you're reading now (` for the last piece)"
            >
              <Icon name="layers" size={16} />
              <span class="action-label"
                >Desk{deskStore.entries.length > 0 ? ` · ${deskStore.entries.length}` : ''}</span
              >
            </button>
          {/if}
        </div>

        {@render barTitle()}

        <div class="reader-actions-right">
          <button
            class="action-btn"
            class:active={styleMenuOpen}
            aria-haspopup="dialog"
            aria-expanded={styleMenuOpen}
            onclick={() => (styleMenuOpen = !styleMenuOpen)}
            title="Font and text size"
            bind:this={styleBtnEl}
          >
            <Icon name="type" size={16} />
            <span class="action-label">Style</span>
            <span class="save-caret" aria-hidden="true"><Icon name="chevron-down" size={12} /></span
            >
          </button>

          <button
            class="action-btn"
            class:active={paged}
            onclick={() => setViewMode(viewMode === 'paged' ? 'scroll' : 'paged')}
            title={paged ? 'Switch to scroll view' : 'Switch to paged view'}
          >
            <Icon name={paged ? 'align-justify' : 'book-open'} size={16} />
            <span class="action-label">{paged ? 'Scroll' : 'Pages'}</span>
          </button>

          <span class="action-separator"></span>

          {#if showShareMenu}
            <button
              class="action-btn"
              class:active={sharedNow || shareMenuOpen}
              aria-haspopup="menu"
              aria-expanded={shareMenuOpen}
              onclick={() => (shareMenuOpen = !shareMenuOpen)}
              title="Share to your linkblog, Bluesky, or the discussion page"
              bind:this={shareBtnEl}
            >
              <Icon name="share" size={16} />
              <span class="action-label">{shareLabel}</span>
              <!-- More than one place to send it: the caret says it opens a menu. -->
              <span class="save-caret" aria-hidden="true"
                ><Icon name="chevron-down" size={12} /></span
              >
            </button>
          {/if}

          {#if canRecommend}
            <button
              class="action-btn"
              class:active={isRecommended}
              aria-pressed={isRecommended}
              onclick={toggleRecommend}
              title={isRecommended
                ? 'You recommended this publicly. Tap to take it back'
                : 'Recommend publicly. Anyone can see it'}
            >
              <Icon name="thumbs-up" size={16} />
              <span class="action-label">{isRecommended ? 'Recommended' : 'Recommend'}</span>
            </button>
          {/if}

          {#if onArchive}
            <button
              class="action-btn"
              onclick={() => onArchive()}
              title={isArchived ? 'Put back in the Queue (e)' : 'Done. It stays on your Shelf (e)'}
            >
              <Icon name={isArchived ? 'inbox-up' : 'check'} size={16} />
              <span class="action-label">{isArchived ? 'Put back' : 'Done'}</span>
            </button>
          {/if}

          {#if saveSplit}
            <div class="save-split">
              <button
                class="action-btn save-toggle"
                class:active={isSaved}
                aria-label="Save"
                aria-pressed={isSaved}
                onclick={savePanel.toggle}
                title={saveToggleTitle}
              >
                <Icon name={isSaved ? 'inbox' : 'inbox-down'} size={16} />
                <span class="action-label">{isSaved ? 'Saved' : 'Save'}</span>
              </button>
              {#if saveOpensPanel}
                <button
                  class="action-btn save-menu-btn"
                  class:active={isSaved}
                  aria-haspopup="dialog"
                  aria-expanded={savePanel.open}
                  aria-label={saveMenuTitle}
                  onclick={savePanel.press}
                  title={saveMenuTitle}
                  bind:this={saveBtnEl}
                >
                  <Icon name="chevron-down" size={14} />
                </button>
              {/if}
            </div>
          {:else if showSaveControl}
            <button
              class="action-btn"
              class:active={isSaved}
              aria-haspopup={saveOpensPanel ? 'dialog' : undefined}
              aria-expanded={saveOpensPanel ? savePanel.open : undefined}
              onclick={savePanel.press}
              title={saveTitle}
              bind:this={saveBtnEl}
            >
              <Icon name={isSaved ? 'inbox' : 'inbox-down'} size={16} />
              <span class="action-label">{isSaved ? 'Saved' : 'Save'}</span>
              <!-- More than a toggle: it opens the Queue box and collections. -->
              {#if saveOpensPanel}
                <span class="save-caret" aria-hidden="true"
                  ><Icon name="chevron-down" size={12} /></span
                >
              {/if}
            </button>
          {/if}

          {#if onMarkRead || markedRead}
            <button
              class="action-btn"
              class:active={markedRead}
              disabled={markedRead}
              onclick={onMarkRead}
              aria-pressed={markedRead}
              title="Done"
            >
              <Icon name="check" size={16} />
              <span class="action-label">Done</span>
            </button>
          {/if}

          <div class="overflow-menu-wrapper" bind:this={overflowRef}>
            <PopoverMenu items={overflowItems} bind:open={overflowMenuOpen} />
          </div>
        </div>
      </div>
    {/if}

    <!-- Contents: floats over the page under the bar's left end, where its
         button is. -->
    {#if tocOpen && short}
      <div class="reader-toc-panel reader-inside" role="dialog" aria-label={insideLabel}>
        {#if hasToc}
          <div class="inside-head">
            <h2>Contents</h2>
            {#if canFold}
              <button type="button" onclick={() => foldTo('contents')} title="Fold the page (c)"
                >Show only these</button
              >
            {/if}
          </div>
          <div class="inside-contents">
            <ReaderToc entries={tocEntries} current={tocCurrent} onselect={goToTocEntry} />
          </div>
        {/if}
        {#if articleHighlights.length > 0}
          <div class="inside-head">
            <h2>Highlights</h2>
            {#if canFold}
              <button
                type="button"
                onclick={() => foldTo('highlights')}
                title="Fold the page (Shift+H)">Show only these</button
              >
            {/if}
          </div>
          {@render highlightsList()}
        {/if}
      </div>
    {:else if tocOpen && !mobileStore.isMobile}
      <div class="reader-toc-panel">
        <ReaderToc entries={tocEntries} current={tocCurrent} onselect={goToTocEntry} />
      </div>
    {/if}

    {#if highlightsOpen && !mobileStore.isMobile}
      <div class="reader-toc-panel reader-highlights-panel" role="dialog" aria-label="Highlights">
        {@render highlightsList()}
      </div>
    {/if}

    {#if deskPanelOpen && canDesk && !mobileStore.isMobile}
      <div class="reader-toc-panel" class:at-end={short} role="dialog" aria-label="Desk">
        <ReaderDesk current={deskCurrent} showShortcut onswitch={switchDesk} />
      </div>
    {/if}

    <!-- Desktop only: the mobile menu below anchors to the bottom bar instead.
         Mounting both would register two document-level keydown handlers, and
         the number-key tag shortcuts would cancel each other out. Tag lives in
         the ⋯ menu now (plus the `t` shortcut), so the menu anchors there. -->
    {#if tagMenuOpen && !mobileStore.isMobile}
      <TagMenu
        {itemKey}
        itemType={labelItemType}
        anchorEl={overflowRef}
        onClose={() => (tagMenuOpen = false)}
      />
    {/if}

    <!-- The bar's bottom edge *is* the progress rail: a full-bleed track that
         fills One Blue as you move through the piece. One element does the job
         of the divider and the progress bar, so the bar reads as a definite
         edge instead of fading into the page. -->
    <div class="reader-rail" aria-hidden="true">
      <div
        class="reader-rail-fill"
        class:off={fold.view}
        style:transform={`scaleX(${railProgress})`}
      ></div>
    </div>
  </header>

  {#if styleMenuOpen && !mobileStore.isMobile}
    <StyleMenu anchorEl={styleBtnEl} onClose={() => (styleMenuOpen = false)} />
  {/if}

  {#if overflowMenuOpen && short}
    <ShareMenu
      label="More"
      items={menuItems}
      anchorEl={saveBtnEl}
      alignEnd
      keepKeys
      onClose={() => (overflowMenuOpen = false)}
    >
      {#snippet header()}<StyleOptions variant="short" />{/snippet}
    </ShareMenu>
  {/if}

  {#if shareMenuOpen && showShareMenu && !mobileStore.isMobile}
    <ShareMenu
      items={shareItems}
      anchorEl={shareBtnEl}
      keepKeys={short}
      onClose={() => (shareMenuOpen = false)}
    />
  {/if}

  {#if collectAnchorEl && canCollect}
    <QuickCollect
      save={comeBackSave}
      onSave={!isSaved ? onToggleSave : undefined}
      {landingKey}
      anchorEl={collectAnchorEl}
      onClose={() => (collectAnchorEl = undefined)}
    />
  {/if}

  {#if savePanel.open && !mobileStore.isMobile}
    <SaveToLibraryPanel
      save={shelfSave}
      {landingKey}
      anchorEl={saveAnchorEl ?? saveBtnEl}
      onUnsave={onToggleSave ? savePanel.unsave : undefined}
      onClose={savePanel.close}
    />
  {/if}

  <div class="reader-container" class:paged class:with-margin={!paged && !collection}>
    {#if mobileStore.isMobile}
      {#if canDesk}
        <BottomSheet open={deskSheetOpen} onclose={() => (deskSheetOpen = false)} title="Desk">
          <ReaderDesk current={deskCurrent} showTitle={false} onswitch={switchDesk} />
        </BottomSheet>
      {/if}
      <BottomSheet
        open={highlightsSheetOpen}
        onclose={() => (highlightsSheetOpen = false)}
        title="Highlights"
      >
        {@render highlightsList()}
      </BottomSheet>
      <BottomSheet open={tocSheetOpen} onclose={() => (tocSheetOpen = false)} title="Contents">
        <ReaderToc entries={tocEntries} current={tocCurrent} onselect={goToTocEntry} />
      </BottomSheet>
    {/if}

    {#if linkInterception.menuState}
      {#key linkInterception.menuState.url + linkInterception.menuState.anchorRect.top}
        <LinkContextMenu
          url={linkInterception.menuState.url}
          linkText={linkInterception.menuState.linkText}
          anchorRect={linkInterception.menuState.anchorRect}
          connectFrom={sembleSource()}
          savedFrom={sembleSource()}
          onOpenBeside={desk.enabled && !page.state.searchOpen ? desk.openLink : undefined}
          onAddToDesk={desk.fly}
          deskAfter={canDesk ? deskCurrent : undefined}
          room={grounded
            ? { top: at.place.top, right: at.place.notesEnd ?? at.place.left + at.place.width }
            : undefined}
          onClose={linkInterception.closeMenu}
        />
      {/key}
    {/if}

    <!-- The article header + body, shared verbatim between scroll and paged modes
         (same DOM element, so `readerBodyEl` + hooks bind identically either way). -->
    <!-- On a phone, the way out before the page has lifted. It lies on the page and
         scrolls off with it, and isn't on the small page or a Desk card. Hidden
         from screen readers: ReaderLift's is always there. -->
    {#snippet pageBack()}
      {#if mobileStore.isMobile}
        <button
          type="button"
          class="page-back"
          class:away={lifted || stage.posed || desk.over}
          tabindex="-1"
          aria-hidden="true"
          onclick={onClose}
        >
          <Icon name="chevron-left" size={20} />
          Back
        </button>
      {/if}
    {/snippet}
    {#snippet articleContent()}
      <div class="reader-article-header" bind:this={articleHeaderEl}>
        {@render pageBack()}
        <h1 class="reader-title">{title}</h1>
        {@render metaLine({
          faviconUrl,
          sub,
          authorLabel,
          publishedAt,
          minutes: isFailedSaveBody(displayContent) ? null : readTimeMinutes,
          followable: followableSave,
          collects: saysCollections,
        })}
        {#if rereading}
          <p class="reader-reading">
            {readingLine(rereading)} ·
            <button type="button" class="reader-reading-toggle" onclick={toggleEarlier}
              >{hideEarlier ? 'Show earlier marks' : 'Hide earlier marks'}</button
            >
          </p>
        {/if}
        {#if resumeLabel}
          <p class="reader-reading">
            Starting from the top ·
            <button type="button" class="reader-reading-toggle" onclick={resumeEarlierPlace}
              >{resumeLabel}</button
            >
          </p>
        {/if}
        {#if savedFrom}
          {@render fromLine(savedFrom.url, savedFrom.label)}
        {/if}
        {#if readerItem.type === 'saved'}
          <OtherVersions save={readerItem.item} place="header" />
        {/if}
        {#if originalPdfSrc}{@render pdfViewToggle()}{/if}
        {#if epubPicturesNote}
          <p class="reader-epub-note">{epubPicturesNote}</p>
        {/if}
        {@render tagRow(itemTags)}
      </div>

      <div class="reader-body-wrapper" class:folded={fold.view} bind:this={foldAwayEl}>
        {#if collection}
          <!-- Rendered outside .reader-body so its prose globals (p/ol/li/
               blockquote margins) don't bleed into the edition's own card
               layout. -->
          <div class="reader-collection-host">
            <CollectionMagazine
              {collection}
              title={collectionTitle}
              onSavePiece={saveCollectionPiece}
              isPieceSaved={isCollectionPieceSaved}
              pagedController={() => pagedController}
            />
          </div>
        {:else}
          <div
            class="reader-body marginalia-ink"
            bind:this={readerBodyEl}
            style:--video-pin-top={headerHidden ? '0px' : `${headerHeight}px`}
            use:bskyEmbed
            use:mathRender
            use:videoTranscript={{ pin: !paged, follow: !paged && !fold.view }}
            use:imageLightbox
            use:noteMarkers
          >
            {@html sanitizedContent}
          </div>
          {#if !paged}
            {@render marginalia()}
          {/if}
        {/if}
      </div>
      {#if fold.shown}
        <ReaderFold
          {fold}
          text={readerBodyEl}
          version={highlightsHook.marksVersion}
          highlights={articleHighlights}
          found={anchoredHighlightIds}
          {marksOf}
          toc={textToc}
          quoteOf={foldedQuote}
          isPublic={highlightsHook.isOnMargin}
          datedFor={earlierWhen}
          beside={!mobileStore.isMobile && marginaliaLayout === 'margin'}
          ground={noteRoom}
          tools={mobileStore.isMobile ? undefined : foldBar}
          toolsTop={headerHeight}
          onSaveNote={highlightsHook.saveNote}
          onRemove={(id) => removeFolded([id])}
          onPublish={highlightsHook.publishToMargin}
          onUnpublish={highlightsHook.unpublishFromMargin}
          onTextClick={linkInterception.click}
        />
      {/if}

      {#if latestCapture && !isFailedSaveBody(displayContent)}
        <p class="reader-capture" title="Fingerprint (SHA-256): {latestCapture.sha256}">
          {captureLine(latestCapture)}
          {#if captures.length > 1}
            {captures.length} captures kept.
          {/if}
        </p>
      {/if}

      {#if shared || ((onMarkRead || markedRead) && !short)}
        <div class="reader-shared">
          {#if shared}
            <p>
              {#if shared.readCount > 0}{haveReadIt(shared.readCount, shared.name)}.{:else}Nobody
                has read it in “{shared.name}” yet.{/if}
              {#if shared.counts && !shared.done}
                Done adds one to the count. It doesn’t say who.
              {/if}
            </p>
          {/if}
          <div class="reader-shared-buttons">
            {#if (onMarkRead || markedRead) && !short}
              {#if markedRead}
                <span class="reader-shared-done"><Icon name="check" size={16} /> Done</span>
              {:else}
                <button class="btn btn-primary" onclick={onMarkRead}>Done</button>
              {/if}
            {/if}
            {#if shared?.next}
              <button class="btn btn-secondary" onclick={shared.next.onclick}>
                Next: {shared.next.title}
              </button>
            {/if}
          </div>
        </div>
      {/if}

      {#if readerItem.type === 'saved'}
        <OtherVersions save={readerItem.item} place="end" />
      {/if}

      <!-- The afterword: links in this article, connect, discussion, as
           tiles. Part of the shared content so it sits at the end in scroll
           mode and flows onto the final page(s) when paged. -->
      <ReaderDiscussion {readerItem} eager>
        {#snippet before()}
          {#if short}
            <ReaderEnd
              main={mainAction}
              onshare={showShareMenu ? () => (shareMenuOpen = !shareMenuOpen) : undefined}
              shareOpen={shareMenuOpen}
              bind:shareEl={shareBtnEl}
              recommend={canRecommend ? { on: isRecommended, onclick: toggleRecommend } : undefined}
            >
              {#if canComeBack}{@render comeBack()}{/if}
            </ReaderEnd>
          {:else if mobileStore.isMobile && (onArchive ? !isArchived : onToggleSave && !onMarkRead && !markedRead)}
            <ReaderEnd main={liftAction}>
              {#if canComeBack}{@render comeBack()}{/if}
            </ReaderEnd>
          {:else if canComeBack}
            {@render comeBack()}
          {/if}
          {#if rereading && tallies.length > 1}
            <ThenAndNow {tallies} markedAgain={rereading.markedAgain.size} />
          {/if}
          <SavedFromHere
            url={sembleSource().url}
            title={sembleSource().title}
            html={collection || epubSave || isFailedSaveBody(displayContent)
              ? ''
              : sanitizedContent}
          />
        {/snippet}
      </ReaderDiscussion>
    {/snippet}

    <!-- Paged, it hangs over the page window rather than the column flow, so the
         rails sit beside the spread and follow the page in view. -->
    {#snippet marginalia()}
      <Marginalia
        highlights={highlightsHook}
        community={communityHighlightsHook}
        contentEl={() => readerBodyEl}
        itemKey={() => itemKey}
        layout={marginaliaLayout}
        {communityEnabled}
        datedFor={earlierWhen}
        ground={noteRoom}
        pager={paged ? () => pagedController : undefined}
      />
    {/snippet}

    {#if showOriginalPdf && originalPdfSrc}
      <!-- The original pages. The text body (and every hook bound to it)
           unmounts here and re-attaches on return; the pages draw the same
           highlights themselves, and hand selections and taps to the highlights
           hook so its popover and writes serve both views. -->
      <article class="reader-article">
        <div class="reader-article-header" bind:this={articleHeaderEl}>
          {@render pageBack()}
          <h1 class="reader-title">{title}</h1>
          {#if readerItem.type === 'saved'}
            <OtherVersions save={readerItem.item} place="header" />
          {/if}
          {#if saysCollections}
            <div class="reader-meta">{@render collectButton(false)}</div>
          {/if}
          {@render pdfViewToggle()}
        </div>
        {#key originalPdfSrc}
          <PdfViewer
            bind:this={pdfViewer}
            onoutline={(entries) => (pdfOutline = entries)}
            src={originalPdfSrc}
            fallbackHref={originalPdfHref ?? undefined}
            bottomInset={!mobileStore.isMobile ? 0 : controlsVisible ? STRIP_INSET : PROGRESS_INSET}
            highlights={itemLabelsStore.getHighlights(itemKey)}
            onselect={highlightsHook.offerSelection}
            oncommit={highlightsHook.addHighlight}
            onhighlight={highlightsHook.openHighlight}
            zoomKey={pdfSave?.rkey}
            place={pdfSave ? itemLabelsStore.getPdfPlace(pdfSave.uri) : null}
            onplace={(place) => {
              if (pdfSave) void itemLabelsStore.setPdfPlace(pdfSave.uri, 'saved', place);
            }}
          />
        {/key}
        {#if readerItem.type === 'saved'}
          <OtherVersions save={readerItem.item} place="end" />
        {/if}
      </article>
    {:else if paged}
      <!-- Kindle-style paged reading. -->
      <PagedView
        overlay={collection ? undefined : marginalia}
        bind:sideRoom={pagedSideRoom}
        concealed={pagedRestorePending}
        bottomInset={mobileStore.isMobile ? PROGRESS_INSET : 0}
        navLift={mobileStore.isMobile && controlsVisible ? STRIP_INSET - PROGRESS_INSET : 0}
        deps={() => [sanitizedContent, preferences.articleFont, preferences.articleFontSize]}
        bind:currentPage={pagedPage}
        bind:totalPages={pagedTotal}
        oncontroller={(c) => (pagedController = c)}
        onpagechange={(page) => handlePagedPageChange(page)}
      >
        {@render articleContent()}
      </PagedView>
    {:else}
      <article class="reader-article" class:folded={fold.view}>
        {@render articleContent()}
      </article>
    {/if}
  </div>
</div>

{#snippet metaLine(of: {
  faviconUrl: string;
  sub: Subscription | undefined;
  authorLabel: string;
  publishedAt: string;
  minutes: number | null;
  followable: SavedItem | null;
  /** On a card. */
  still?: boolean;
  collects?: boolean;
})}
  {@const feed = of.sub?.customTitle || of.sub?.title}
  <div class="reader-meta">
    {#if of.faviconUrl}
      <img src={of.faviconUrl} alt="" class="reader-favicon" />
    {/if}
    {#if feed}
      <a href="/feeds?feed={of.sub?.id}" class="reader-feed">{feed}</a>
    {/if}
    {#if of.authorLabel}
      <span class="reader-author">{of.authorLabel}</span>
    {/if}
    <span class="reader-date">{formatRelativeDate(of.publishedAt)}</span>
    {#if of.minutes !== null}
      <span class="reader-read-time">
        <Icon name="clock" size={12} />
        {formatReadTime(of.minutes)} read
      </span>
    {/if}
    {#if of.followable}
      <FollowSource
        url={of.followable.url}
        siteName={domainFromUrl(of.followable.url) ?? ''}
        still={of.still}
        authorName={of.followable.author ?? ''}
      />
    {/if}
    {#if of.collects}{@render collectButton(false)}{/if}
  </div>
{/snippet}

{#snippet pdfViewToggle()}
  <div class="reader-pdf-toggle" role="group" aria-label="Show this PDF as">
    <button
      type="button"
      class:active={!showOriginalPdf}
      aria-pressed={!showOriginalPdf}
      onclick={() => setPdfView('text')}
      title="Reflowed text, for reading">Text</button
    >
    <button
      type="button"
      class:active={showOriginalPdf}
      aria-pressed={showOriginalPdf}
      onclick={() => setPdfView('original')}
      title="The pages as printed">Original</button
    >
  </div>
{/snippet}

{#snippet fromLine(url: string, label: string)}
  <p class="reader-saved-from">
    From <a href={url} target="_blank" rel="noopener noreferrer" onclick={openSavedFrom}>{label}</a>
  </p>
{/snippet}

{#snippet tagRow(tags: string[])}
  {#if tags.length > 0}
    <div class="reader-tags">
      {#each tags as tag}
        <span class="reader-tag-chip">{tag}</span>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- A Desk card's page. It's here for the page's own styles, so the two can't differ. -->
{#snippet leafPage(leaf: Leaf, entry: DeskEntry)}
  <!-- In Pages, as PagedView's. -->
  <div class="reader-container" style:padding-top={articlesPaged ? '0.5rem' : undefined}>
    {#if leaf.fromTop}
      <div class="reader-article-header">
        {#if typeof leaf.header === 'string'}
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- a copy of the header below -->
          {@html leaf.header}
        {:else}
          {@const { item, minutes } = leaf.header}
          {@const itemSub = subOf(item)}
          {@const of = normalizeDisplayItem(item, itemSub)}
          <h1 class="reader-title">{of.title}</h1>
          {@render metaLine({
            faviconUrl: of.faviconUrl,
            sub: itemSub,
            authorLabel:
              item.type === 'document' ? `by ${entry.source}` : getAuthorLabel(item, null),
            publishedAt: of.publishedAt,
            minutes,
            followable: item.type === 'saved' && isFollowableSave(item.item) ? item.item : null,
            still: true,
          })}
          {#if item.type === 'saved' && item.item.savedFromUrl}
            {@render fromLine(item.item.savedFromUrl, savedFromLabel(item.item))}
          {/if}
          {#if item.type === 'saved'}
            <OtherVersions save={item.item} place="header" />
            {#if originalPdfOf(item.item)}{@render pdfViewToggle()}{/if}
          {/if}
          {@render tagRow(itemLabelsStore.getTagsForItem(item.key))}
        {/if}
      </div>
    {/if}
    <div class="reader-body marginalia-ink" use:mathRender>
      <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized in deskPageText -->
      {@html leaf.html}
    </div>
  </div>
{/snippet}

{#if mobileStore.isMobile}
  <ReaderLift
    {stage}
    {lifted}
    tools={fold.view ? foldStrip : undefined}
    place={liftPlace}
    highlights={articleHighlights.length}
    onHighlights={toggleHighlights}
    action={liftAction}
    onBack={() => (fold.view ? fold.unfold() : onClose())}
    onLift={() => (controlsVisible = true)}
    progress={railProgress}
    progressVisible={railVisible && !fold.view}
    eased={paged}
    {ticks}
    {here}
    {desk}
  />
  <DeskCards
    {stage}
    {desk}
    {lifted}
    paged={articlesPaged}
    page={leafPage}
    pinned={onDesk && !loose}
    onpin={canLie ? toggleKept : undefined}
  />
  <div
    class="screen-edge"
    class:ground={lifted || stage.posed}
    style={collection ? magazineVars : undefined}
    aria-hidden="true"
  ></div>
{/if}

<!-- On the original PDF's pages there's no margin or gloss to write a note in,
     so without `onNote` the popover opens its own note editor. -->
{#if highlightsHook.popoverState}
  <HighlightPopover
    mode={highlightsHook.popoverState.mode}
    anchorRect={highlightsHook.popoverState.anchorRect}
    getAnchorRect={highlightsHook.popoverAnchorRect}
    onHighlight={highlightsHook.createHighlightFromPopover}
    onHighlightToMargin={highlightsHook.createHighlightFromPopoverToMargin}
    onRemove={highlightsHook.removePopoverHighlightWithUndo}
    onSaveToMargin={highlightsHook.savePopoverHighlightToMargin}
    onPostToBluesky={highlightsHook.postPopoverHighlightToBluesky}
    onDownloadImage={highlightsHook.downloadPopoverHighlightImage}
    onConnectOnSemble={highlightsHook.connectPopoverOnSemble}
    onSendTo={workspaceItem
      ? () => highlightsHook.sendPopoverPassageToWorkspace(workspaceItem!)
      : undefined}
    onSaveNote={highlightsHook.saveNoteFromPopover}
    onNote={showOriginalPdf ? undefined : highlightsHook.noteFromPopover}
    onQuoteToShare={composerOpenHere ? quoteSelectionToShare : undefined}
    existingNote={highlightsHook.popoverHighlightNote}
    marginSaved={highlightsHook.popoverHighlightSavedToMargin}
    selectionUnit={highlightsHook.selectionUnit}
    onSelectionUnit={highlightsHook.setSelectionUnit}
    {alsoHighlightedBy}
    {fromReading}
    onClose={highlightsHook.closePopover}
  />
{/if}

{#if highlightsHook.touchSelectionLive}
  <TouchSelectionBar
    unit={highlightsHook.selectionUnit}
    onUnit={highlightsHook.setTouchSelectionUnit}
    onHighlight={highlightsHook.highlightTouchSelection}
    onPress={highlightsHook.holdTouchSelection}
    onRelease={highlightsHook.releaseTouchSelection}
  />
{/if}

{#if highlightsHook.selectedHighlightId}
  <HighlightHandles
    highlightId={highlightsHook.selectedHighlightId}
    contentEl={() => readerBodyEl}
    onAdjust={(range) =>
      highlightsHook.adjustHighlightRange(highlightsHook.selectedHighlightId!, range)}
  />
{/if}

{#if communityHighlightsHook.popoverState}
  <CommunityHighlightPopover
    group={communityHighlightsHook.popoverState.group}
    anchorRect={communityHighlightsHook.popoverState.anchorRect}
    getAnchorRect={communityHighlightsHook.popoverAnchorRect}
    {itemUrl}
    capped={communityHighlightsHook.capped}
    onClose={communityHighlightsHook.closePopover}
  />
{/if}

<style>
  .reader-overlay {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 100;
    background: var(--color-bg, #ffffff);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  /* On the ground (the new desktop design). The scroller is as wide as the
     window, so it scrolls from anywhere on the ground and the notes beside the
     page go with it; the page itself is a sheet that stays put behind the text.
     Two pages have a side of the window each. See ReaderPages. */
  .reader-sheet {
    position: fixed;
    top: var(--ground-top);
    bottom: 16px;
    left: var(--page-left);
    z-index: 62;
    width: var(--page-width);
    border-radius: 18px;
    background: var(--color-bg);
    box-shadow: var(--shadow-ground);
  }

  .reader-overlay.grounded {
    outline: none;
    inset: var(--ground-top) var(--page-to) 16px var(--page-from);
    z-index: 62;
    background: none;
  }

  /* What's opened from one of two pages may lie over the other. */
  .reader-sheet.current,
  .reader-overlay.grounded.current {
    z-index: 63;
  }

  .hidden-page {
    visibility: hidden;
  }

  /* The keys act on the other page. */
  .grounded:not(.current) .reader-header-bar {
    opacity: 0.5;
  }

  .reader-overlay.grounded .reader-container.with-margin {
    box-sizing: border-box;
    width: var(--page-width);
    max-width: none;
    margin-left: calc(var(--page-left) - var(--page-from));
    padding: 0.5rem var(--page-pad) 4rem;
  }

  .grounded .reader-header {
    width: var(--page-width);
    margin-left: calc(var(--page-left) - var(--page-from));
    border-radius: 18px 18px 0 0;
  }

  .grounded .reader-header-bar {
    padding: 0.5rem 0.75rem;
  }

  .reader-header.movable .reader-header-bar {
    cursor: grab;
    user-select: none;
  }

  .grounded :is(.reader-actions-left, .reader-actions-right) {
    gap: 0.125rem;
  }

  .grounded :is(.action-label, .action-separator) {
    display: none;
  }

  .grounded .reading-progress {
    top: var(--ground-top);
    right: auto;
    left: calc(var(--page-left) + 18px);
    width: calc(var(--page-width) - 36px);
  }

  /* Off its place on a phone (useReaderStage). Styled only while it is: the
     page mustn't change under a finger that's scrolling it. */
  .reader-overlay.posed {
    transition:
      transform 0.4s cubic-bezier(0.2, 0.8, 0.3, 1),
      border-radius 0.4s cubic-bezier(0.2, 0.8, 0.3, 1);
    box-shadow: 0 8px 30px rgba(0, 0, 0, 0.24);
    will-change: transform;
  }

  .reader-overlay.posed.flying {
    transition: transform 0.31s ease-in;
  }

  /* Another piece on the Desk, under its own card until it's at its place: in
     full size, so that finding the place measures it as it's read. */
  .reader-overlay.arriving {
    opacity: 0;
  }

  /* It takes the card's place at once, before the card lifts off it. */
  .reader-overlay.covered.posed,
  .reader-overlay.posed.still {
    transition: none;
  }

  .reader-overlay.posed .reading-progress {
    visibility: hidden;
  }

  @media (prefers-reduced-motion: reduce) {
    .reader-overlay.posed,
    .reader-overlay.posed.flying {
      transition: none;
    }
  }

  /* Paged mode: the overlay no longer scrolls — it's a flex column (header on top,
     the paged column filling the rest). The container drops its 800px cap so the
     paginator can use its own wider band and take the full remaining height. */
  .reader-overlay.paged {
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .reader-container.paged {
    flex: 1;
    min-height: 0;
    max-width: none;
    width: 100%;
    padding: 0;
    display: flex;
    flex-direction: column;
  }

  .reader-container.paged :global(.paged-root) {
    flex: 1 1 0;
    min-height: 0;
    height: auto;
  }

  /* Edition view: the chrome takes the publication's own palette (not the app's
     default) so it belongs to the magazine rather than cutting across it — and
     stays opaque, since a pinned bar must occlude the article moving beneath it
     rather than let text bleed through. Declared as variables so the mobile bar,
     which lives in its own component, repaints from the same source. */
  .reader-overlay.magazine-mode {
    --reader-chrome-bg: var(--mag-bg);
    --reader-chrome-fg: color-mix(in srgb, var(--mag-fg) 78%, var(--mag-bg));
    --reader-chrome-accent: var(--mag-accent);
    --reader-rail-track: color-mix(in srgb, var(--mag-fg) 18%, transparent);
    --reader-rail-fill: var(--mag-accent);
  }

  .reader-overlay.magazine-mode .reader-header {
    background: var(--reader-chrome-bg);
  }

  .reader-overlay.magazine-mode .reader-rail {
    background: var(--reader-rail-track);
  }

  .reader-overlay.magazine-mode .reader-rail-fill {
    background: var(--reader-rail-fill);
  }

  .reader-overlay.magazine-mode .reader-bar-title-text {
    color: var(--mag-fg);
  }

  /* Tinted from the edition's own foreground toward its background (not toward
     transparent, and never gray) so it stays legible on any publication palette. */
  .reader-overlay.magazine-mode .reader-bar-title-source {
    color: color-mix(in srgb, var(--mag-fg) 78%, var(--mag-bg));
  }

  /* Detached progress hairline. Fixed above the sticky header (z 10) but below
     RefreshProgressBar (z 500) so the refresh bar wins on the rare overlap.
     Flat-by-default: transparent track, One Blue fill, no shadow — no track
     here, so it reads as progress rather than as a stray divider.

     It only ever draws while the bar that owns the rail is off-screen; otherwise
     two lines would show the same value. Desktop watches the top bar, mobile the
     bottom one. */
  .reading-progress {
    position: fixed;
    top: env(safe-area-inset-top, 0px);
    left: 0;
    right: 0;
    height: 2px;
    z-index: 200;
    background: transparent;
    overflow: hidden;
    opacity: 0;
    transition: opacity 0.25s ease;
    pointer-events: none;
  }

  @media (--shell-framed) {
    .reading-progress.visible.detached {
      opacity: 1;
    }
  }

  .reading-progress-fill {
    height: 2px;
    background: var(--reader-rail-fill, var(--color-primary, #0066cc));
    transform-origin: left;
    /* No transition — scroll drives the fill frame-by-frame for smooth motion. */
    will-change: transform;
  }

  @media (--shell-mobile) {
    /* Pinned to the bottom, above the home indicator: it stands in for the
       mobile bar's top rail, so it belongs at that bar's edge. Opaque, and
       carrying the inset as padding rather than as an offset, so like the bar
       it replaces it occludes the article moving beneath it instead of leaving
       a sliver of text visible under the home indicator. */
    .reading-progress {
      top: auto;
      bottom: 0;
      height: auto;
      padding-bottom: env(safe-area-inset-bottom, 0px);
      background: var(--reader-chrome-bg, var(--color-bg, #fff));
    }

    .reading-progress.visible.bar-hidden {
      opacity: 1;
    }
  }

  /* What the overlay needs `.screen-edge` (app.css) for: Safari keeps its last
     colour when the element at the edge fills the screen, and after a lift that
     was the ground's. Over the page's own, which comes later when the reader is
     opened from search. */
  .screen-edge {
    z-index: 100;
    background-color: var(--mag-bg, var(--color-bg, #fff));
  }

  .screen-edge.ground {
    background-color: var(--ground);
  }

  @media (prefers-reduced-motion: reduce) {
    .reading-progress {
      transition: none;
    }
  }

  /* The overlay is an opaque full-screen layer that covers the sidebar, so the
     reading column centers in the whole viewport — its inner bands all use
     `max-width: 800px; margin: 0 auto`. (Don't pad past the sidebar width here:
     the sidebar isn't visible in reading mode, so that just shifts the column
     off-center to the right.) */

  /* Same 800px band and 1rem inset as the feed body (.feed-page-body + the
     card's `padding: 0 1rem`). */
  .reader-container {
    max-width: 800px;
    margin: 0 auto;
    padding: 0 1rem 4rem;
  }

  /* Desktop scroll reading keeps a margin to write in. Wide screens have one
     on both sides of the centered column; below ~1280px the column slides left
     (never past a 1.5rem inset) so the right margin keeps the ~15rem a note
     needs. The two formulas meet at the width where centering already leaves
     that much room, so resizing through it never jumps. */
  @media (--shell-framed) {
    .reader-container.with-margin {
      margin-left: clamp(1.5rem, calc(100vw - 800px - 15rem), calc(50vw - 400px));
      margin-right: auto;
      max-width: min(800px, calc(100vw - 15rem - 1.5rem));
    }
  }

  /* A flat, solid bar pinned to the top of the overlay, full-bleed edge to edge.
     It deliberately does *not* track the reading column: scroll mode centers an
     800px article and paged mode a 1200px spread, so a column-width bar lands in
     the wrong place in one of them. Framing the viewport is the one geometry
     that's right in both. Flat-by-default: no blur, no shadow — the rail at the
     bottom is the only edge it needs. */
  .reader-header {
    position: sticky;
    top: 0;
    z-index: 10;
    /* Column flex so the bar and the rail stack vertically and each stretches
       to the full width. (The .desktop-only class also sets
       display:flex; this makes the direction explicit — without it the bar
       becomes a shrink-wrapped row item and its space-between collapses.) */
    display: flex;
    flex-direction: column;
    background: var(--color-bg, #ffffff);
    margin-bottom: 0.5rem;
    /* Hide on scroll-down / reveal on scroll-up — matches the mobile bottom
       bar's motion. The header is position:sticky overlaying content, so
       translating it off-screen reclaims vertical space without reflow. */
    transition: transform 0.25s ease;
  }

  .reader-header.hidden {
    /* A little further than itself: on a part of a pixel its edge would still show. */
    transform: translateY(calc(-100% - 2px));
  }

  /* The rail: the bar's bottom edge and its reading-progress indicator, one
     element. The track is a solid 2px in Divider so the edge is unmistakable at
     any scroll position (this replaces the old fade-in hairline), and the fill
     is One Blue driven by the same 0–1 value in both scroll and paged mode. */
  .reader-rail {
    position: relative;
    flex-shrink: 0;
    height: 2px;
    overflow: hidden;
    background: var(--color-border);
  }

  .reader-rail-fill {
    height: 100%;
    background: var(--color-primary, #0066cc);
    transform-origin: left;
    /* No transition in scroll mode — scroll drives it frame-by-frame. Paged mode
       jumps a whole page at a time, so it gets an eased settle below. */
    will-change: transform;
  }

  /* The page is folded down: how far through the text says nothing here. */
  .reader-rail-fill.off {
    opacity: 0;
  }

  .reader-overlay.paged .reader-rail-fill {
    transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
  }

  @media (prefers-reduced-motion: reduce) {
    .reader-header {
      transition: none;
    }

    .reader-overlay.paged .reader-rail-fill {
      transition: none;
    }
  }

  .reader-header-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 1rem;
    width: 100%;
    /* Full-bleed: inset from the viewport edges, not centered in a column. */
    padding: 0.625rem clamp(0.75rem, 1.5vw, 1.5rem);
  }

  .reader-actions-left,
  .reader-actions-right {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.5rem;
    /* Never let the title slot squeeze the controls. */
    flex-shrink: 0;
  }

  /* The title slot fills the width the full-bleed bar opened up. It centers in
     the space left between Back and the actions rather than in the viewport, so
     it can never slide underneath either group. */
  .reader-bar-title {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 0.5rem;
    flex: 1 1 auto;
    min-width: 0;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.25s ease;
  }

  .reader-bar-title.visible {
    opacity: 1;
  }

  /* The empty part of the row, title and all: pressed it closes the page to its
     spine, dragged it moves it along. */
  .reader-bar-fold {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    align-self: stretch;
    min-width: 0;
    min-height: 2rem;
    padding: 0 0.75rem;
    border: 0;
    border-radius: var(--radius-md, 6px);
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }

  .reader-bar-fold:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: -2px;
  }

  .reader-bar-fold:focus-visible .reader-bar-title {
    opacity: 1;
  }

  @media (hover: hover) {
    .reader-bar-fold:hover {
      background: color-mix(in srgb, currentColor 5%, transparent);
    }

    .reader-bar-fold:hover .reader-bar-title {
      opacity: 1;
    }
  }

  .reader-bar-title-text {
    overflow: hidden;
    color: var(--color-text);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .reader-bar-title-source {
    flex-shrink: 0;
    max-width: 14ch;
    overflow: hidden;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    .reader-bar-title {
      transition: none;
    }
  }

  /* Matches the feed header's .view-toggle button: padded, 6px radius, grey
     hover/active rather than a floating pill. */
  .action-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.35rem;
    background: none;
    border: none;
    padding: 0.4rem 0.6rem;
    border-radius: 6px;
    cursor: pointer;
    color: var(--color-text-secondary);
    transition:
      background-color 0.15s ease,
      color 0.15s ease;
  }

  .save-caret {
    display: flex;
    margin-left: -0.15rem;
    opacity: 0.7;
  }

  /* A split Save: the toggle and the arrow that opens the panel, joined into
     one segmented control. Saved, both halves fill as one pill with a hairline
     between them. */
  .save-split {
    display: flex;
    align-items: stretch;
  }

  .save-split .save-toggle:has(+ .save-menu-btn) {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }

  .save-split .save-menu-btn {
    position: relative;
    padding-inline: 0.35rem;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }

  .save-split .save-menu-btn::before {
    content: '';
    position: absolute;
    top: 25%;
    bottom: 25%;
    left: 0;
    width: 1px;
    background: var(--color-border, #e0e0e0);
  }

  .action-label {
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .action-btn:hover:not(.active) {
    color: var(--color-text);
  }

  .action-btn.active {
    background: var(--color-bg-secondary, #f5f5f5);
    color: var(--color-text);
  }

  /* Marked-read is a done state, not a control: quiet check, no press affordance.
     Matches the end-of-article "You read this" confirmation. */
  .action-btn:disabled {
    cursor: default;
  }

  .action-btn.active:disabled {
    background: none;
    color: var(--color-primary);
  }

  .overflow-menu-wrapper {
    display: flex;
    align-items: center;
  }

  .overflow-menu-wrapper :global(.menu-trigger) {
    width: auto;
    height: auto;
    padding: 0.4rem;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
  }

  .overflow-menu-wrapper :global(.menu-trigger:hover) {
    background: var(--color-bg-secondary, #f5f5f5);
    color: var(--color-text);
  }

  .action-separator {
    width: 1px;
    height: 1rem;
    background: var(--color-border, #e5e7eb);
    opacity: 0.5;
    flex-shrink: 0;
  }

  /* Desktop/mobile visibility (the mobile bar carries its own breakpoint guard) */
  .desktop-only {
    display: flex;
  }

  @media (--shell-mobile) {
    .desktop-only {
      display: none !important;
    }
  }

  /* Inline style row: a flat extension of the bar, right-aligned beneath the
     controls it belongs to and sharing their full-bleed inset. No floating pill —
     it sits in normal flow above the rail (closes on click-outside). */
  .reader-toc-panel {
    position: absolute;
    top: 100%;
    left: clamp(0.75rem, 1.5vw, 1.5rem);
    width: min(22rem, calc(100vw - 2rem));
    max-height: min(70vh, 40rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0.5rem 0;
    background: var(--color-bg, #ffffff);
    border: 1px solid var(--color-border);
    border-radius: 8px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }

  @media (prefers-color-scheme: dark) {
    .reader-toc-panel {
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
    }
  }

  .main-action {
    color: var(--color-text);
    font-size: var(--text-md);
  }

  .desk-pin.active :global(svg) {
    fill: currentColor;
  }

  .reader-toc-panel.at-end {
    right: 0.75rem;
    left: auto;
  }

  .inside-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    padding: 0.375rem 1rem 0.125rem;
  }

  .inside-head h2 {
    margin: 0;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    font-weight: var(--weight-medium);
  }

  .inside-head button {
    padding: 0.25rem 0;
    border: 0;
    background: none;
    color: var(--color-primary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  /* A long one leaves room to see there are highlights under it. */
  .inside-contents:not(:last-child) {
    max-height: 18rem;
    margin-bottom: 0.5rem;
    overflow-y: auto;
    border-bottom: 1px solid var(--color-border);
  }

  .reader-highlights-panel,
  .reader-inside {
    width: min(26rem, calc(100vw - 2rem));
  }

  /* A contents jump lands clear of the sticky bar. */
  .reader-body :global(:is(h1, h2, h3, h4, h5, h6, [data-toc-title])) {
    scroll-margin-top: 4.5rem;
  }

  .reader-article-header {
    margin-bottom: 2rem;
  }

  .reader-title {
    font-family: var(--article-font);
    font-size: var(--text-4xl);
    font-weight: var(--weight-bold);
    line-height: var(--leading-tight);
    color: var(--color-text);
    margin: 0 0 0.75rem;
  }

  /* A reread: which reading this is, and the earlier marks' switch. */
  .reader-reading {
    margin: 0.5rem 0 0;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .reader-reading-toggle {
    padding: 0;
    border: none;
    background: none;
    font: inherit;
    color: var(--color-primary);
    cursor: pointer;
  }

  .reader-reading-toggle:hover {
    text-decoration: underline;
  }

  .reader-reading-toggle:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 2px;
    border-radius: 2px;
  }

  .reader-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .collect {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
    max-width: 100%;
    /* No taller than the line it ends. */
    margin: -0.25rem 0;
    padding: 0.25rem 0.4rem;
    border: 0;
    border-radius: 6px;
    background: none;
    color: var(--color-text-secondary);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
  }

  .collect :global(svg) {
    flex-shrink: 0;
  }

  .collect span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .collect.in-bar {
    flex: 0 1 auto;
    max-width: 40%;
    margin: 0;
  }

  .collect:hover,
  .collect[aria-expanded='true'] {
    background: color-mix(in srgb, currentColor 8%, transparent);
    color: var(--color-text);
  }

  .collect.filed {
    color: var(--color-primary);
  }

  .collect:focus-visible {
    outline: 2px solid var(--color-primary);
  }

  .reader-favicon {
    width: 16px;
    height: 16px;
    border-radius: 3px;
  }

  .reader-feed {
    font-weight: var(--weight-medium);
    color: var(--color-text-secondary);
    text-decoration: none;
  }

  .reader-feed:hover {
    color: var(--color-primary, #0066cc);
  }

  .reader-saved-from {
    margin: 0.375rem 0 0;
    overflow: hidden;
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .reader-saved-from a {
    color: var(--color-text-secondary);
    text-decoration: underline;
    text-decoration-color: var(--color-border);
    text-underline-offset: 2px;
  }

  .reader-saved-from a:hover {
    color: var(--color-primary, #0066cc);
    text-decoration-color: currentColor;
  }

  .reader-pdf-toggle {
    display: inline-flex;
    margin-top: 0.75rem;
    padding: 2px;
    border: 1px solid var(--color-border);
    border-radius: 6px;
  }

  .reader-pdf-toggle button {
    padding: 0.25rem 0.75rem;
    background: none;
    border: none;
    border-radius: 4px;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .reader-pdf-toggle button.active {
    background: var(--color-bg-secondary);
    color: var(--color-text);
    font-weight: var(--weight-medium);
  }

  .reader-read-time {
    display: inline-flex;
    align-items: center;
    gap: 0.2rem;
  }

  .reader-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    margin-top: 0.5rem;
  }

  .reader-tag-chip {
    display: inline-flex;
    align-items: center;
    padding: 0.125rem 0.5rem;
    font-size: var(--text-xs);
    font-weight: var(--weight-medium);
    background: rgba(37, 99, 235, 0.08);
    color: var(--color-primary, #2563eb);
    border-radius: 999px;
  }

  .reader-epub-note {
    margin: 0.5rem 0 0;
    font-size: var(--text-xs);
    color: var(--color-text-secondary, #666);
  }

  .reader-body-wrapper {
    position: relative;
  }

  /* Folded away (useReaderFold), the text stays laid out, so its marks can be
     measured and unfolding finds it as it was. */
  .reader-body-wrapper.folded {
    height: 0;
    overflow: hidden;
    overflow: clip;
    visibility: hidden;
    pointer-events: none;
  }

  .reader-article {
    position: relative;
  }

  .reader-article.folded > :global(.reader-fold ~ *) {
    display: none;
  }

  /* On its way out, it fades from where it was, over the folded page. What's
     travelling is drawn there, so it's left out here, both ways. */
  .reader-body-wrapper:global([data-folding^='out']) {
    overflow: visible;
    visibility: visible;
  }

  .reader-body-wrapper:global([data-folding$='highlights']) :global(mark.highlight) {
    background-image: none;
    color: transparent;
  }

  .reader-body-wrapper:global([data-folding$='highlights']) :global([data-note]) {
    visibility: hidden;
  }

  .reader-body-wrapper:global([data-folding$='contents'])
    :global(:is(h1, h2, h3, h4, h5, h6, [data-toc-title])) {
    color: transparent;
  }

  /* Host for a curated edition. Deliberately bare — CollectionReader owns its own
     typography, and keeping it out of .reader-body avoids the prose globals. */
  .reader-collection-host {
    position: relative;
  }

  .reader-body {
    position: relative;
    font-family: var(--article-font, Georgia, 'Times New Roman', serif);
    font-size: var(--article-font-size, 1.0625rem);
    line-height: 1.8;
    color: var(--color-text);
    overflow-wrap: break-word;
    /* Disable iOS double-tap-to-zoom so double-tap reaches the highlight
       handler (mirrors .article-content in the card view). */
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }

  .reader-body :global(img),
  .reader-body :global(svg) {
    max-width: 100%;
    height: auto;
    border-radius: 4px;
    margin: 1rem 0;
  }

  .reader-body :global(video) {
    max-width: 100%;
    height: auto;
    border-radius: 6px;
    margin: 1rem 0;
    cursor: auto;
  }

  .reader-body :global(iframe) {
    display: block;
    width: 100%;
    max-width: 100%;
    aspect-ratio: 16 / 9;
    height: auto;
    border: 0;
    border-radius: 6px;
    margin: 1rem 0;
    cursor: auto;
  }

  .reader-body :global(a) {
    color: var(--color-primary, #0066cc);
  }

  /* A link to a page already saved: a small tray before it, in the
     link's own color, so it reads as part of the link and not as a new
     control. */
  .reader-body :global(a[data-saved-link]::before) {
    /* A word joiner, inline, so the mark never wraps away from the link's first
       word; it's drawn in the padding. The alt text tells a screen reader. */
    content: '\2060';
    content: '\2060' / 'saved';
    padding-right: 1.03em;
    /* Trimmed to the capitals, the box the mark is centered in is the same in
       every font, so it sits on the baseline like a letter. Untrimmed, it's
       centered between the font's ascent and descent, too high in Literata. */
    text-box: trim-both cap alphabetic;
    padding-block: 0.1em;
    /* The color is painted only in the mark's own tile, the same one the mask
       sits in, never the whole box: iOS Safari can leave a mask's area outside
       its tile unmasked, which drew a solid square around the mark. The SVG
       keeps a margin inside its viewBox so the tile edge never trims a stroke. */
    background: linear-gradient(currentColor, currentColor) left center / 0.85em 0.7em no-repeat;
    opacity: 0.8;
    -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0.5 2.5 23 19' fill='none' stroke='black' stroke-width='2.25' stroke-linejoin='round'%3E%3Cpath d='M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'/%3E%3C/svg%3E")
      left center / 0.85em 0.7em no-repeat;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0.5 2.5 23 19' fill='none' stroke='black' stroke-width='2.25' stroke-linejoin='round'%3E%3Cpath d='M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'/%3E%3C/svg%3E")
      left center / 0.85em 0.7em no-repeat;
  }

  @media (forced-colors: active) {
    .reader-body :global(a[data-saved-link]::before) {
      forced-color-adjust: none;
      background-image: linear-gradient(LinkText, LinkText);
    }
  }

  .reader-body :global(pre) {
    background: var(--color-bg-secondary, #f3f4f6);
    padding: 1rem;
    border-radius: 6px;
    overflow-x: auto;
    font-size: var(--text-md);
  }

  .reader-body :global(table) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
  }

  /* Native MathML. Display equations get their own line and scroll rather than
     forcing the column wider; inline math just rides along with the text. */
  .reader-body :global(math[display='block']) {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    margin: 1rem 0;
    padding-bottom: 0.25rem;
  }

  .reader-body :global(math) {
    max-width: 100%;
  }

  .reader-body :global(blockquote) {
    border-left: 3px solid var(--color-border);
    margin: 1rem 0;
    padding-left: 1rem;
    color: var(--color-text-secondary);
  }

  .reader-body :global(p) {
    margin: 1rem 0;
  }

  .reader-body :global(p:first-child) {
    margin-top: 0;
  }

  .reader-body :global(h1),
  .reader-body :global(h2),
  .reader-body :global(h3),
  .reader-body :global(h4) {
    margin: 1.5rem 0 0.75rem;
    line-height: var(--leading-tight);
  }

  .reader-body :global(ul),
  .reader-body :global(ol) {
    margin: 1rem 0;
    padding-left: 2rem;
  }

  .reader-body :global(li) {
    margin: 0.25rem 0;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }

  /* Highlights and community highlights are drawn in hand-drawn ink — see
     `.marginalia-ink` in app.css. */

  /* Leaflet footnote styling is shared by every surface that renders leaflet
     content, so it lives in app.css rather than here. */

  /* On narrower desktops, drop the action labels to icons — matches the feed
     header's 1100px breakpoint so both collapse at the same width. */
  @media (max-width: 1100px) {
    .action-label {
      display: none;
    }

    .action-btn {
      padding: 0.4rem;
    }
  }

  .reader-capture {
    margin: 2rem 0 0;
    padding-top: 0.75rem;
    border-top: 1px solid var(--color-border);
    font-size: var(--text-xs);
    color: var(--color-text-secondary);
  }

  .reader-shared {
    margin: 2rem 0 0.5rem;
    font-size: var(--text-sm);
    color: var(--color-text-secondary);
  }

  .reader-shared p {
    margin: 0 0 0.75rem;
  }

  .reader-shared-buttons {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
  }

  .reader-shared-buttons .btn {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .reader-shared-done {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    font-size: var(--text-sm);
    color: var(--color-primary);
  }

  @media (--shell-mobile) {
    .reader-container {
      padding: 1rem 1rem calc(7rem + env(safe-area-inset-bottom, 0px));
    }

    /* Room for Back, which floats over the lifted page's top corner. */
    .reader-article-header {
      position: relative;
      padding-top: calc(3.75rem + env(safe-area-inset-top, 0px));
    }

    /* Level with ReaderLift's Back, and in line with the title. */
    .page-back {
      position: absolute;
      top: calc(max(26px, env(safe-area-inset-top, 0px) + 6px) - 1rem);
      left: -6px;
      display: flex;
      align-items: center;
      gap: 2px;
      height: 44px;
      padding: 0 16px 0 0;
      border: 0;
      background: none;
      color: var(--reader-chrome-fg, var(--color-text-secondary));
      font: inherit;
      font-weight: var(--weight-semibold);
      cursor: pointer;
    }

    .page-back.away {
      visibility: hidden;
    }

    /* Pinching steps the page back, so the browser's own zoom stands aside.
       An original PDF zooms itself, and keeps two fingers. */
    .reader-overlay {
      touch-action: pan-x pan-y;
    }
  }

  @media (max-width: 640px) {
    .reader-title {
      font-size: 1.375rem;
    }
  }
</style>
