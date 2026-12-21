import { describe, expect, it } from 'vitest';
import { MAX_BOOKMARK_TAG_LENGTH, normalizeBookmarkTag } from './bookmarkTag';

describe('normalizeBookmarkTag', () => {
  it('trims, drops leading #s and lowercases', () => {
    expect(normalizeBookmarkTag('  ##ToRead ')).toBe('toread');
    expect(normalizeBookmarkTag('# Reading List')).toBe('reading list');
  });

  it('refuses an empty tag', () => {
    expect(normalizeBookmarkTag('')).toBeNull();
    expect(normalizeBookmarkTag('  # ')).toBeNull();
  });

  it('refuses a tag over the backend limit', () => {
    expect(normalizeBookmarkTag('a'.repeat(MAX_BOOKMARK_TAG_LENGTH))).toBe(
      'a'.repeat(MAX_BOOKMARK_TAG_LENGTH)
    );
    expect(normalizeBookmarkTag('a'.repeat(MAX_BOOKMARK_TAG_LENGTH + 1))).toBeNull();
  });

  it('refuses a control character inside the tag', () => {
    expect(normalizeBookmarkTag('to\tread')).toBeNull();
    expect(normalizeBookmarkTag('to\u007fread')).toBeNull();
  });
});
