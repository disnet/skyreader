// Named `.component.test.ts` for jsdom's localStorage.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  markSpacesGrantPending,
  clearUnsentAnswer,
  hasUnsentAnswer,
  joinSpaces,
  keepUnsentAnswer,
  RECOMMENDED_CHOICES,
  shouldOfferSpacesIntro,
  spacesToGrant,
  switchedMessage,
  switchedToPrivate,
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

describe('shouldOfferSpacesIntro', () => {
  it('asks while a space is missing, once', () => {
    expect(shouldOfferSpacesIntro({ ...base, lacking: ['saves'] })).toBe(true);
    expect(shouldOfferSpacesIntro({ ...base, lacking: ['saves'], dismissed: true })).toBe(false);
    expect(shouldOfferSpacesIntro(base)).toBe(false);
    expect(shouldOfferSpacesIntro(null)).toBe(false);
  });

  it('asks a reader with a public choice, even with every space granted', () => {
    expect(shouldOfferSpacesIntro({ ...base, atmosphericSync: true })).toBe(true);
    expect(shouldOfferSpacesIntro({ ...base, backingProvider: 'semble' })).toBe(true);
  });

  it('offers a Margin-backed reader the switch, though their saves have no space to fill', () => {
    expect(shouldOfferSpacesIntro({ ...base, lacking: ['saves'], backingProvider: 'margin' })).toBe(
      true
    );
  });
});

describe('spacesToGrant', () => {
  const all = ['saves', 'subscriptions', 'highlights'] as const;

  it('asks for the feed list and saves spaces only once they would be private', () => {
    const intro = {
      ...base,
      lacking: [...all],
      atmosphericSync: true,
      backingProvider: 'semble' as const,
    };
    expect(spacesToGrant(intro, RECOMMENDED_CHOICES)).toEqual([...all]);
    expect(spacesToGrant(intro, { feedList: 'public', saves: 'public' })).toEqual(['highlights']);
    expect(spacesToGrant(intro, { feedList: 'private', saves: 'public' })).toEqual([
      'subscriptions',
      'highlights',
    ]);
  });

  it('asks for nothing already granted', () => {
    expect(spacesToGrant({ ...base, atmosphericSync: true }, RECOMMENDED_CHOICES)).toEqual([]);
  });
});

describe('switchedToPrivate', () => {
  it('names only what was public and now is not', () => {
    const intro = { ...base, atmosphericSync: true, backingProvider: 'margin' as const };
    expect(switchedToPrivate(intro, RECOMMENDED_CHOICES)).toEqual(['saves', 'subscriptions']);
    expect(switchedToPrivate(intro, { feedList: 'public', saves: 'private' })).toEqual(['saves']);
    expect(switchedToPrivate(base, RECOMMENDED_CHOICES)).toEqual([]);
  });

  it('says what changed without claiming the public copies are gone', () => {
    expect(switchedMessage(['subscriptions'], 'Semble')).toBe(
      'Your feed list no longer syncs publicly; what’s already on your account stays.'
    );
    expect(switchedMessage(['saves'], 'Semble')).toBe(
      'New saves stay private now; Semble keeps what it already has.'
    );
    expect(switchedMessage([], 'Semble')).toBeNull();
  });

  it('leaves just-unlinked saves out of the copy-over message', () => {
    const result = {
      started: { saves: true, subscriptions: true, highlights: false },
      missing: [],
    };
    expect(spacesStartMessage(result, false, ['saves'])).toBe(
      'Private backup on. Your feed list will copy over in the background.'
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
    markSpacesGrantPending('did:plc:a', ['subscriptions']);
    expect(takeSpacesGrantPending('did:plc:b')).toBeNull();
    expect(takeSpacesGrantPending('did:plc:a')).toEqual(['subscriptions']);
    expect(takeSpacesGrantPending('did:plc:a')).toBeNull();
  });

  it('reads the bare DID an older build kept', () => {
    localStorage.setItem('skyreader:spaces-intro-pending', 'did:plc:a');
    expect(takeSpacesGrantPending('did:plc:a')).toEqual([]);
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
