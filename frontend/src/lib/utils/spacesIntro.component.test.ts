// Named `.component.test.ts` for jsdom's localStorage.

import { describe, it, expect, beforeEach } from 'vitest';
import {
  markSpacesGrantPending,
  shouldOfferSpacesIntro,
  spacesIntroItems,
  spacesStartMessage,
  takeSpacesGrantPending,
  type SpacesStart,
} from './spacesIntro';

const none = { saves: false, subscriptions: false, highlights: false };

describe('shouldOfferSpacesIntro', () => {
  it('asks only while a space is missing and the reader has not answered', () => {
    const intro = { missing: ['saves' as const], dismissed: false, atmosphericSync: false };
    expect(shouldOfferSpacesIntro(intro)).toBe(true);
    expect(shouldOfferSpacesIntro({ ...intro, dismissed: true })).toBe(false);
    expect(shouldOfferSpacesIntro({ ...intro, missing: [] })).toBe(false);
    expect(shouldOfferSpacesIntro(null)).toBe(false);
  });
});

describe('spacesIntroItems', () => {
  it('leaves the feed list out when Atmospheric sync already keeps it', () => {
    expect(spacesIntroItems({ atmosphericSync: false })).toBe('saves, feed list and highlights');
    expect(spacesIntroItems({ atmosphericSync: true })).toBe('saves and highlights');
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
