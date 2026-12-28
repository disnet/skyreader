/** Between cards, both ways: `.packed` in app.css has it too. */
const GAP = 16;

/**
 * Pack cards of different heights into as many columns as fit, for the new
 * desktop design (`.packed` in app.css draws it; elsewhere this changes nothing).
 * Each card goes to the shortest column, so they read across the page, and keeps
 * its column when one grows (a passage opened, a site given more room) or more
 * are added at the end. Placed by hand, as a grid's rows run out in Firefox.
 */
export function packCards(list: HTMLElement, minWidthRem: number) {
  let placed: { columns: number; cards: HTMLElement[]; at: number[] } | null = null;

  function pack() {
    // Behind the reader the page is another width, and it's what's measured on
    // the way back: keep what it had.
    if (getComputedStyle(list).visibility === 'hidden') return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const columns = Math.max(1, Math.floor((list.clientWidth + GAP) / (minWidthRem * rem + GAP)));
    list.style.setProperty('--columns', String(columns));
    const cards = [...list.children] as HTMLElement[];
    const heights = cards.map((card) => card.getBoundingClientRect().height);
    const kept =
      placed?.columns === columns && placed.cards.every((card, i) => card === cards[i])
        ? placed.at
        : [];
    const ends: number[] = Array(columns).fill(0);
    const at = cards.map((card, i) => {
      const column = kept[i] ?? ends.indexOf(Math.min(...ends));
      card.style.setProperty('--column', String(column));
      card.style.setProperty('--top', `${ends[column]}px`);
      ends[column] += heights[i] + GAP;
      return column;
    });
    list.style.setProperty('--height', `${Math.max(...ends)}px`);
    placed = { columns, cards, at };
  }

  const sizes = new ResizeObserver(pack);
  const watch = () => {
    sizes.disconnect();
    sizes.observe(list);
    for (const card of list.children) sizes.observe(card);
  };
  // Cards added, taken away or put in another order.
  const changes = new MutationObserver(() => {
    watch();
    pack();
  });
  changes.observe(list, { childList: true });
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
