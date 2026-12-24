import { onDestroy, untrack } from 'svelte';
import { createPaginator, type PaginatorParams } from '../../../../shared/reader/paginator';

interface PaginationParams extends PaginatorParams {
  // Read inside an effect so the layout recomputes when the content (or anything
  // else the caller wants to depend on, e.g. font size) changes.
  deps?: () => unknown;
}

/** The shared paginator (shared/reader/paginator.ts), with its page as Svelte state. */
export function usePagination(params: PaginationParams) {
  let currentPage = $state(0);
  let totalPages = $state(1);

  const paginator = createPaginator({
    getViewportEl: params.getViewportEl,
    getContentEl: params.getContentEl,
    isVertical: params.isVertical,
    onTurn: params.onTurn,
    onPageChange: (page, total) => {
      currentPage = page;
      totalPages = total;
      params.onPageChange?.(page, total);
    },
  });

  // Recompute whenever the viewport resizes or the caller's deps change.
  $effect(() => {
    params.deps?.();
    params.getViewportEl();
    params.getContentEl();
    return untrack(() => paginator.attach());
  });

  onDestroy(paginator.destroy);

  return {
    get currentPage() {
      return currentPage;
    },
    get totalPages() {
      return totalPages;
    },
    get pageStride() {
      return paginator.pageStride;
    },
    get offsetY() {
      return paginator.offsetY;
    },
    get columns() {
      return paginator.columns;
    },
    next: paginator.next,
    prev: paginator.prev,
    goToPage: paginator.goToPage,
    goToElement: paginator.goToElement,
    startDrag: paginator.startDrag,
    updateDrag: paginator.updateDrag,
    endDrag: paginator.endDrag,
    pageOfElement: paginator.pageOfElement,
    whenImagesSettled: paginator.whenImagesSettled,
    recalc: paginator.recalc,
  };
}
