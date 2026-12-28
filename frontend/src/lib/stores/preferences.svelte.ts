import { feedsVisitStore } from './feedsVisit.svelte';
import { browser } from '$app/environment';
import { auth } from '$lib/stores/auth.svelte';
import { api } from '$lib/services/api';
import {
  HIGHLIGHT_REVIEW_COUNT_DEFAULT,
  HIGHLIGHT_REVIEW_COUNT_OPTIONS,
  type HighlightReviewCount,
} from '$lib/utils/highlightReview';
import { applyColorScheme, coerceColorScheme, type ColorScheme } from '$lib/utils/colorScheme';
import {
  coerceHomeLayout,
  EMPTY_HOME_LAYOUT,
  HOME_SECTION,
  isSectionVisible,
  setSectionVisible,
  type HomeLayout,
} from '$lib/utils/homeLayout';
import {
  coerceContentLabelPreferences,
  type ContentLabelPreference,
  type ContentLabelPreferences,
} from '$lib/utils/contentLabels';
import { coerceAskAgentChoice, DEFAULT_ASK_AGENT, type AskAgentChoice } from '$lib/utils/askAgent';

import {
  ARTICLE_FONT_SIZE_DEFAULT,
  ARTICLE_FONT_SIZE_STEP,
  clampFontSize,
  type ArticleFont,
} from '../../../../shared/reader/fonts';

export { HIGHLIGHT_REVIEW_COUNT_OPTIONS, type HighlightReviewCount };

// The fonts and size bounds are shared with Skyreader Canvas (shared/reader/fonts.ts).
export {
  ARTICLE_FONT_SIZE_DEFAULT,
  ARTICLE_FONT_SIZE_MAX,
  ARTICLE_FONT_SIZE_MIN,
  ARTICLE_FONT_SIZE_STEP,
  type ArticleFont,
} from '../../../../shared/reader/fonts';
// Reader body size, in CSS pixels. Was a fixed xs…xl scale (12–20px); now a
// wider numeric range so large-type reading is actually reachable. Legacy
// stored keys are migrated on load (see LEGACY_FONT_SIZE_PX).
export type ArticleFontSize = number;

// Map the retired xs…xl keys onto their old px values so a returning user keeps
// roughly the size they had (clamped into the new range).
const LEGACY_FONT_SIZE_PX: Record<string, number> = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
};

// Accept either a modern numeric px value or a legacy key; null if unusable.
function coerceFontSize(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return clampFontSize(value);
  if (typeof value === 'string' && value in LEGACY_FONT_SIZE_PX) {
    return clampFontSize(LEGACY_FONT_SIZE_PX[value]);
  }
  return null;
}
// How the full-screen readers lay out prose: a continuous vertical scroll, or a
// Kindle-style paged view (one page — or two columns when wide — turned at a time).
export type ReaderViewMode = 'scroll' | 'paged';
// Which swipe turns a page in paged mode on a touch screen: sideways (swipe left
// for the next page), or up and down (swipe up for the next page).
export type PageTurnSwipe = 'horizontal' | 'vertical';
export type BaseSortOrder = 'newest' | 'oldest';
export type DailyMagazineMinutes = 10 | 20 | 30 | 45 | 60;
// How the daily magazine picks which saved articles to include.
export type DailyMagazineOrder = 'shuffle' | 'recent' | 'oldest';
// Which reading surface the app opens to on a fresh load (the `/` redirector).
export type DefaultView = 'home' | 'feeds' | 'saved';
// How tightly the Home lane tiles are packed (tile width, thumbnail, padding).
export type CardDensity = 'compact' | 'cozy' | 'comfortable';

export const DAILY_MAGAZINE_MINUTE_OPTIONS: DailyMagazineMinutes[] = [10, 20, 30, 45, 60];
export const DAILY_MAGAZINE_ORDER_OPTIONS: { value: DailyMagazineOrder; label: string }[] = [
  { value: 'shuffle', label: 'Random' },
  { value: 'recent', label: 'Most recent' },
  { value: 'oldest', label: 'Oldest' },
];

interface PreferencesState {
  articleFont: ArticleFont;
  articleFontSize: ArticleFontSize;
  readerViewMode: ReaderViewMode;
  pageTurnSwipe: PageTurnSwipe;
  scrollToMarkAsRead: boolean;
  expandAllItems: boolean;
  sortOrder: BaseSortOrder;
  // Accounts (by DID) that have acknowledged the first-share "this is public"
  // confirmation, and accounts whose linkblog is deleted. Both are per-account
  // facts living in a device-global blob that logout doesn't clear, so they're
  // keyed by DID: a second account on the same browser must not inherit the
  // first account's acknowledgment (it would publish publicly with no warning)
  // or its deleted linkblog.
  linkblogShareConfirmedDids: string[];
  linkblogDisabledDids: string[];
  // The "Posted from Skyreader" line: whether the composer OFFERS the checkbox
  // at all (the settings kill-switch — a feature that would be annoying if it
  // were always in the way), and whether the box is ticked by default. Both are
  // per-account for the same reason as the two lists above: a second account on
  // this browser must not inherit the first one's publishing habits. Client-side
  // only — the server acts on the per-request flag, so this is UI state, and the
  // tradeoff is that it doesn't follow you to another device.
  linkblogAttributionOfferedDids: string[];
  linkblogAttributionOnDids: string[];
  // "Also post to Bluesky" in the share composer: whether the box starts
  // ticked, and whether quotes go out as images (on unless turned off). Sticky
  // across drafts, per account, for the same reason as the lists above.
  blueskyCrossPostDids: string[];
  blueskyTextShotsOffDids: string[];
  // Which surface a cold app load lands on (consumed by the `/` redirector).
  defaultView: DefaultView;
  // How tightly the Home lane tiles are packed.
  cardDensity: CardDensity;
  // Which Home sections show, and in what order. Device-local like the rest,
  // except whether the welcome tour is dismissed: that's account-wide, like
  // contentLabels (the server's users.welcome_dismissed wins on each refresh).
  homeLayout: HomeLayout;
  // The account (DID) whose answer the layout's welcome tour holds, so a second
  // account on this browser doesn't inherit it; null for a layout from before
  // the account kept it. `welcomeUnsent`: that answer hasn't reached the
  // account yet, so a refresh sends it again instead of overwriting it.
  welcomeOwnerDid: string | null;
  welcomeUnsent: boolean;
  dailyMagazineMinutes: DailyMagazineMinutes;
  dailyMagazineOrder: DailyMagazineOrder;
  communityHighlights: boolean;
  // Distinguishes an explicit opt-out from the former default-off value that
  // was written whenever any preference was saved.
  communityHighlightsConfigured: boolean;
  // How many highlights one review session serves up.
  highlightReviewCount: HighlightReviewCount;
  // Light/dark: follow the OS, or pin one. Device-local, and read by app.html's
  // pre-paint script straight out of this blob — keep the key name.
  colorScheme: ColorScheme;
  // Show / Warn / Hide per known content label (utils/contentLabels.ts). Only
  // the labels the reader changed are stored; the rest read their default.
  // Account-wide: the server's copy (user_settings.content_labels) wins on each
  // refresh (syncAccountSettings) and every change is sent there. This is the
  // offline cache, so the choice applies before the first refresh lands.
  contentLabels: ContentLabelPreferences;
  // Whether unread counts show (sidebar total, sources, channels, tab title).
  // Account-wide like contentLabels: the server's copy (users.unread_counts)
  // wins on each refresh and every change is sent there; this is the cache.
  // null until the account's answer is known on this device, which reads as
  // on (most accounts that reach a fresh device are older than the setting,
  // and a new one has no sources to count yet).
  unreadCounts: boolean | null;
  // Feeds' "Group by site": each source shows only its newest post in a list
  // that mixes sources (utils/onePerSite.ts). Device-local, like the toolbar.
  feedsOnePerSite: boolean;
  // Feeds by site (components/sites): the page shows the sites the reader
  // follows, each with its latest few posts, instead of a list of posts.
  // Device-local, like List and Expand beside it. New readers start here; a
  // reader who was already signed in keeps the list (see `startsBySite`).
  feedsBySite: boolean;
  // The desktop design from before stores/newDesign.svelte.ts, for a reader who
  // went back to it. Device-local. The switch was `newDesign` while the design
  // was opt-in; a stored `false` there only ever meant "not tried", so it's not read.
  oldDesign: boolean;
  // "Ask an agent" in the reader's Share menu: the one-tap agent ('off' hides
  // it), and the reader's own new-chat link for 'custom'. Device-local: a phone
  // may hand chats to an app the laptop doesn't have.
  askAgent: AskAgentChoice;
  askAgentCustomUrl: string;
}

const STORAGE_KEY = 'skyreader-preferences';

// localStorage is user-editable and carries whatever an older build wrote, so a
// DID list is only trusted once it's actually a list of strings.
function didList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((did): did is string => typeof did === 'string') : [];
}

/** With nothing stored on this device: someone who has signed in here before
 *  has been using the list, so only a new reader starts Feeds by site. */
function startsBySite(): boolean {
  return ['skyreader-auth', 'skyreader-recent-users'].every(
    (key) => localStorage.getItem(key) === null
  );
}

function createPreferencesStore() {
  let state = $state<PreferencesState>({
    articleFont: 'serif',
    articleFontSize: ARTICLE_FONT_SIZE_DEFAULT,
    readerViewMode: 'scroll',
    pageTurnSwipe: 'horizontal',
    scrollToMarkAsRead: false,
    expandAllItems: true,
    sortOrder: 'newest',
    linkblogShareConfirmedDids: [],
    linkblogDisabledDids: [],
    linkblogAttributionOfferedDids: [],
    linkblogAttributionOnDids: [],
    blueskyCrossPostDids: [],
    blueskyTextShotsOffDids: [],
    defaultView: 'home',
    cardDensity: 'cozy',
    homeLayout: EMPTY_HOME_LAYOUT,
    welcomeOwnerDid: null,
    welcomeUnsent: false,
    dailyMagazineMinutes: 20,
    dailyMagazineOrder: 'shuffle',
    communityHighlights: true,
    communityHighlightsConfigured: false,
    highlightReviewCount: HIGHLIGHT_REVIEW_COUNT_DEFAULT,
    colorScheme: 'system',
    contentLabels: {},
    unreadCounts: null,
    feedsOnePerSite: false,
    feedsBySite: false,
    oldDesign: false,
    askAgent: DEFAULT_ASK_AGENT,
    askAgentCustomUrl: '',
  });

  // Restore from localStorage on init
  if (browser) {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        if (parsed.articleFont) {
          state.articleFont = parsed.articleFont;
        }
        const migratedSize = coerceFontSize(parsed.articleFontSize);
        if (migratedSize !== null) {
          state.articleFontSize = migratedSize;
        }
        if (parsed.readerViewMode === 'scroll' || parsed.readerViewMode === 'paged') {
          state.readerViewMode = parsed.readerViewMode;
        }
        if (parsed.pageTurnSwipe === 'horizontal' || parsed.pageTurnSwipe === 'vertical') {
          state.pageTurnSwipe = parsed.pageTurnSwipe;
        }
        if (parsed.scrollToMarkAsRead !== undefined) {
          state.scrollToMarkAsRead = parsed.scrollToMarkAsRead;
        }
        if (parsed.expandAllItems !== undefined) {
          state.expandAllItems = parsed.expandAllItems;
        }
        if (parsed.sortOrder) {
          state.sortOrder = parsed.sortOrder;
        }
        // Legacy device-global booleans are intentionally NOT migrated: they
        // can't be attributed to an account. The disabled flag re-derives from
        // the server on the next publication fetch, and an un-attributable
        // share acknowledgment falls back to showing the warning once more —
        // the safe direction for something that publishes publicly.
        state.linkblogShareConfirmedDids = didList(parsed.linkblogShareConfirmedDids);
        state.linkblogDisabledDids = didList(parsed.linkblogDisabledDids);
        state.linkblogAttributionOfferedDids = didList(parsed.linkblogAttributionOfferedDids);
        state.linkblogAttributionOnDids = didList(parsed.linkblogAttributionOnDids);
        state.blueskyCrossPostDids = didList(parsed.blueskyCrossPostDids);
        state.blueskyTextShotsOffDids = didList(parsed.blueskyTextShotsOffDids);
        if (
          parsed.defaultView === 'home' ||
          parsed.defaultView === 'feeds' ||
          parsed.defaultView === 'saved'
        ) {
          state.defaultView = parsed.defaultView;
        }
        if (
          parsed.cardDensity === 'compact' ||
          parsed.cardDensity === 'cozy' ||
          parsed.cardDensity === 'comfortable'
        ) {
          state.cardDensity = parsed.cardDensity;
        }
        state.homeLayout = coerceHomeLayout(parsed.homeLayout);
        if (typeof parsed.welcomeOwnerDid === 'string') {
          state.welcomeOwnerDid = parsed.welcomeOwnerDid;
          state.welcomeUnsent = parsed.welcomeUnsent === true;
        }
        if (DAILY_MAGAZINE_MINUTE_OPTIONS.includes(parsed.dailyMagazineMinutes)) {
          state.dailyMagazineMinutes = parsed.dailyMagazineMinutes;
        }
        if (DAILY_MAGAZINE_ORDER_OPTIONS.some((o) => o.value === parsed.dailyMagazineOrder)) {
          state.dailyMagazineOrder = parsed.dailyMagazineOrder;
        }
        if (
          parsed.communityHighlightsConfigured === true &&
          typeof parsed.communityHighlights === 'boolean'
        ) {
          state.communityHighlights = parsed.communityHighlights;
          state.communityHighlightsConfigured = true;
        }
        if (HIGHLIGHT_REVIEW_COUNT_OPTIONS.includes(parsed.highlightReviewCount)) {
          state.highlightReviewCount = parsed.highlightReviewCount;
        }
        state.colorScheme = coerceColorScheme(parsed.colorScheme);
        state.contentLabels = coerceContentLabelPreferences(parsed.contentLabels);
        if (typeof parsed.unreadCounts === 'boolean') state.unreadCounts = parsed.unreadCounts;
        state.feedsOnePerSite = parsed.feedsOnePerSite === true;
        state.feedsBySite = parsed.feedsBySite === true;
        state.oldDesign = parsed.oldDesign === true;
        state.askAgent = coerceAskAgentChoice(parsed.askAgent);
        if (typeof parsed.askAgentCustomUrl === 'string') {
          state.askAgentCustomUrl = parsed.askAgentCustomUrl.slice(0, 2048);
        }
      } catch {
        localStorage.removeItem(STORAGE_KEY);
      }
    } else {
      // Kept now, or signing in would make a new reader look like an old one.
      state.feedsBySite = startsBySite();
      try {
        save();
      } catch {
        // Storage is full or refuses writes: the choice lasts this visit.
      }
    }
    // app.html already did this before first paint; repeat it so the DOM and
    // the store agree even if that script was blocked.
    applyColorScheme(state.colorScheme);
  }

  function save() {
    if (browser) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  }

  function setArticleFont(font: ArticleFont) {
    state.articleFont = font;
    save();
  }

  function setArticleFontSize(size: ArticleFontSize) {
    state.articleFontSize = clampFontSize(size);
    save();
  }

  function increaseFontSize() {
    const next = clampFontSize(state.articleFontSize + ARTICLE_FONT_SIZE_STEP);
    if (next !== state.articleFontSize) {
      state.articleFontSize = next;
      save();
    }
  }

  function decreaseFontSize() {
    const next = clampFontSize(state.articleFontSize - ARTICLE_FONT_SIZE_STEP);
    if (next !== state.articleFontSize) {
      state.articleFontSize = next;
      save();
    }
  }

  function resetFontSize() {
    state.articleFontSize = ARTICLE_FONT_SIZE_DEFAULT;
    save();
  }

  function setReaderViewMode(mode: ReaderViewMode) {
    state.readerViewMode = mode;
    save();
  }

  function toggleReaderViewMode() {
    state.readerViewMode = state.readerViewMode === 'paged' ? 'scroll' : 'paged';
    save();
  }

  function setPageTurnSwipe(swipe: PageTurnSwipe) {
    state.pageTurnSwipe = swipe;
    save();
  }

  function setScrollToMarkAsRead(enabled: boolean) {
    state.scrollToMarkAsRead = enabled;
    save();
  }

  function setExpandAllItems(enabled: boolean) {
    state.expandAllItems = enabled;
    save();
  }

  function setSortOrder(order: BaseSortOrder) {
    state.sortOrder = order;
    save();
  }

  function toggleSortOrder() {
    state.sortOrder = state.sortOrder === 'newest' ? 'oldest' : 'newest';
    save();
  }

  function confirmLinkblogShare() {
    const did = auth.user?.did;
    if (!did || state.linkblogShareConfirmedDids.includes(did)) return;
    state.linkblogShareConfirmedDids = [...state.linkblogShareConfirmedDids, did];
    save();
  }

  function setLinkblogDisabled(disabled: boolean) {
    const did = auth.user?.did;
    if (!did || disabled === state.linkblogDisabledDids.includes(did)) return;
    state.linkblogDisabledDids = disabled
      ? [...state.linkblogDisabledDids, did]
      : state.linkblogDisabledDids.filter((d) => d !== did);
    save();
  }

  // A per-account DID membership flag, the shape the four linkblog preferences
  // share: present in the list = on for this account, logged out = off.
  function setDidFlag(list: string[], on: boolean): string[] | null {
    const did = auth.user?.did;
    if (!did || on === list.includes(did)) return null;
    return on ? [...list, did] : list.filter((d) => d !== did);
  }

  /** Whether the composer offers the "Posted from Skyreader" checkbox at all. */
  function setLinkblogAttributionOffered(offered: boolean) {
    const next = setDidFlag(state.linkblogAttributionOfferedDids, offered);
    if (!next) return;
    state.linkblogAttributionOfferedDids = next;
    // Disabling is a kill-switch: also drop the sticky ticked state. Left in
    // place, it would seed the next draft's (now invisible) checkbox to true
    // and keep publishing the line. Re-enabling starts from an unticked box.
    if (!offered) {
      const on = setDidFlag(state.linkblogAttributionOnDids, false);
      if (on) state.linkblogAttributionOnDids = on;
    }
    save();
  }

  /** Whether that checkbox starts ticked — sticky across drafts, per account. */
  function setLinkblogAttributionOn(on: boolean) {
    const next = setDidFlag(state.linkblogAttributionOnDids, on);
    if (!next) return;
    state.linkblogAttributionOnDids = next;
    save();
  }

  /** Whether "Also post to Bluesky" starts ticked — sticky across drafts, per account. */
  function setBlueskyCrossPost(on: boolean) {
    const next = setDidFlag(state.blueskyCrossPostDids, on);
    if (!next) return;
    state.blueskyCrossPostDids = next;
    save();
  }

  /** Whether a cross-post's quotes go out as images. */
  function setBlueskyTextShots(on: boolean) {
    const next = setDidFlag(state.blueskyTextShotsOffDids, !on);
    if (!next) return;
    state.blueskyTextShotsOffDids = next;
    save();
  }

  function setDefaultView(view: DefaultView) {
    state.defaultView = view;
    save();
  }

  function setCardDensity(density: CardDensity) {
    state.cardDensity = density;
    save();
  }

  // Bumped by each local show or hide of the welcome tour, so a server read that
  // started before it can't undo it.
  let welcomeGeneration = 0;

  function welcomeDismissed(layout: HomeLayout): boolean {
    return !isSectionVisible(layout, HOME_SECTION.welcome);
  }

  /** Send this layout's answer to the signed-in account, until it lands. */
  function sendWelcomeDismissed() {
    const did = auth.user?.did;
    if (!auth.isAuthenticated || !did) return;
    const sent = welcomeGeneration;
    state.welcomeOwnerDid = did;
    state.welcomeUnsent = true;
    save();
    api
      .updateSettings({ welcomeDismissed: welcomeDismissed(state.homeLayout) })
      .then(() => {
        if (sent !== welcomeGeneration || state.welcomeOwnerDid !== did) return;
        state.welcomeUnsent = false;
        save();
      })
      .catch((err) => {
        console.error('Failed to save the welcome tour setting:', err);
      });
  }

  function setHomeLayout(layout: HomeLayout) {
    const wasDismissed = welcomeDismissed(state.homeLayout);
    state.homeLayout = {
      ...layout,
      order: [...layout.order],
      hidden: [...layout.hidden],
      shown: [...layout.shown],
      ...(layout.sorts ? { sorts: { ...layout.sorts } } : {}),
    };
    save();
    if (welcomeDismissed(state.homeLayout) !== wasDismissed) {
      welcomeGeneration++;
      sendWelcomeDismissed();
    }
  }

  function setDailyMagazineMinutes(minutes: DailyMagazineMinutes) {
    if (!DAILY_MAGAZINE_MINUTE_OPTIONS.includes(minutes)) return;
    state.dailyMagazineMinutes = minutes;
    save();
  }

  function setDailyMagazineOrder(order: DailyMagazineOrder) {
    if (!DAILY_MAGAZINE_ORDER_OPTIONS.some((o) => o.value === order)) return;
    state.dailyMagazineOrder = order;
    save();
  }
  function setCommunityHighlights(enabled: boolean) {
    state.communityHighlights = enabled;
    state.communityHighlightsConfigured = true;
    save();
  }

  function setHighlightReviewCount(count: HighlightReviewCount) {
    if (!HIGHLIGHT_REVIEW_COUNT_OPTIONS.includes(count)) return;
    state.highlightReviewCount = count;
    save();
  }

  // Bumped by each local change, so a server read that started before it can't undo it.
  let contentLabelsGeneration = 0;

  function setContentLabelPreference(label: string, pref: ContentLabelPreference) {
    contentLabelsGeneration++;
    state.contentLabels = coerceContentLabelPreferences({ ...state.contentLabels, [label]: pref });
    save();
    if (auth.isAuthenticated) {
      api.updateSettings({ contentLabels: { ...state.contentLabels } }).catch((err) => {
        // Applies on this device for now; the next refresh puts back the account's copy.
        console.error('Failed to save content label settings:', err);
      });
    }
  }

  function setFeedsOnePerSite(on: boolean) {
    state.feedsOnePerSite = on;
    save();
  }

  function setFeedsBySite(on: boolean) {
    state.feedsBySite = on;
    save();
  }

  function setNewDesign(on: boolean) {
    state.oldDesign = !on;
    save();
  }

  let unreadCountsGeneration = 0;

  function setUnreadCounts(shown: boolean) {
    unreadCountsGeneration++;
    state.unreadCounts = shown;
    save();
    if (auth.isAuthenticated) {
      api.updateSettings({ unreadCounts: shown }).catch((err) => {
        console.error('Failed to save unread counts setting:', err);
      });
    }
  }

  function showWelcome(dismissed: boolean) {
    if (welcomeDismissed(state.homeLayout) === dismissed) return;
    state.homeLayout = setSectionVisible(state.homeLayout, HOME_SECTION.welcome, !dismissed);
  }

  /** Reconcile the layout's welcome tour with the account's answer (null: none yet). */
  function adoptWelcomeDismissed(account: boolean | null) {
    const did = auth.user?.did;
    if (!did) return;
    const mine = state.welcomeOwnerDid === did;
    if (mine && state.welcomeUnsent) {
      // This device's choice never landed: it's newer than the account's.
      sendWelcomeDismissed();
    } else if (account !== null) {
      showWelcome(account);
      state.welcomeOwnerDid = did;
      state.welcomeUnsent = false;
    } else if (mine || state.welcomeOwnerDid === null) {
      // Chosen here before the account kept it: tell the other devices.
      if (welcomeDismissed(state.homeLayout)) sendWelcomeDismissed();
      else state.welcomeOwnerDid = did;
    } else {
      // Another account's choice: this one hasn't made any.
      showWelcome(false);
      state.welcomeOwnerDid = did;
    }
  }

  /** Adopt the account's content-label, unread-count and welcome-tour choices from the server. Never throws. */
  async function syncAccountSettings(): Promise<void> {
    if (!auth.isAuthenticated) return;
    const labelsStarted = contentLabelsGeneration;
    const countsStarted = unreadCountsGeneration;
    const welcomeStarted = welcomeGeneration;
    try {
      const settings = await api.getSettings();
      // An older server has no field: keep this device's.
      if (labelsStarted === contentLabelsGeneration && settings.contentLabels !== undefined) {
        state.contentLabels = coerceContentLabelPreferences(settings.contentLabels);
      }
      if (countsStarted === unreadCountsGeneration && typeof settings.unreadCounts === 'boolean') {
        state.unreadCounts = settings.unreadCounts;
      }
      if (welcomeStarted === welcomeGeneration && settings.welcomeDismissed !== undefined) {
        adoptWelcomeDismissed(settings.welcomeDismissed);
      }
      if (settings.feedsVisit) feedsVisitStore.adopt(settings.feedsVisit);
      save();
    } catch (err) {
      console.error('Failed to load account settings:', err);
    }
  }

  function setAskAgent(choice: AskAgentChoice) {
    state.askAgent = coerceAskAgentChoice(choice);
    save();
  }

  function setAskAgentCustomUrl(url: string) {
    state.askAgentCustomUrl = url.trim().slice(0, 2048);
    save();
  }

  function setColorScheme(scheme: ColorScheme) {
    state.colorScheme = coerceColorScheme(scheme);
    applyColorScheme(state.colorScheme);
    save();
  }

  return {
    get articleFont() {
      return state.articleFont;
    },
    get articleFontSize() {
      return state.articleFontSize;
    },
    get readerViewMode() {
      return state.readerViewMode;
    },
    get pageTurnSwipe() {
      return state.pageTurnSwipe;
    },
    get scrollToMarkAsRead() {
      return state.scrollToMarkAsRead;
    },
    get expandAllItems() {
      return state.expandAllItems;
    },
    get sortOrder() {
      return state.sortOrder;
    },
    // Both read the CURRENT account. Logged out, neither is true: no account
    // has acknowledged anything, and nothing should be hidden as deleted.
    get linkblogShareConfirmed() {
      const did = auth.user?.did;
      return !!did && state.linkblogShareConfirmedDids.includes(did);
    },
    get linkblogDisabled() {
      const did = auth.user?.did;
      return !!did && state.linkblogDisabledDids.includes(did);
    },
    // Default OFF: the checkbox is a feature you opt into, not one that greets
    // every draft. Turned on in Settings → Linkblog.
    get linkblogAttributionOffered() {
      const did = auth.user?.did;
      return !!did && state.linkblogAttributionOfferedDids.includes(did);
    },
    // Gated on the offer, not just the ticked list: builds before the
    // kill-switch cleared the sticky value on disable may have persisted a
    // ticked state with the offer off, and that must never seed a draft.
    get linkblogAttributionOn() {
      const did = auth.user?.did;
      return (
        !!did &&
        state.linkblogAttributionOfferedDids.includes(did) &&
        state.linkblogAttributionOnDids.includes(did)
      );
    },
    get blueskyCrossPost() {
      const did = auth.user?.did;
      return !!did && state.blueskyCrossPostDids.includes(did);
    },
    get blueskyTextShots() {
      const did = auth.user?.did;
      return !did || !state.blueskyTextShotsOffDids.includes(did);
    },
    get defaultView() {
      return state.defaultView;
    },
    get cardDensity() {
      return state.cardDensity;
    },
    get homeLayout() {
      return state.homeLayout;
    },
    get dailyMagazineMinutes() {
      return state.dailyMagazineMinutes;
    },
    get dailyMagazineOrder() {
      return state.dailyMagazineOrder;
    },
    get communityHighlights() {
      return state.communityHighlights;
    },
    get highlightReviewCount() {
      return state.highlightReviewCount;
    },
    get askAgent() {
      return state.askAgent;
    },
    get askAgentCustomUrl() {
      return state.askAgentCustomUrl;
    },
    get contentLabels() {
      return state.contentLabels;
    },
    get colorScheme() {
      return state.colorScheme;
    },
    setColorScheme,
    setContentLabelPreference,
    syncAccountSettings,
    setUnreadCounts,
    get feedsOnePerSite() {
      return state.feedsOnePerSite;
    },
    setFeedsOnePerSite,
    get feedsBySite() {
      return state.feedsBySite;
    },
    setFeedsBySite,
    get newDesign() {
      return !state.oldDesign;
    },
    setNewDesign,
    /** Whether unread counts show, with the unknown case resolved (see the state's note). */
    get showUnreadCounts() {
      return state.unreadCounts ?? true;
    },
    setHighlightReviewCount,
    setAskAgent,
    setAskAgentCustomUrl,
    confirmLinkblogShare,
    setLinkblogDisabled,
    setLinkblogAttributionOffered,
    setLinkblogAttributionOn,
    setBlueskyCrossPost,
    setBlueskyTextShots,
    setDefaultView,
    setCardDensity,
    setHomeLayout,
    setDailyMagazineMinutes,
    setDailyMagazineOrder,
    setCommunityHighlights,
    setArticleFont,
    setArticleFontSize,
    increaseFontSize,
    decreaseFontSize,
    resetFontSize,
    setReaderViewMode,
    toggleReaderViewMode,
    setPageTurnSwipe,
    setScrollToMarkAsRead,
    setExpandAllItems,
    setSortOrder,
    toggleSortOrder,
  };
}

export const preferences = createPreferencesStore();
