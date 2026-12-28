// Named `.component.test.ts` so it runs in the project that compiles runes.
//
// The passages on the new design's Home: which are up, and what Another brings.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const DAY = 86_400_000;
const labels = vi.hoisted(() => ({
  allHighlights: [] as unknown[],
  markHighlightReviewed: vi.fn(async () => {}),
}));
vi.mock('./itemLabels.svelte', () => ({ itemLabelsStore: labels }));
vi.mock('./preferences.svelte', () => ({ preferences: { highlightReviewCount: 5 } }));

/** One highlight each, by id and how many days ago it was last seen or made. */
async function storeWith(ages: Record<string, number>) {
  labels.allHighlights = Object.entries(ages).map(([id, days]) => ({
    itemKey: `https://a.example/${id}`,
    itemType: 'saved',
    highlight: {
      id,
      createdAt: Date.now() - days * DAY,
      ...(days >= 1 ? { lastReviewedAt: Date.now() - days * DAY } : {}),
      selector: { type: 'TextQuoteSelector', exact: id },
    },
  }));
  vi.resetModules();
  const { highlightReviewStore: store } = await import('./highlightReview.svelte');
  const up = (showing = 3) => store.passages.slice(0, showing).map((p) => p.highlight.id);
  const another = (id: string, showing = 3) =>
    store.another(
      store.passages.find((p) => p.highlight.id === id)!,
      showing
    );
  return { up, another };
}

describe('Home’s passages', () => {
  beforeEach(() => vi.clearAllMocks());

  it('are the ones seen longest ago', async () => {
    const { up } = await storeWith({ a: 50, b: 40, c: 30, d: 20 });
    expect(up()).toEqual(['a', 'b', 'c']);
  });

  it('are topped up with today’s when there are few older ones', async () => {
    const { up, another } = await storeWith({ old: 9, x: 0.1, y: 0.2, z: 0.3 });
    expect(up()).toHaveLength(3);
    expect(up()[0]).toBe('old');
    const [, second, third] = up();
    another('old');
    expect(up()).toHaveLength(3);
    expect(up()).not.toContain('old');
    expect(up().slice(1)).toEqual([second, third]);
  });

  it('change one at a time, through them all before any comes round again', async () => {
    const { up, another } = await storeWith({ a: 50, b: 40, c: 30, d: 20, e: 10 });
    another('b');
    expect(up()).toEqual(['a', 'd', 'c']);
    another('d');
    expect(up()).toEqual(['a', 'e', 'c']);
    another('e');
    expect(up()).toEqual(['a', 'b', 'c']);
    expect(labels.markHighlightReviewed).toHaveBeenCalledTimes(3);
  });

  it('don’t bring back one just replaced when there’s room for more', async () => {
    const { up, another } = await storeWith({ a: 50, b: 40, c: 30, d: 20 });
    another('a', 2);
    expect(up(2)).toEqual(['c', 'b']);
    expect(up()).toEqual(['c', 'b', 'd']);
  });
});
