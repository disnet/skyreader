import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount, type ComponentProps } from 'svelte';
import HighlightPopover from './HighlightPopover.svelte';

type Props = ComponentProps<typeof HighlightPopover>;
let app: Record<string, unknown> | undefined;

afterEach(() => {
  if (app) void unmount(app);
  app = undefined;
  document.body.innerHTML = '';
});

function open(props: Partial<Props> = {}) {
  const calls = {
    onClose: vi.fn(),
    onRemove: vi.fn(),
    onSaveNote: vi.fn(),
    onSaveToMargin: vi.fn(),
    onConnectOnSemble: vi.fn(),
    onPostToBluesky: vi.fn(),
    onDownloadImage: vi.fn(),
  };
  app = mount(HighlightPopover, {
    target: document.body,
    props: { mode: 'remove', anchorRect: new DOMRect(10, 10, 100, 20), ...calls, ...props },
  });
  flushSync();
  return calls;
}

const buttons = () => [
  ...document.querySelectorAll<HTMLButtonElement>('.highlight-popover button'),
];
const names = () =>
  buttons().map((b) => b.querySelector('.share-label, .btn-label')?.textContent ?? b.ariaLabel);
async function press(name: string) {
  buttons()[names().indexOf(name)].click();
  await tick();
  flushSync();
}

describe('HighlightPopover sharing', () => {
  it('keeps everything public behind Share', async () => {
    const calls = open();
    expect(names()).toEqual(['Note', 'Share', 'Remove highlight']);

    await press('Share');
    expect(names()).toEqual([
      'Share',
      'Publish to Margin',
      'Connect on Semble',
      'Post to Bluesky',
      'Download as image',
    ]);
    // Focus is on the list, not a choice: the next key press publishes nothing.
    expect(document.activeElement).toBe(document.querySelector('.highlight-popover'));
    expect(calls.onSaveToMargin).not.toHaveBeenCalled();

    await press('Publish to Margin');
    expect(calls.onSaveToMargin).toHaveBeenCalledOnce();
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it('says a published highlight is public, and does not offer to publish it again', async () => {
    open({ marginSaved: true });
    expect(document.querySelector('.popover-status')?.textContent?.trim()).toBe('Public');
    await press('Share');
    expect(names()).not.toContain('Publish to Margin');
    expect(document.body.textContent).toContain('Public on Margin');
  });

  it('ignores the second click of a double click on Share', async () => {
    const calls = open();
    await press('Share');
    const second = new MouseEvent('click', { bubbles: true, detail: 2 });
    buttons().at(-1)!.dispatchEvent(second);
    expect(calls.onDownloadImage).not.toHaveBeenCalled();
    expect(calls.onClose).not.toHaveBeenCalled();
  });

  it('goes back to the toolbar on Escape, then closes', async () => {
    const calls = open();
    await press('Share');
    const escape = (repeat = false) =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, repeat })
      );
    escape();
    await tick();
    escape(true);
    expect(names()).toContain('Note');
    expect(calls.onClose).not.toHaveBeenCalled();
    escape();
    expect(calls.onClose).toHaveBeenCalledOnce();
  });

  it('has no Share when there is nowhere to send it', () => {
    open({
      onSaveToMargin: undefined,
      onConnectOnSemble: undefined,
      onPostToBluesky: undefined,
      onDownloadImage: undefined,
    });
    expect(names()).toEqual(['Note', 'Remove highlight']);
  });

  it('offers the same on a selection with no steps, as in a PDF', async () => {
    const onHighlightToMargin = vi.fn();
    open({ mode: 'create', onHighlight: vi.fn(), onHighlightToMargin });
    expect(names()).toEqual(['Highlight', 'Add a note', 'Share']);
    await press('Share');
    expect(names()).not.toContain('Download as image');
    await press('Publish to Margin');
    expect(onHighlightToMargin).toHaveBeenCalledOnce();
  });
});
