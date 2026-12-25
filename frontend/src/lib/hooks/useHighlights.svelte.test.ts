// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlight } from '$lib/types';

// No component around the hook here for it to clean up after.
vi.mock('svelte', () => ({ onDestroy: () => {} }));
vi.mock('$lib/services/marginHighlights', () => ({
  isHighlightOnMargin: () => false,
  marginRemovalBlocked: () => false,
  removeHighlightFromMargin: vi.fn(),
}));
vi.mock('$lib/stores/auth.svelte', () => ({ auth: {} }));
vi.mock('$lib/stores/blueskyComposer.svelte', () => ({}));
vi.mock('$lib/stores/marginPublishQueue.svelte', () => ({}));
vi.mock('$lib/stores/mentionLaneItems.svelte', () => ({}));
vi.mock('$lib/stores/sembleConnection.svelte', () => ({}));
vi.mock('$lib/workspace/bridge.svelte', () => ({}));

let highlights: Highlight[] = [];
vi.mock('$lib/stores/itemLabels.svelte', () => ({
  itemLabelsStore: {
    getHighlights: () => highlights,
    addHighlight: (_key: string, _type: string, h: Highlight) => highlights.push(h),
    removeHighlight: (_key: string, id: string) => {
      highlights = highlights.filter((h) => h.id !== id);
    },
  },
}));

const { useHighlights } = await import('./useHighlights.svelte');

let cleanup = () => {};
beforeEach(() => (highlights = []));
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function open(html: string) {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.append(el);
  let hook!: ReturnType<typeof useHighlights>;
  cleanup = $effect.root(() => {
    hook = useHighlights({
      contentEl: () => el,
      itemKey: () => 'item',
      itemType: () => 'saved' as never,
      enabled: () => true,
    });
  });
  hook.attach();
  const dblclick = (target: Element) => {
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    hook.applyHighlights();
  };
  return { el, hook, dblclick };
}

describe('highlighting a whole paragraph', () => {
  it('leaves the highlight on another paragraph that says the same', () => {
    const { el, dblclick } = open('<p>One.</p><p>* * *</p><p>Two.</p><p>* * *</p>');
    const [, first, , second] = el.querySelectorAll('p');
    dblclick(first);
    dblclick(second);
    expect(highlights).toHaveLength(2);
    dblclick(second);
    expect(highlights).toHaveLength(1);
    expect(first.querySelector('mark')).not.toBeNull();
    expect(second.querySelector('mark')).toBeNull();
  });

  it('makes nothing of a block with no text', () => {
    const { el, dblclick } = open('<figure><img alt="" /></figure><p>One.</p>');
    dblclick(el.querySelector('figure')!);
    expect(highlights).toEqual([]);
  });

  it('refuses one too long to keep, by its key too', () => {
    const { hook } = open(
      `<p>${'word '.repeat(1100)}</p><p>A paragraph of an ordinary length.</p>`
    );
    hook.toggleParagraphHighlight(0);
    expect(highlights).toEqual([]);
    hook.toggleParagraphHighlight(1);
    expect(highlights).toHaveLength(1);
    hook.toggleParagraphHighlight(1);
    expect(highlights).toEqual([]);
  });
});
