// Dismissing Home's welcome tour is account-wide: the server's answer wins on
// refresh, and each show or hide is sent there. Named `.component.test.ts` so
// the runes compile.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_HOME_LAYOUT, HOME_SECTION, setSectionVisible } from '$lib/utils/homeLayout';

const getSettings = vi.fn();
const updateSettings = vi.fn();

const auth = vi.hoisted(() => ({ isAuthenticated: true, user: { did: 'did:plc:reader' } }));
vi.mock('$lib/stores/auth.svelte', () => ({ auth }));
vi.mock('$lib/services/api', () => ({
  api: {
    getSettings: (...args: unknown[]) => getSettings(...args),
    updateSettings: (...args: unknown[]) => updateSettings(...args),
  },
}));

async function freshPreferences() {
  vi.resetModules();
  const { preferences } = await import('./preferences.svelte');
  return preferences;
}

const hideWelcome = (layout = EMPTY_HOME_LAYOUT) =>
  setSectionVisible(layout, HOME_SECTION.welcome, false);

beforeEach(() => {
  localStorage.clear();
  auth.user = { did: 'did:plc:reader' };
  getSettings.mockReset();
  updateSettings.mockReset().mockResolvedValue({});
});

describe('welcome tour dismissal', () => {
  it('sends a dismissal, and showing it again, but not other layout changes', async () => {
    const preferences = await freshPreferences();
    preferences.setHomeLayout(hideWelcome());
    expect(updateSettings).toHaveBeenLastCalledWith({ welcomeDismissed: true });
    preferences.setHomeLayout(setSectionVisible(preferences.homeLayout, 'highlights', false));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    preferences.setHomeLayout(EMPTY_HOME_LAYOUT);
    expect(updateSettings).toHaveBeenLastCalledWith({ welcomeDismissed: false });
  });

  it("adopts the account's answer on refresh, keeping the rest of the layout", async () => {
    const preferences = await freshPreferences();
    preferences.setHomeLayout(setSectionVisible(EMPTY_HOME_LAYOUT, 'highlights', false));
    getSettings.mockResolvedValue({ welcomeDismissed: true });
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual(['highlights', HOME_SECTION.welcome]);
    getSettings.mockResolvedValue({ welcomeDismissed: false });
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual(['highlights']);
  });

  it('sends a dismissal made before the account kept one', async () => {
    localStorage.setItem('skyreader-preferences', JSON.stringify({ homeLayout: hideWelcome() }));
    const preferences = await freshPreferences();
    getSettings.mockResolvedValue({ welcomeDismissed: null });
    await preferences.syncAccountSettings();
    expect(updateSettings).toHaveBeenCalledWith({ welcomeDismissed: true });
    expect(preferences.homeLayout.hidden).toEqual([HOME_SECTION.welcome]);
  });

  it('keeps a change made while the refresh was in flight', async () => {
    const preferences = await freshPreferences();
    let resolve!: (v: unknown) => void;
    getSettings.mockReturnValue(new Promise((r) => (resolve = r)));
    const sync = preferences.syncAccountSettings();
    preferences.setHomeLayout(hideWelcome());
    resolve({ welcomeDismissed: false });
    await sync;
    expect(preferences.homeLayout.hidden).toEqual([HOME_SECTION.welcome]);
  });

  it("leaves this device's layout alone when the server has no field", async () => {
    const preferences = await freshPreferences();
    preferences.setHomeLayout(hideWelcome());
    updateSettings.mockClear();
    getSettings.mockResolvedValue({});
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual([HOME_SECTION.welcome]);
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("doesn't hand one account's dismissal to another on the same browser", async () => {
    let preferences = await freshPreferences();
    getSettings.mockResolvedValue({ welcomeDismissed: true });
    await preferences.syncAccountSettings();
    auth.user = { did: 'did:plc:other' };
    preferences = await freshPreferences();
    updateSettings.mockClear();
    getSettings.mockResolvedValue({ welcomeDismissed: null });
    await preferences.syncAccountSettings();
    expect(updateSettings).not.toHaveBeenCalled();
    expect(preferences.homeLayout.hidden).toEqual([]);
  });

  it("sends a dismissal again when it didn't land, instead of taking the account's", async () => {
    const preferences = await freshPreferences();
    updateSettings.mockRejectedValueOnce(new Error('offline'));
    preferences.setHomeLayout(hideWelcome());
    await Promise.resolve();
    getSettings.mockResolvedValue({ welcomeDismissed: false });
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual([HOME_SECTION.welcome]);
    expect(updateSettings).toHaveBeenLastCalledWith({ welcomeDismissed: true });
    // Once it lands, the account's answer wins again.
    await Promise.resolve();
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual([]);
  });

  it("doesn't take the account's old answer while a dismissal is still being sent", async () => {
    const preferences = await freshPreferences();
    updateSettings.mockReturnValue(new Promise(() => {}));
    preferences.setHomeLayout(hideWelcome());
    getSettings.mockResolvedValue({ welcomeDismissed: false });
    await preferences.syncAccountSettings();
    expect(preferences.homeLayout.hidden).toEqual([HOME_SECTION.welcome]);
  });
});
