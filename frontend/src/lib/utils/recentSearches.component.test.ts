import { beforeEach, describe, expect, it } from 'vitest';
import { clearStoredSearches, readSearches, withSearch, writeSearches } from './recentSearches';

describe('recent searches', () => {
  beforeEach(() => localStorage.clear());

  it('puts the newest first, once however it was capitalized, and keeps five', () => {
    expect(withSearch(['tides', 'Bread'], ' bread ')).toEqual(['bread', 'tides']);
    expect(withSearch(['a', 'b', 'c', 'd', 'e'], 'f')).toEqual(['f', 'a', 'b', 'c', 'd']);
    expect(withSearch(['a'], '  ')).toEqual(['a']);
  });

  it('keeps each account’s apart, and signing out clears them all', () => {
    writeSearches('did:one', ['tides']);
    writeSearches('did:two', ['bread']);
    expect(readSearches('did:one')).toEqual(['tides']);
    clearStoredSearches();
    expect(readSearches('did:two')).toEqual([]);
  });

  it('reads nothing from what it can’t parse', () => {
    localStorage.setItem('skyreader-recent-searches:did:one', '{oops');
    expect(readSearches('did:one')).toEqual([]);
  });
});
