import { prefersReducedMotion } from './motion';

// The reader's page grows from the card it was opened from, and goes back to where
// it lies when it's left (the new desktop design). A card says which piece it is
// with `data-lies={key}`. What moves is a copy: the page itself is laid out in its
// place from the start, so finding the reader's place measures it as it's read.

const EASE = 'cubic-bezier(0.2, 0.8, 0.3, 1)';
const GROW_MS = 460;
/** How long after a click the page it opened may still come (its text is fetched first). */
const CLICK_MS = 4000;
/** How long the page beneath gets to show the card a page goes back to. */
const FIND_MS = 300;
/** A card this narrow is a piece closed to its spine: a page closes to it, and doesn't shrink. */
const SPINE_MAX = 60;

let clicked: { el: HTMLElement; at: number } | null = null;

/** Remember the card a click (or Enter) was on, in case it opens the page. */
export function noteClicked({ target }: Event) {
  const el = target instanceof Element ? target.closest<HTMLElement>('[data-lies]') : null;
  clicked = el ? { el, at: performance.now() } : null;
}

function onScreen(el: HTMLElement): DOMRect | null {
  if (!el.isConnected || el.closest('[data-page-copy]')) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
    return null;
  }
  return el.checkVisibility({ visibilityProperty: true }) ? r : null;
}

/** A row of spines may have been scrolled away from this one. */
function scrollToSpine(el: HTMLElement) {
  const row = el.parentElement;
  if (!row || el.offsetWidth > SPINE_MAX) return;
  const [at, view] = [el.getBoundingClientRect(), row.getBoundingClientRect()];
  row.scrollLeft += Math.min(0, at.left - view.left) + Math.max(0, at.right - view.right);
}

function cardFor(keys: string[]): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[data-lies]')].find((el) => {
    if (!keys.includes(el.dataset.lies!)) return false;
    scrollToSpine(el);
    return onScreen(el);
  });
}

function copyAt(rect: DOMRect, content: Node): HTMLElement {
  const copy = document.createElement('div');
  copy.dataset.pageCopy = '';
  copy.className = 'page-on-ground';
  copy.inert = true;
  copy.style.cssText = `position:fixed;z-index:63;overflow:hidden;pointer-events:none;transform-origin:0 0;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
  copy.append(content);
  return copy;
}

/** The page just opened: grow it out of the card that was clicked, if one was. */
export function growPage(page: HTMLElement, content: HTMLElement[]) {
  const from = clicked;
  clicked = null;
  if (prefersReducedMotion()) return;
  const card =
    from?.el.isConnected && performance.now() - from.at < CLICK_MS
      ? from.el.getBoundingClientRect()
      : null;
  if (!from || !card?.width) {
    for (const el of [page, ...content]) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    }
    return;
  }
  const to = page.getBoundingClientRect();
  const timing = { duration: GROW_MS, easing: EASE };
  const box = (r: DOMRect) => ({
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
  });
  page.animate([box(card), box(to)], timing);
  for (const el of content) {
    el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], timing);
  }
  const inner = from.el.cloneNode(true) as HTMLElement;
  // A spine is as big as the shelf it was in makes it.
  if (card.width <= SPINE_MAX) inner.style.cssText += ';width:100%;height:100%';
  const copy = copyAt(card, inner);
  document.body.append(copy);
  const scale = card.width > SPINE_MAX ? to.width / card.width : 1;
  copy
    .animate(
      [
        { opacity: 1 },
        {
          opacity: 0,
          transform: `translate(${to.left - card.left}px, ${to.top - card.top}px) scale(${scale})`,
        },
      ],
      { ...timing, duration: GROW_MS * 0.6 }
    )
    .finished.finally(() => copy.remove());
}

/** What of `el` is in view, as it's laid out; the rest is left out, however long. */
function copyInView(el: HTMLElement, view: DOMRect): HTMLElement {
  const box = el.getBoundingClientRect();
  if (box.height <= view.height || !el.children.length || el.matches('table, pre, svg')) {
    return el.cloneNode(true) as HTMLElement;
  }
  const copy = el.cloneNode(false) as HTMLElement;
  let started = false;
  for (const child of el.children) {
    if (!(child instanceof HTMLElement)) continue;
    const r = child.getBoundingClientRect();
    if (!r.height || r.bottom < view.top) continue;
    if (r.top > view.bottom) break;
    const part = copyInView(child, view);
    if (!started) {
      copy.style.height = `${box.height}px`;
      copy.style.paddingTop = `${r.top - box.top}px`;
      part.style.marginTop = '0';
      started = true;
    }
    copy.append(part);
  }
  return copy;
}

/** A copy of the page as it is now, to go back to its card once the reader is gone. */
export function copyPage(page: HTMLElement, content: HTMLElement): HTMLElement | null {
  if (prefersReducedMotion()) return null;
  const rect = page.getBoundingClientRect();
  const at = content.getBoundingClientRect();
  const inner = copyInView(content, rect);
  inner.querySelectorAll('iframe, video, audio').forEach((el) => el.remove());
  inner.style.cssText += `;position:absolute;margin:0;left:${at.left - rect.left}px;top:${at.top - rect.top}px;width:${at.width}px`;
  // Its padding comes from the reader's own rules, which don't reach the copy.
  const { boxSizing, maxWidth, paddingTop, paddingLeft, paddingRight } = getComputedStyle(content);
  Object.assign(inner.style, { boxSizing, maxWidth, paddingLeft, paddingRight });
  inner.style.paddingTop ||= paddingTop;
  const copy = copyAt(rect, inner);
  copy.style.background = 'var(--color-bg)';
  copy.style.borderRadius = getComputedStyle(page).borderRadius;
  copy.style.boxShadow = 'var(--shadow-ground)';
  return copy;
}

/** The reader has closed: take the page back to where it lies, or let it fade. */
export async function shrinkPage(copy: HTMLElement, keys: string[]) {
  document.body.append(copy);
  const from = copy.getBoundingClientRect();
  const until = performance.now() + FIND_MS;
  let card: HTMLElement | undefined;
  // The list goes back to where it was scrolled two frames after the reader closes.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  while (!(card = cardFor(keys)) && performance.now() < until) {
    await new Promise((done) => requestAnimationFrame(done));
  }
  const to = card && onScreen(card);
  const scale = to && to.width > SPINE_MAX ? to.width / from.width : 1;
  const motion = to
    ? copy.animate(
        [
          { clipPath: 'inset(0 0 0 0 round 18px)', opacity: 1 },
          { opacity: 1, offset: 0.6 },
          {
            transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`,
            clipPath: `inset(0 ${Math.max(0, from.width - to.width / scale)}px ${Math.max(0, from.height - to.height / scale)}px 0 round ${14 / scale}px)`,
            opacity: 0,
          },
        ],
        { duration: GROW_MS, easing: EASE }
      )
    : copy.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(24px)' }], {
        duration: 240,
        easing: EASE,
      });
  await motion.finished.catch(() => {});
  copy.remove();
}
