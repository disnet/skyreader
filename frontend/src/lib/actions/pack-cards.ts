/** The grid's row height. Firefox stops at 10,000 rows, so not 1px. */
const ROW = 4;

/**
 * Pack a grid's cards under each other whatever their heights: each goes to the
 * shortest column, so they read across the page, with `gap` below it. A card
 * keeps its column when one grows (a passage opened, a site given more room) or
 * more are added at the end. The grid needs 4px rows, no row gap, and
 * `align-items: start`.
 */
export function packCards(grid: HTMLElement, gap: number) {
  let width = 0;
  let placed: { columns: number; cards: HTMLElement[]; at: number[] } | null = null;

  function pack() {
    const style = getComputedStyle(grid);
    // Behind the reader the page is another width, and it's what's measured on
    // the way back: keep what it had.
    if (style.visibility === 'hidden') return;
    const cards = [...grid.children] as HTMLElement[];
    if (grid.clientWidth !== width) {
      width = grid.clientWidth;
      // A card left in a column that no longer fits would still count as one.
      for (const card of cards) card.style.gridArea = '';
    }
    const heights = cards.map((card) => card.offsetHeight);
    const columns = style.gridTemplateColumns.split(' ').length;
    const kept =
      placed?.columns === columns && placed.cards.every((card, i) => card === cards[i])
        ? placed.at
        : [];
    const ends: number[] = Array(columns).fill(1);
    const at = cards.map((card, i) => {
      const column = kept[i] ?? ends.indexOf(Math.min(...ends));
      const rows = Math.ceil((heights[i] + gap) / ROW);
      card.style.gridArea = `${ends[column]} / ${column + 1} / span ${rows}`;
      ends[column] += rows;
      return column;
    });
    placed = { columns, cards, at };
  }

  const sizes = new ResizeObserver(pack);
  const watch = () => {
    sizes.disconnect();
    for (const card of grid.children) sizes.observe(card);
  };
  // Cards added, taken away or put in another order.
  const changes = new MutationObserver(() => {
    watch();
    pack();
  });
  changes.observe(grid, { childList: true });
  watch();
  // At once, so that a scroll restored on the way back has the page's height.
  pack();

  return {
    destroy() {
      sizes.disconnect();
      changes.disconnect();
    },
  };
}
