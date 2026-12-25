import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPaginator } from '../../../../shared/reader/paginator';

/** Pages `width` wide over a flow `columns` columns long; `at` is a target `x` into the flow. */
function paginate(width: number, columns: number) {
  const viewport = document.createElement('div');
  const content = document.createElement('div');
  viewport.append(content);
  Object.defineProperty(viewport, 'clientWidth', { value: width });
  Object.defineProperty(viewport, 'clientHeight', { value: 600 });
  Object.defineProperty(content, 'scrollWidth', {
    get: () =>
      columns * (parseFloat(content.style.columnWidth) + parseFloat(content.style.columnGap)),
  });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => (run(0), 1));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
  const pager = createPaginator({ getViewportEl: () => viewport, getContentEl: () => content });
  const detach = pager.attach();
  const at = (x: number) => ({
    isConnected: true,
    getBoundingClientRect: () => new DOMRect(x, 0, 10, 10),
  });
  return { pager, at, stop: () => (detach?.(), pager.destroy()) };
}

afterEach(() => vi.unstubAllGlobals());

describe('pageOfElement', () => {
  it('finds the page of something partway across a column', () => {
    const { pager, at, stop } = paginate(600, 6);
    expect(pager.columns).toBe(1);
    const page = pager.pageStride;
    expect(pager.pageOfElement(at(0))).toBe(0);
    expect(pager.pageOfElement(at(590))).toBe(0);
    expect(pager.pageOfElement(at(page))).toBe(1);
    expect(pager.pageOfElement(at(page + 400))).toBe(1);
    stop();
  });

  it('counts something a little outside its column as in it', () => {
    const { pager, at, stop } = paginate(600, 6);
    expect(pager.pageOfElement(at(pager.pageStride - 5))).toBe(1);
    expect(pager.pageOfElement(at(-5))).toBe(0);
    stop();
  });

  it('keeps the right-hand column of a spread on its page', () => {
    const { pager, at, stop } = paginate(1200, 8);
    expect(pager.columns).toBe(2);
    const column = pager.pageStride / 2;
    expect(pager.pageOfElement(at(column))).toBe(0);
    expect(pager.pageOfElement(at(column + 400))).toBe(0);
    expect(pager.pageOfElement(at(2 * column))).toBe(1);
    stop();
  });
});
