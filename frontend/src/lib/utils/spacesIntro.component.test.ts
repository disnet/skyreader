// Named `.component.test.ts` for jsdom's localStorage.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  markSpacesGrantPending,
  clearUnsentAnswer,
  hasUnsentAnswer,
  joinSpaces,
  keepUnsentAnswer,
  shouldOfferSpacesIntro,
  spacesStartMessage,
  takeSpacesGrantPending,
  type SpacesStart,
} from './spacesIntro';

const none = { saves: false, subscriptions: false, highlights: false };

describe('shouldOfferSpacesIntro', () => {
  it('asks only while a space is missing and the reader has not answered', () => {
    const intro = { missing: ['saves' as const], dismissed: false };
    expect(shouldOfferSpacesIntro(intro)).toBe(true);
    expect(shouldOfferSpacesIntro({ ...intro, dismissed: true })).toBe(false);
    expect(shouldOfferSpacesIntro({ ...intro, missing: [] })).toBe(false);
    expect(shouldOfferSpacesIntro(null)).toBe(false);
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
