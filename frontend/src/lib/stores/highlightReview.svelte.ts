import { browser } from '$app/environment';
import { itemLabelsStore } from './itemLabels.svelte';
import { WELCOME_KEY } from '$lib/content/welcome';
import { preferences } from './preferences.svelte';
import {
  buildHighlightDeck,
  type HighlightEntry,
  isReviewable,
  startOfLocalDay,
  summarizeHighlightDeck,
} from '$lib/utils/highlightReview';

/** The most passages Home has room for in its row. */
export const HOME_PASSAGES = 3;

/**
 * One shared read of "what does today's review deck hold?".
 *
 * The sidebar, the mobile switcher, the nav dropdown and the Home card all ask
 * the same question, and each would otherwise walk the whole highlight corpus on
 * its own. Deriving it once here keeps every entry point showing the same number
 * and pays for the scan once.
 */
function createHighlightReviewStore() {
  // The deck is scoped to the local calendar day, but a `$derived` recomputes
  // only when something it read changes, and the wall clock is not something it
  // read. Left as-is, an installed PWA open across midnight would keep showing
  // yesterday's count in the sidebar, the dropdown, the switcher and the Home
  // card until a highlight happened to change.
  //
  // So the day is state, and midnight is an invalidation like any other.
  let dayStart = $state(startOfLocalDay(new Date()));
  let rollover: ReturnType<typeof setTimeout> | undefined;

  /**
   * "Now" for every derivation below. The value is the real clock, which the
   * 24-hour freshness window needs; reading `dayStart` on the way is what
   * subscribes the derivation to the day rolling over.
   */
  function reviewNow(): Date {
    return new Date(Math.max(Date.now(), dayStart));
  }

  function syncDay() {
    const start = startOfLocalDay(new Date());
    if (start !== dayStart) dayStart = start;
    scheduleRollover();
  }

  function scheduleRollover() {
    if (!browser) return;
    clearTimeout(rollover);
    // setHours(24, …) lands on the next local midnight, which is what we want
    // across a DST boundary — that day is 23 or 25 hours long, not 24.
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    // A second past the boundary, so the timer can't fire a hair early and
    // re-arm itself for the same day.
    rollover = setTimeout(syncDay, Math.max(1000, next.getTime() - Date.now() + 1000));
  }

  if (browser) {
    scheduleRollover();
    // Background tabs get their timers throttled and a sleeping device stops
    // them outright, so coming back to the app re-checks rather than trusting
    // that the rollover fired.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncDay();
    });
    window.addEventListener('focus', syncDay);
  }

  let summary = $derived(
    summarizeHighlightDeck(
      itemLabelsStore.allHighlights,
      preferences.highlightReviewCount,
      reviewNow()
    )
  );

  // Kept separate from `summary` so the nav badge, which only needs a number,
  // never pays to rank the pool. `$derived` is lazy, so this costs nothing until
  // something actually asks which highlights are in today's deck.
  let cards = $derived(
    buildHighlightDeck(itemLabelsStore.allHighlights, preferences.highlightReviewCount, reviewNow())
      .cards
  );

  // Passages for the new design's Home: the ones the deck would deal first, ones
  // seen today included, so there are always some. Once the reader asks for
  // another they all stay put but the one it replaces.
  let revisitable = $derived(
    itemLabelsStore.allHighlights.filter(
      (entry) => entry.itemKey !== WELCOME_KEY && isReviewable(entry.highlight)
    )
  );
  // Shown since the app opened, so Another goes through them all before any
  // comes round again, whatever pace each is set to.
  const seen = new Set<string>();

  /** The next `count` of them, leaving out some: ones not shown yet first. */
  function deal(count: number, except: string[]): HighlightEntry[] {
    const rest = revisitable.filter((entry) => !except.includes(entry.highlight.id));
    const dealt: HighlightEntry[] = [];
    for (const shown of [false, true]) {
      let left = rest.filter((entry) => seen.has(entry.highlight.id) === shown);
      // A deck leaves out today's while there are older ones, so it can come up short.
      while (left.length > 0 && dealt.length < count) {
        const { cards } = buildHighlightDeck(left, count - dealt.length, reviewNow(), {
          includeReviewedToday: true,
        });
        dealt.push(...cards);
        left = left.filter((entry) => !cards.includes(entry));
      }
    }
    return dealt;
  }

  let heldIds = $state<string[]>([]);
  let passages = $derived.by(() => {
    const byId = new Map(revisitable.map((entry) => [entry.highlight.id, entry]));
    const held = heldIds.flatMap((id) => byId.get(id) ?? []);
    return [...held, ...deal(HOME_PASSAGES - held.length, heldIds)];
  });

  /** Seen this one: put the next in its place. `showing` is how many there's room for. */
  function another(entry: HighlightEntry, showing: number) {
    const up = passages.slice(0, showing).map((p) => p.highlight.id);
    const id = entry.highlight.id;
    seen.add(id);
    if (revisitable.every((e) => up.includes(e.highlight.id) || seen.has(e.highlight.id))) {
      seen.clear();
      seen.add(id);
    }
    const next = deal(1, up)[0]?.highlight.id ?? id;
    heldIds = up.map((held) => (held === id ? next : held));
    void itemLabelsStore.markHighlightReviewed(entry.itemKey, id);
  }

  return {
    get passages() {
      return passages;
    },
    /** How many Another goes through. */
    get passageCount() {
      return revisitable.length;
    },
    another,
    get status() {
      return summary.status;
    },
    /** Cards today's deck would deal — the quiet nav badge. 0 once it's done. */
    get dueCount() {
      return summary.dueCount;
    },
    /** Today's deck itself, ranked. For entry points that name what's in it. */
    get cards() {
      return cards;
    },
    /**
     * Does the reader have any highlight the deck could ever deal? False hides
     * the nav entry and the "Review more" offer. Retired highlights don't count:
     * a corpus that's entirely been told "don't show again" has nothing to
     * offer, however many highlights the list holds.
     */
    get hasHighlights() {
      // The welcome tour asks for a practice highlight: one there doesn't make
      // a library (it would end first-run Home on the tour's first exercise).
      return revisitable.length > 0;
    },
  };
}

export const highlightReviewStore = createHighlightReviewStore();
