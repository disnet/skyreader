// Named `.component.test.ts` for jsdom's localStorage.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  markSpacesGrantPending,
  clearUnsentAnswer,
  hasUnsentAnswer,
  joinSpaces,
  keepUnsentAnswer,
  shouldAskForSpaces,
  type SpacesIntro,
  spacesStartMessage,
  spacesGrantPending,
  clearSpacesGrantPending,
  currentChoices,
  hasPublicChoice,
  grantedSpaces,
  dialogGroups,
  shouldShowSpacesDialog,
  switchedToPublic,
  switchedMessage,
  switchedToPrivate,
  type SpacesStart,
} from './spacesIntro';

const none = { saves: false, subscriptions: false, highlights: false };

const base: SpacesIntro = {
  lacking: [],
  dismissed: false,
  atmosphericSync: false,
  backingProvider: 'skyreader',
};

describe('shouldAskForSpaces', () => {
  it('asks while a space is missing, until dismissed', () => {
    expect(shouldAskForSpaces({ ...base, lacking: ['saves'] })).toBe(true);
    expect(shouldAskForSpaces({ ...base, lacking: ['saves'], dismissed: true })).toBe(false);
    expect(shouldAskForSpaces(null)).toBe(false);
  });

  it('asks nothing once every space is granted, public choices or not', () => {
    expect(shouldAskForSpaces(base)).toBe(false);
    expect(shouldAskForSpaces({ ...base, atmosphericSync: true, backingProvider: 'semble' })).toBe(
      false
    );
  });
});

describe('the dialog after allowing', () => {
  it('opens for every reader whose grant came back with a space, public or not', () => {
    expect(shouldShowSpacesDialog(base)).toBe(true);
    expect(shouldShowSpacesDialog({ ...base, lacking: ['subscriptions'] })).toBe(true);
    expect(shouldShowSpacesDialog({ ...base, atmosphericSync: true })).toBe(true);
    expect(shouldShowSpacesDialog(null)).toBe(false);
  });

  it('stays shut with nothing public and no space granted', () => {
    const none: SpacesIntro = { ...base, lacking: ['saves', 'subscriptions', 'highlights'] };
    expect(grantedSpaces(none)).toEqual([]);
    expect(shouldShowSpacesDialog(none)).toBe(false);
    expect(grantedSpaces({ ...base, lacking: ['highlights'] })).toEqual(['saves', 'subscriptions']);
  });
});

describe('the public options after allowing', () => {
  it('offers each group whose space came back, public or not', () => {
    expect(dialogGroups(base)).toEqual({ feedList: true, saves: true });
    expect(dialogGroups({ ...base, lacking: ['saves'] })).toEqual({
      feedList: true,
      saves: false,
    });
  });

  it('names only what switches from private to public', () => {
    expect(switchedToPublic(base, { feedList: 'public', saves: 'public' })).toEqual([
      'saves',
      'subscriptions',
    ]);
    expect(switchedToPublic(base, { feedList: 'private', saves: 'private' })).toEqual([]);
    const both = { ...base, atmosphericSync: true, backingProvider: 'semble' as const };
    expect(switchedToPublic(both, { feedList: 'public', saves: 'public' })).toEqual([]);
  });

  it('says when the feed list was made public', () => {
    expect(switchedMessage([], '', ['subscriptions'])).toBe('Your feed list is public now.');
  });
});

describe('the choices after allowing', () => {
  it('offers only what is public, opening on it', () => {
    expect(hasPublicChoice(base)).toBe(false);
    expect(hasPublicChoice(null)).toBe(false);
    const both = { ...base, atmosphericSync: true, backingProvider: 'semble' as const };
    expect(hasPublicChoice(both)).toBe(true);
    expect(currentChoices(both)).toEqual({ feedList: 'public', saves: 'public' });
  });

  it('names only what switches from public to private', () => {
    const syncOn = { ...base, atmosphericSync: true };
    expect(switchedToPrivate(syncOn, { feedList: 'private', saves: 'private' })).toEqual([
      'subscriptions',
    ]);
    expect(switchedToPrivate(syncOn, { feedList: 'public', saves: 'private' })).toEqual([]);
  });

  it('says what changed without claiming the public copies are gone', () => {
    expect(switchedMessage(['saves'], 'Semble')).toBe(
      'Only you can see your saves here now. The collection on Semble stays public.'
    );
    expect(switchedMessage([], 'Semble')).toBeNull();
  });
});

describe('joinSpaces', () => {
  it('names what the grant would move, in a fixed order', () => {
    expect(joinSpaces(['highlights', 'saves', 'subscriptions'])).toBe(
      'saves, feed list and highlights'
    );
    expect(joinSpaces(['highlights', 'saves'])).toBe('saves and highlights');
    expect(joinSpaces(['subscriptions'])).toBe('feed list');
  });
});

describe('spacesStartMessage', () => {
  const result = (started: Partial<SpacesStart['started']>): SpacesStart => ({
    started: { ...none, ...started },
    missing: [],
  });

  it('names what started', () => {
    expect(
      spacesStartMessage(result({ saves: true, subscriptions: true, highlights: true }), false)
    ).toBe(
      'Your private space is on. Your saves, feed list and highlights will copy over in the background.'
    );
    expect(spacesStartMessage(result({ highlights: true }), false)).toBe(
      'Your private space is on. Your highlights will copy over in the background.'
    );
  });

  it('says so when the account could not allow it', () => {
    expect(spacesStartMessage(result({}), true)).toMatch(/doesn’t support a private space yet/);
    expect(spacesStartMessage(null, true)).toMatch(/doesn’t support a private space yet/);
  });

  it('says nothing when the reader declined', () => {
    expect(spacesStartMessage(result({}), false)).toBeNull();
    expect(spacesStartMessage(null, false)).toBeNull();
  });
});

describe('grant pending', () => {
  beforeEach(() => localStorage.clear());

  it('belongs to the account that asked, until cleared', () => {
    markSpacesGrantPending('did:plc:a');
    expect(spacesGrantPending('did:plc:b')).toBe(false);
    expect(spacesGrantPending('did:plc:a')).toBe(true);
    // Kept until the reader has chosen and the backup started.
    expect(spacesGrantPending('did:plc:a')).toBe(true);
    clearSpacesGrantPending();
    expect(spacesGrantPending('did:plc:a')).toBe(false);
  });

  it('reads the bare DID an older build kept', () => {
    localStorage.setItem('skyreader:spaces-intro-pending', 'did:plc:a');
    expect(spacesGrantPending('did:plc:a')).toBe(true);
  });
});

describe('an answer sent while offline', () => {
  beforeEach(() => localStorage.clear());

  it('is kept for its account until sent', () => {
    keepUnsentAnswer('did:plc:a');
    expect(hasUnsentAnswer('did:plc:a')).toBe(true);
    expect(hasUnsentAnswer('did:plc:b')).toBe(false);
    clearUnsentAnswer();
    expect(hasUnsentAnswer('did:plc:a')).toBe(false);
  });
});
