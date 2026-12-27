import { onDestroy } from 'svelte';
import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
import type { ItemLabelType } from '$lib/types';

const BLOCK_SELECTORS = 'p, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, li';
const MIN_TEXT_LENGTH = 20;
const SAVE_DEBOUNCE_MS = 500;
// `scrollIntoView({ behavior: 'smooth' })` keeps emitting scroll events for a few
// hundred ms after it starts. Ignore them for a little longer than that so a jump
// we initiated is never mistaken for the reader moving.
const PROGRAMMATIC_SCROLL_SETTLE_MS = 1000;
// An instant jump (a restore) fires its scroll event by the next frame, so the
// mute only has to outlast that. Muting it as long as a smooth one swallowed the
// reader's own scrolling in the first second after a piece opened: flip away on
// the Desk and back, and it reopened where it was before that scrolling.
const INSTANT_SCROLL_SETTLE_MS = 150;
// How far in from each edge a stepped-to paragraph counts as out of view: the
// reader's header and bottom bar overlay the scroller's edges.
// 96 clears the phone bar with a notch's safe area under it (56 + ~34).
const FOLLOW_EDGE_INSET_PX = 96;
// Rounding and fractional line boxes can leave a paragraph a hair past an edge it
// was lined up on; that's still in view.
const FOLLOW_SLACK_PX = 2;

interface ParagraphTrackingParams {
  contentEl: () => HTMLElement | undefined;
  scrollRoot: () => HTMLElement | null | undefined;
  itemKey: () => string;
  itemType: () => ItemLabelType;
  enabled: () => boolean;
  /** The text is folded away: scrolling isn't reading. */
  paused?: () => boolean;
  /**
   * Other keys this item's progress may be filed under (a save's guid, AT-URI and
   * URL; the save behind a feed article). Restore reads the newest position
   * across these and `itemKey`; writes still go to `itemKey` alone.
   */
  progressKeys?: () => string[];
}

export function useParagraphTracking(params: ParagraphTrackingParams) {
  let paragraphs: HTMLElement[] = [];
  let currentParagraphIndex = $state(0);
  let furthestParagraphIndex = $state(0);
  let totalParagraphs = $state(0);
  let hasRestored = false;
  let highlightEl: HTMLDivElement | null = null;
  let scrollHandler: (() => void) | null = null;
  let scrollTarget: EventTarget | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSave: (() => void) | null = null;
  let lastScrollTop = 0;
  let programmaticScroll = false;
  let programmaticScrollTimer: ReturnType<typeof setTimeout> | null = null;
  // Where a step's smooth scroll is headed while it plays, so the next step is
  // measured against where the view will be, not where it is mid-glide.
  let stepTarget: number | null = null;
  // The item the reader last scrolled by hand. A position that syncs in after
  // the reader opened is restored only while this isn't the open item, so a late
  // delta never yanks someone who has already started reading.
  let movedKey: string | null = null;
  let observedKey: string | null = null;
  // The paragraph last saved or jumped to: a scroll that leaves the reader on it
  // isn't reading (see updateCurrentParagraph).
  let recordedIndex = -1;

  /** The saved position to restore: the newest across every key the item has. */
  function savedProgress() {
    return progressFor(params.itemKey(), params.progressKeys?.() ?? []);
  }

  function progressFor(
    key: string,
    aliases: string[]
  ): {
    paragraphIndex: number;
    totalParagraphs: number;
    lastReadAt?: number;
  } | null {
    if (aliases.length === 0) return itemLabelsStore.getReadProgress(key);
    return itemLabelsStore.getLatestReadProgress([key, ...aliases]);
  }

  function detectParagraphs() {
    const el = params.contentEl();
    if (!el) return [];

    const elements = Array.from(el.querySelectorAll(BLOCK_SELECTORS)) as HTMLElement[];
    // Filter out very short elements and deduplicate (nested li inside blockquote etc.)
    const filtered = elements.filter((el) => {
      const text = el.textContent?.trim() || '';
      return text.length >= MIN_TEXT_LENGTH;
    });

    // Assign data attributes
    filtered.forEach((el, i) => {
      el.dataset.paraIndex = String(i);
    });

    return filtered;
  }

  /**
   * Update current paragraph based on scroll direction:
   * - Scrolling down: advance as soon as the current paragraph's top edge
   *   goes above the viewport top (it's leaving the screen)
   * - Scrolling up: go back when the current paragraph's bottom goes past
   *   the viewport bottom (it's fully off-screen below)
   */
  function updateCurrentParagraph(save = true) {
    if (paragraphs.length === 0) return;

    const scrollTop = params.scrollRoot()?.scrollTop ?? window.scrollY;
    const scrollingDown = scrollTop >= lastScrollTop;
    lastScrollTop = scrollTop;

    const root = params.scrollRoot();
    const viewportTop = root ? root.getBoundingClientRect().top : 0;
    const viewportHeight = root ? root.clientHeight : window.innerHeight;
    const viewportBottom = viewportTop + viewportHeight;

    if (scrollingDown) {
      // Advance when the current paragraph's top goes above the viewport top
      while (currentParagraphIndex < paragraphs.length - 1) {
        const rect = paragraphs[currentParagraphIndex].getBoundingClientRect();
        if (rect.top < viewportTop) {
          currentParagraphIndex++;
        } else {
          break;
        }
      }
      // A container's top sits just above its first child's, so this lands on the
      // whole quote or list first. Read from its first child instead. (Going up,
      // the loop above already passes containers: theirs is the lower bottom.)
      while (isContainer(currentParagraphIndex)) currentParagraphIndex++;
    } else {
      // Go back when the current paragraph's bottom is past the viewport bottom
      while (currentParagraphIndex > 0) {
        const rect = paragraphs[currentParagraphIndex].getBoundingClientRect();
        if (rect.bottom > viewportBottom) {
          currentParagraphIndex--;
        } else {
          break;
        }
      }
    }
    updateHighlight();

    // Update furthest-read
    if (currentParagraphIndex > furthestParagraphIndex) {
      furthestParagraphIndex = currentParagraphIndex;
    }

    // Persist only in response to an actual scroll. setupObserver also measures
    // the initial position, but doing so must not overwrite progress hydrated
    // from the server while an uncached article body is still loading.
    // And only when it took the reader off the paragraph last recorded (saved,
    // or jumped to): a picture loading above shifts the view, the browser keeps
    // the same text in place, and that's a scroll event but not reading.
    // Counting it would mark the piece as moved, so a newer place arriving from
    // another device would be refused, and would re-save the old place with a
    // fresh time that outranks it.
    if (save && currentParagraphIndex !== recordedIndex) {
      recordedIndex = currentParagraphIndex;
      movedKey = params.itemKey();
      debouncedSave();
    }
  }

  function getOffsetRelativeTo(el: HTMLElement, ancestor: HTMLElement): number {
    let top = 0;
    let current: HTMLElement | null = el;
    while (current && current !== ancestor) {
      top += current.offsetTop;
      current = current.offsetParent as HTMLElement | null;
    }
    return top;
  }

  function createHighlightEl(container: HTMLElement): HTMLDivElement {
    const el = document.createElement('div');
    el.style.cssText =
      'position:absolute;left:-8px;right:-8px;pointer-events:none;border-radius:4px;' +
      'background:color-mix(in srgb, var(--color-primary,#0066cc) 4%, transparent);' +
      'transition:top 0.25s ease,height 0.25s ease,opacity 0.25s ease;' +
      'opacity:0;z-index:0;';
    container.style.position = 'relative';
    container.insertBefore(el, container.firstChild);
    return el;
  }

  function updateHighlight() {
    const contentEl = params.contentEl();
    if (!contentEl || paragraphs.length === 0) return;

    // Anchor the highlight to the body *wrapper*, not the content element itself.
    // Injecting it as a child of contentEl would steal the `:first-child` slot and
    // displace the first paragraph (which has its top margin zeroed only while it's
    // the first child), making the text jump down on expand. The wrapper fills the
    // same box, so the absolute highlight lands identically.
    const highlightHost = contentEl.parentElement ?? contentEl;

    if (!highlightEl) {
      highlightEl = createHighlightEl(highlightHost);
    }

    const para = paragraphs[currentParagraphIndex];
    if (!para) return;

    const top = getOffsetRelativeTo(para, highlightHost);
    const height = para.offsetHeight;

    highlightEl.style.top = `${top}px`;
    highlightEl.style.height = `${height}px`;
    highlightEl.style.opacity = '1';
  }

  /**
   * True while the detected body is too short to contain the saved position — the
   * lazily-loaded article hasn't landed yet and we're still looking at the short
   * description fallback (the same condition `restorePosition` reports as
   * `'partial'`). Every index measurable against that stub is an artifact of the
   * partial DOM, so persisting one would replace progress synced from another
   * device with a near-zero value.
   */
  function bodyIsPartial(saved: { paragraphIndex: number } | null | undefined): boolean {
    if (!saved || saved.paragraphIndex <= 0) return false;
    return saved.paragraphIndex > paragraphs.length - 1;
  }

  /**
   * Mute the scroll handler while a `scrollIntoView` we triggered plays out.
   * Restoring a position (or stepping to the next paragraph) is not reading, and
   * the intermediate positions the animation sweeps through are always behind the
   * destination we already recorded.
   */
  function beginProgrammaticScroll(settleMs = PROGRAMMATIC_SCROLL_SETTLE_MS, landedAt?: number) {
    programmaticScroll = true;
    if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
    programmaticScrollTimer = setTimeout(() => {
      programmaticScrollTimer = null;
      stepTarget = null;
      programmaticScroll = false;
      const now = params.scrollRoot()?.scrollTop ?? window.scrollY;
      if (landedAt !== undefined && Math.abs(now - landedAt) > 2) {
        // An instant jump lands where it lands, so the view moving since is the
        // reader (a flick that ended inside the mute): measure it from there.
        lastScrollTop = landedAt;
        updateCurrentParagraph();
        return;
      }
      // Re-baseline the direction heuristic against where the jump landed, so the
      // next real scroll isn't compared with a pre-jump offset.
      lastScrollTop = now;
    }, settleMs);
  }

  /** Straight to an offset in the scroller. Like a restore, it isn't reading. */
  function jumpTo(top: number) {
    const root = params.scrollRoot();
    if (!root) return;
    root.scrollTop = top;
    beginProgrammaticScroll(INSTANT_SCROLL_SETTLE_MS, root.scrollTop);
  }

  function debouncedSave() {
    if (saveTimer) clearTimeout(saveTimer);
    // Whose scroll this is, captured when the save was QUEUED. A delta arriving
    // during the debounce may replace the stored progress with another device's
    // newer position; publishing this one afterwards would rewind that device
    // and, worse, republish the older position as authoritative.
    const queuedAt = Date.now();
    // The item too: the flush may run as the reader closes, when the host's
    // item is already gone and its key getter would throw.
    const key = params.itemKey();
    const type = params.itemType();
    const aliases = params.progressKeys?.() ?? [];
    pendingSave = () => {
      saveTimer = null;
      pendingSave = null;
      // Re-checked at flush time rather than when the save was queued: the full
      // body may have arrived in the meantime, which makes the position real.
      const saved = progressFor(key, aliases);
      if (bodyIsPartial(saved)) return;
      const stored = itemLabelsStore.getLabel(key, 'readProgress');
      const storedAt = stored?.props.lastReadAt as number | undefined;
      if (typeof storedAt === 'number' && storedAt > queuedAt) return;
      const aliasAt = aliases.length > 0 ? saved?.lastReadAt : undefined;
      if (typeof aliasAt === 'number' && aliasAt > queuedAt) return;
      itemLabelsStore.setReadProgress(key, type, currentParagraphIndex, totalParagraphs);
    };
    saveTimer = setTimeout(pendingSave, SAVE_DEBOUNCE_MS);
  }

  /**
   * Write the debounced position now rather than dropping it: the reader closed,
   * or the page was hidden (a phone locked or switched away from suspends
   * timers, so the last stretch of reading would otherwise reach the server only
   * when the app came back — too late for the device picked up next).
   */
  function flushPendingSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (!pendingSave) return;
    pendingSave();
    itemLabelsStore.flushReadProgress();
  }

  function handleVisibilityChange() {
    if (document.visibilityState !== 'hidden') return;
    flushPendingSave();
    // The store may still hold this item's last write from a save that already
    // left the hook's own debounce.
    itemLabelsStore.flushReadProgress();
  }

  function setupObserver() {
    cleanup();
    if (!params.enabled()) return;

    const contentEl = params.contentEl();
    if (!contentEl) return;

    paragraphs = detectParagraphs();
    totalParagraphs = paragraphs.length;
    if (observedKey !== params.itemKey()) {
      observedKey = params.itemKey();
      movedKey = null;
      recordedIndex = -1;
    }

    if (paragraphs.length === 0) return;
    // The last piece's paragraph (a Desk switch reuses the reader) may be past
    // the end of this one's list.
    currentParagraphIndex = Math.min(currentParagraphIndex, paragraphs.length - 1);

    // Restore saved progress
    const saved = savedProgress();
    if (saved && saved.paragraphIndex > 0 && !hasRestored) {
      furthestParagraphIndex = saved.paragraphIndex;
      hasRestored = true;
    }

    const root = params.scrollRoot();
    scrollTarget = root ?? window;

    scrollHandler = () => {
      if (programmaticScroll || params.paused?.()) return;
      requestAnimationFrame(() => {
        // Gone by the next frame if the reader closed (or re-attached) meanwhile.
        if (programmaticScroll || !scrollHandler || params.paused?.()) return;
        updateCurrentParagraph();
      });
    };

    scrollTarget.addEventListener('scroll', scrollHandler, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Initial position check
    updateCurrentParagraph(false);
  }

  /**
   * Jump to a paragraph. The scroll handler is muted for the duration of the
   * animation, so the destination set here — not whatever the animation happens to
   * sweep past — is what gets recorded. `persist: false` additionally keeps the
   * jump out of the saved position; restores use it, since replaying where the
   * reader already was is not progress.
   */
  function scrollToParagraph(
    index: number,
    {
      persist = true,
      instant = false,
      follow = false,
    }: { persist?: boolean; instant?: boolean; follow?: boolean } = {}
  ) {
    if (index < 0 || index >= paragraphs.length) return;
    const el = paragraphs[index];
    if (!el) return;
    // A step (`follow`) moves the view like a text cursor: only once the paragraph
    // leaves it. A jump centres the paragraph, as before.
    const now = params.scrollRoot()?.scrollTop ?? window.scrollY;
    const from = stepTarget ?? now;
    const delta = follow ? followDelta(el, from - now) : null;
    if (delta === 0) {
      // In view where the view is (or is headed): nothing new to scroll.
    } else if (delta !== null) {
      const root = params.scrollRoot();
      const max = root
        ? root.scrollHeight - root.clientHeight
        : document.documentElement.scrollHeight - window.innerHeight;
      // Clamped, as the scroll itself will be, so the next step measures from a
      // place the view can reach.
      stepTarget = Math.max(0, Math.min(from + delta, max));
      (root ?? window).scrollTo({ top: stepTarget, behavior: 'smooth' });
      beginProgrammaticScroll();
    } else {
      stepTarget = null;
      el.scrollIntoView({ behavior: instant ? 'instant' : 'smooth', block: 'center' });
      // Muted after the call: an instant jump has already landed, so its offset is
      // where the reader starts from.
      if (instant) {
        beginProgrammaticScroll(
          INSTANT_SCROLL_SETTLE_MS,
          params.scrollRoot()?.scrollTop ?? window.scrollY
        );
      } else {
        beginProgrammaticScroll();
      }
    }
    currentParagraphIndex = index;
    recordedIndex = index;
    if (currentParagraphIndex > furthestParagraphIndex) {
      furthestParagraphIndex = currentParagraphIndex;
    }
    updateHighlight();
    if (persist) {
      // A step the reader asked for: they're reading here now.
      movedKey = params.itemKey();
      // The muted scroll handler no longer persists this move for us.
      debouncedSave();
    } else if (saveTimer) {
      // Drop anything queued before this jump. A restore that re-runs after the
      // body settles can otherwise let a measurement taken mid-animation — while
      // the fallback body was still on screen — flush behind it.
      clearTimeout(saveTimer);
      saveTimer = null;
      pendingSave = null;
    }
  }

  /**
   * How far a step onto `el` should scroll: 0 while it sits wholly inside the
   * view, else enough to put it at the far edge from the one it left by. Like a
   * pager rather than a recentre, so the view moves once a screenful. A
   * paragraph taller than the view is lined up by its top instead, so a step
   * onto it always starts at its first line. The view's edges are inset, since
   * the reader's bars overlay them. `ahead` is how far a step's scroll still has
   * to go, so the paragraph is measured where it will be.
   */
  function followDelta(el: HTMLElement, ahead: number): number {
    const root = params.scrollRoot();
    const viewTop = root ? root.getBoundingClientRect().top : 0;
    const viewHeight = root ? root.clientHeight : window.innerHeight;
    const inset = Math.min(FOLLOW_EDGE_INSET_PX, viewHeight * 0.15);
    const top = viewTop + inset;
    const bottom = viewTop + viewHeight - inset;
    const rect = el.getBoundingClientRect();
    // Not laid out (hidden): there's nowhere to scroll to.
    if (rect.width === 0 && rect.height === 0) return 0;
    const elTop = rect.top - ahead;
    const elBottom = rect.bottom - ahead;
    if (rect.height > bottom - top) {
      return Math.abs(elTop - top) <= FOLLOW_SLACK_PX ? 0 : Math.round(elTop - top);
    }
    if (elTop >= top - FOLLOW_SLACK_PX && elBottom <= bottom + FOLLOW_SLACK_PX) return 0;
    // Past the bottom: bring it up to the top, so the steps after it have the
    // whole view to walk through before the next scroll. Past the top, the same
    // the other way.
    return Math.round(elBottom > bottom ? elTop - top : elBottom - bottom);
  }

  // A block holding the next block (a blockquote of paragraphs, a list item with
  // a nested list) is a container: landing on it would show the whole thing, and
  // the step after backs up to its first child. Steps pass over it. It stays in
  // `paragraphs` so saved positions and `h` keep their indices. Document order
  // puts a block's descendants straight after it, so checking the next is enough.
  function isContainer(index: number) {
    const next = paragraphs[index + 1];
    return !!next && paragraphs[index].contains(next);
  }

  function nextParagraph() {
    let index = currentParagraphIndex + 1;
    while (index < paragraphs.length - 1 && isContainer(index)) index++;
    if (index < paragraphs.length) scrollToParagraph(index, { follow: true });
  }

  function prevParagraph() {
    let index = currentParagraphIndex - 1;
    while (index > 0 && isContainer(index)) index--;
    if (index >= 0) scrollToParagraph(index, { follow: true });
  }

  /**
   * Restore the saved reading position.
   * - `'exact'`   — the saved paragraph exists in the detected set and we scrolled to it.
   * - `'partial'` — there is a saved position but the body isn't fully loaded yet, so the
   *                 index clamped short; the caller should retry once more content arrives.
   * - `'none'`    — nothing to restore.
   *
   * Saved-article and feed-article bodies load lazily (the in-memory copy is stripped),
   * so the first detect pass often sees only the short description fallback. Reporting
   * `'partial'` lets the reader re-restore when the full body lands instead of stranding
   * the user at the top.
   */
  function restorePosition(): 'exact' | 'partial' | 'none' {
    const saved = savedProgress();
    if (!saved || saved.paragraphIndex <= 0 || paragraphs.length === 0) return 'none';
    const exact = saved.paragraphIndex <= paragraphs.length - 1;
    let targetIdx = Math.min(saved.paragraphIndex, paragraphs.length - 1);
    // A position saved on a container resumes at its first child, so the next
    // step goes forward rather than backing up inside a centered quote or list.
    while (isContainer(targetIdx)) targetIdx++;
    // Never persist a restore: on the `'partial'` path `targetIdx` is clamped to the
    // end of the fallback body, and writing that back would be the reset this hook
    // exists to prevent.
    // Straight there, not a glide down from the top: the reader is opening the
    // piece where they left it, not watching it travel.
    scrollToParagraph(targetIdx, { persist: false, instant: true });
    return exact ? 'exact' : 'partial';
  }

  /**
   * The DOM element the saved reading position points at, or null when there is
   * no saved position (or the body isn't rendered yet). Used by paged mode, which
   * turns to that element's page rather than scrolling. Detects paragraphs on
   * demand so it works even when the scroll observer isn't active.
   */
  function restoreTargetElement(): HTMLElement | null {
    const saved = savedProgress();
    if (!saved || saved.paragraphIndex <= 0) return null;
    const paras = detectParagraphs();
    if (paras.length === 0) return null;
    const idx = Math.min(saved.paragraphIndex, paras.length - 1);
    return paras[idx] ?? null;
  }

  /** The article's block elements, detected on demand (paged mode maps pages to
   *  paragraphs itself, without the scroll observer). */
  function paragraphElements(): HTMLElement[] {
    return detectParagraphs();
  }

  function cleanup() {
    if (scrollHandler && scrollTarget) {
      scrollTarget.removeEventListener('scroll', scrollHandler);
      scrollHandler = null;
      scrollTarget = null;
    }
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    pendingSave = null;
    if (programmaticScrollTimer) {
      clearTimeout(programmaticScrollTimer);
      programmaticScrollTimer = null;
    }
    programmaticScroll = false;
    if (highlightEl) {
      highlightEl.remove();
      highlightEl = null;
    }
  }

  // Closing the reader is the last moment this item's position is known.
  onDestroy(() => {
    flushPendingSave();
    cleanup();
  });

  return {
    get currentParagraphIndex() {
      return currentParagraphIndex;
    },
    get furthestParagraphIndex() {
      return furthestParagraphIndex;
    },
    get totalParagraphs() {
      return totalParagraphs;
    },
    /** The position a restore would go to: the newest across the item's keys. */
    savedProgress,
    /** Whether the reader has scrolled or stepped this item since it opened. */
    get readerMoved() {
      return movedKey === params.itemKey();
    },
    setupObserver,
    scrollToParagraph,
    jumpTo,
    nextParagraph,
    prevParagraph,
    restorePosition,
    restoreTargetElement,
    paragraphElements,
    /** Write the debounced position now (the reader is about to show another item). */
    flushPendingSave,
    cleanup,
  };
}
