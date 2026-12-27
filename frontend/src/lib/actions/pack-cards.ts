/** The grid's row height. Firefox stops at 10,000 rows, so not 1px. */
const ROW = 4;

/**
 * Pack a grid's cards under each other whatever their heights, in reading
 * order: each one spans the rows it covers, with `gap` below it. The grid needs
 * 4px rows, no row gap, and `align-items: start`.
 */
export function packCards(grid: HTMLElement, gap: number) {
  const cards = () => [...grid.children] as HTMLElement[];

  function pack() {
    // Behind the reader the page is another width, and it's what's measured on
    // the way back: keep what it had.
    if (getComputedStyle(grid).visibility === 'hidden') return;
    const all = cards();
    const heights = all.map((card) => card.offsetHeight);
    all.forEach((card, i) => {
      card.style.gridRowEnd = `span ${Math.ceil((heights[i] + gap) / ROW)}`;
    });
  }

  const sizes = new ResizeObserver(pack);
  const watch = () => cards().forEach((card) => sizes.observe(card));
  const added = new MutationObserver(watch);
  added.observe(grid, { childList: true });
  watch();
  // At once, so that a scroll restored on the way back has the page's height.
  pack();

  return {
    destroy() {
      sizes.disconnect();
      added.disconnect();
    },
  };
}
