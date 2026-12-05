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
  takeSpacesGrantPending,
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
      'Private backup on. Your saves, feed list and highlights will copy over in the background.'
    );
    expect(spacesStartMessage(result({ highlights: true }), false)).toBe(
      'Private backup on. Your highlights will copy over in the background.'
    );
  });

  it('says so when the account could not allow it', () => {
    expect(spacesStartMessage(result({}), true)).toMatch(/can’t keep private backups yet/);
    expect(spacesStartMessage(null, true)).toMatch(/can’t keep private backups yet/);
  });

  it('says nothing when the reader declined', () => {
    expect(spacesStartMessage(result({}), false)).toBeNull();
    expect(spacesStartMessage(null, false)).toBeNull();
  });
});

describe('grant pending', () => {
  beforeEach(() => localStorage.clear());

  it('is taken once, by the account that asked', () => {
    markSpacesGrantPending('did:plc:a');
    expect(takeSpacesGrantPending('did:plc:b')).toBe(false);
    expect(takeSpacesGrantPending('did:plc:a')).toBe(true);
    expect(takeSpacesGrantPending('did:plc:a')).toBe(false);
  });

  it('reads the bare DID an older build kept', () => {
    localStorage.setItem('skyreader:spaces-intro-pending', 'did:plc:a');
    expect(takeSpacesGrantPending('did:plc:a')).toBe(true);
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
