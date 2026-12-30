/**
 * How much of the window's foot an on-screen keyboard covers, in px, for a field that
 * stands there. Neither iOS nor Android moves a fixed element out of its way.
 */
export function useKeyboardInset(active: () => boolean) {
  let inset = $state(0);

  $effect(() => {
    const viewport = window.visualViewport;
    if (!active() || !viewport) return;
    const update = () => {
      // Zoomed in by pinching, less of the page shows with no keyboard up.
      const zoomed = viewport.scale > 1.01;
      const covered = window.innerHeight - viewport.height - viewport.offsetTop;
      inset = zoomed ? 0 : Math.max(0, Math.round(covered));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      inset = 0;
    };
  });

  return {
    get px() {
      return inset;
    },
  };
}
