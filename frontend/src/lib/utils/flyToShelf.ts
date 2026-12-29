import { prefersReducedMotion } from '$lib/utils/motion';

const MS = 520;

function onScreen(el: Element | null | undefined): DOMRect | null {
  const box = el?.getBoundingClientRect();
  if (!box || box.width === 0 || box.height === 0) return null;
  const { innerWidth, innerHeight } = window;
  const inside = box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
  return inside ? box : null;
}

/** A finished piece goes to the Shelf in the bar of places, so it's seen where it went. */
export function flyToShelf(key: string): void {
  if (typeof document === 'undefined' || !document.body.animate || prefersReducedMotion()) return;
  const shelf = [...document.querySelectorAll('nav a[href="/shelf"]')].find(onScreen);
  const to = onScreen(shelf);
  const open = document.querySelector('.reader-title');
  const lies = document.querySelector(`[data-lies="${CSS.escape(key)}"]`);
  const from = onScreen(open) ?? onScreen(lies);
  if (!shelf || !to || !from) return;

  const width = Math.min(from.width, 140);
  const picture = open ? null : lies?.querySelector<HTMLImageElement>('.top img, .cover-img');
  const card = document.createElement('div');
  card.setAttribute('aria-hidden', 'true');
  Object.assign(card.style, {
    position: 'fixed',
    zIndex: '1000',
    left: `${from.left + (from.width - width) / 2}px`,
    top: `${Math.max(from.top, 0)}px`,
    width: `${width}px`,
    height: `${width * 1.3}px`,
    border: '1px solid var(--color-border)',
    borderRadius: '6px',
    background: 'var(--color-bg) center / cover',
    pointerEvents: 'none',
  });
  if (picture?.src) card.style.backgroundImage = `url(${JSON.stringify(picture.src)})`;
  document.body.append(card);

  const at = card.getBoundingClientRect();
  const x = to.left + to.width / 2 - (at.left + at.width / 2);
  const y = to.top + to.height / 2 - (at.top + at.height / 2);
  const flight = card.animate(
    [
      { transform: 'none', opacity: 1 },
      { transform: `translate(${x}px, ${y}px) scale(0.12)`, opacity: 0.4 },
    ],
    { duration: MS, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' }
  );
  flight.onfinish = flight.oncancel = () => card.remove();
  flight.finished.then(
    () =>
      shelf.animate([{ scale: '1' }, { scale: '1.12' }, { scale: '1' }], {
        duration: 260,
        easing: 'ease-out',
      }),
    () => {}
  );
}
