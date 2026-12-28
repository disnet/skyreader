// Named `.component.test.ts` so it runs in the project that compiles runes —
// the store is a `.svelte.ts` module and `$state` needs the Svelte plugin.
//
// Regression suite for the "Posted from Skyreader" kill-switch: disabling the
// offer in Settings must actually stop the attribution line, even when the
// checkbox was ticked (and persisted sticky) beforehand. See the review finding
// on the linkblog-formatting change: the sticky on-value used to outlive the
// offer, seed a fresh composer to a hidden `true`, and keep publishing.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'skyreader-preferences';
const DID = 'did:plc:reader';

vi.mock('$lib/stores/auth.svelte', () => ({
  auth: {
    get user() {
      return {
        did: DID,
        handle: 'reader.bsky.social',
        displayName: 'The Reader',
        avatarUrl: null,
        pdsUrl: 'https://pds.test',
      };
    },
  },
}));

// The store restores from localStorage at module-init, so every test seeds
// storage first and imports a fresh copy.
async function freshPreferences() {
  vi.resetModules();
  const { preferences } = await import('./preferences.svelte');
  return preferences;
}

function storedDids(key: 'linkblogAttributionOfferedDids' | 'linkblogAttributionOnDids'): string[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw)[key] ?? []) : [];
}

beforeEach(() => {
  localStorage.clear();
});

describe('linkblog attribution kill-switch', () => {
  it('disabling the offer after the box was ticked turns attribution off', async () => {
    const preferences = await freshPreferences();
    preferences.setLinkblogAttributionOffered(true);
    preferences.setLinkblogAttributionOn(true);
    expect(preferences.linkblogAttributionOn).toBe(true);

    preferences.setLinkblogAttributionOffered(false);

    expect(preferences.linkblogAttributionOffered).toBe(false);
    expect(preferences.linkblogAttributionOn).toBe(false);
    // The sticky value is gone from storage too, not merely masked: a fresh
    // session (or a later re-enable) must start from an unticked box.
    expect(storedDids('linkblogAttributionOnDids')).not.toContain(DID);
  });

  it('re-enabling the offer starts from an unticked box', async () => {
    const preferences = await freshPreferences();
    preferences.setLinkblogAttributionOffered(true);
    preferences.setLinkblogAttributionOn(true);
    preferences.setLinkblogAttributionOffered(false);

    preferences.setLinkblogAttributionOffered(true);

    expect(preferences.linkblogAttributionOffered).toBe(true);
    expect(preferences.linkblogAttributionOn).toBe(false);
  });

  it('a persisted ticked state never reads as on while the offer is off', async () => {
    // What a build without the clearing fix left behind: ticked, offer off.
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ linkblogAttributionOfferedDids: [], linkblogAttributionOnDids: [DID] })
    );
    const preferences = await freshPreferences();

    expect(preferences.linkblogAttributionOffered).toBe(false);
    expect(preferences.linkblogAttributionOn).toBe(false);
  });
});

describe('page-turn swipe', () => {
  it('defaults to sideways, and keeps a chosen axis across a reload', async () => {
    const preferences = await freshPreferences();
    expect(preferences.pageTurnSwipe).toBe('horizontal');
    preferences.setPageTurnSwipe('vertical');
    expect((await freshPreferences()).pageTurnSwipe).toBe('vertical');
  });

  it('ignores a stored value it does not know', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ pageTurnSwipe: 'diagonal' }));
    expect((await freshPreferences()).pageTurnSwipe).toBe('horizontal');
  });
});

describe('the desktop design and how Feeds starts', () => {
  const store = (prefs: object) => localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));

  it('starts a new reader by site, and keeps it once they sign in', async () => {
    expect((await freshPreferences()).feedsBySite).toBe(true);
    localStorage.setItem('skyreader-auth', '{}');
    expect((await freshPreferences()).feedsBySite).toBe(true);
  });

  it('leaves the list for a reader who was here before', async () => {
    localStorage.setItem('skyreader-auth', '{}');
    expect((await freshPreferences()).feedsBySite).toBe(false);
    localStorage.clear();
    localStorage.setItem('skyreader-recent-users', '[]');
    expect((await freshPreferences()).feedsBySite).toBe(false);
    store({ feedsBySite: false });
    expect((await freshPreferences()).feedsBySite).toBe(false);
  });

  it('starts with storage that is full', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect((await freshPreferences()).newDesign).toBe(true);
    full.mockRestore();
  });

  it('is the new design for everyone, until they go back', async () => {
    // What every save wrote while the design was opt-in.
    store({ newDesign: false });
    const preferences = await freshPreferences();
    expect(preferences.newDesign).toBe(true);

    preferences.setNewDesign(false);
    expect((await freshPreferences()).newDesign).toBe(false);
  });
});
