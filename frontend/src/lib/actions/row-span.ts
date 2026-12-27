/**
 * Keep a card's `grid-row` span at its own height, so that cards of different
 * heights pack under each other while staying in reading order. The grid needs
 * 1px rows, no row gap, and `align-items: start`; `gap` goes below each card.
 */
export function rowSpan(node: HTMLElement, gap: number) {
  const observer = new ResizeObserver(() => {
    node.style.gridRowEnd = `span ${Math.ceil(node.offsetHeight) + gap}`;
  });
  observer.observe(node);
  return { destroy: () => observer.disconnect() };
}
