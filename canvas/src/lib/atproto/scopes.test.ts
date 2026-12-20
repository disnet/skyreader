import { describe, expect, it } from 'vitest';
import { ALL_SCOPES, BASE_SCOPES, HIGHLIGHT_WRITE_SCOPES, SIGN_IN_SCOPES, grantsHighlightWrites } from './scopes';
import { CANVAS_COLLECTION } from '../nsid';

// The space declarations in the monorepo's root lexicons/: an auth server
// refuses a `space:` scope whose type it can't resolve, or that names a
// collection the declaration doesn't list.
type Declaration = { id: string; defs: { main: { type: string; collections: string[] } } };
const declared = new Map(
  Object.values(import.meta.glob<Declaration>('../../../../lexicons/app/skyreader/space/*.json', { eager: true, import: 'default' })).map((d) => [d.id, d.defs.main]),
);

describe('scopes', () => {
  it('found the space declarations', () => {
    expect(declared.size).toBeGreaterThan(0);
  });

  it('every app.skyreader space scope names a declared space and only its collections', () => {
    const spaces = ALL_SCOPES.filter((s) => s.startsWith('space:app.skyreader.'));
    expect(spaces.length).toBeGreaterThan(0);
    for (const scope of spaces) {
      const [type, query] = scope.slice('space:'.length).split('?');
      const decl = declared.get(type);
      expect(decl, type).toBeDefined();
      expect(decl!.type).toBe('space');
      for (const c of new URLSearchParams(query).getAll('collection')) expect(decl!.collections, `${type} ${c}`).toContain(c);
    }
  });

  it('never asks to write canvases to the public repo', () => {
    expect(SIGN_IN_SCOPES).toEqual(['atproto']);
    for (const s of ALL_SCOPES) expect(s.startsWith('repo:') && s.includes(CANVAS_COLLECTION)).toBe(false);
    expect(BASE_SCOPES.some((s) => s.startsWith('space:app.skyreader.space.canvases?'))).toBe(true);
  });
});

describe('grantsHighlightWrites', () => {
  it('is granted by the write scope Canvas asks for', () => {
    expect(grantsHighlightWrites(['atproto', ...HIGHLIGHT_WRITE_SCOPES].join(' '))).toBe(true);
  });
  it('is not granted by the read-only grant sign-in asks for', () => {
    expect(grantsHighlightWrites(BASE_SCOPES.join(' '))).toBe(false);
  });
  it('is not granted by a write grant on other collections only', () => {
    expect(grantsHighlightWrites('atproto space:app.skyreader.space.highlights?skey=self&collection=app.skyreader.highlight.meta')).toBe(false);
  });
  it('is granted by a grant on every space', () => {
    expect(grantsHighlightWrites('atproto space:*')).toBe(true);
  });
  it('is not granted with no scope', () => {
    expect(grantsHighlightWrites(undefined)).toBe(false);
  });
});
