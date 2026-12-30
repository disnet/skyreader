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
      inset = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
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
