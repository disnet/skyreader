/** What a tap connects to, while connecting by touch. */

import { GROUP_HEADER, isFrame, type CanvasNode } from './model';

/**
 * The card or group a tap at `at` means to connect `from` to, or nothing when it misses.
 * `ordered` is back to front. `pressed` is the card whose element was tapped, since
 * a card's name or open notes stand outside its box.
 *
 * Anywhere on a group will do, except on the ones `from` is in: their open space is
 * just the space around it, so only their title counts. Tapping `from` itself is a miss.
 */
export function tapTarget(ordered: CanvasNode[], from: string, at: { x: number; y: number }, pressed?: string): CanvasNode | undefined {
  const byId = new Map(ordered.map((n) => [n.id, n]));
  const hit =
    (pressed ? byId.get(pressed) : undefined) ??
    ordered.findLast((n) => at.x >= n.x && at.x <= n.x + n.w && at.y >= n.y && at.y <= n.y + n.h);
  if (!hit || hit.id === from) return undefined;
  if (!isFrame(hit) || at.y <= hit.y + GROUP_HEADER) return hit;
  const seen = new Set<string>();
  for (let p = byId.get(from)?.parent; p && !seen.has(p); p = byId.get(p)?.parent) {
    if (p === hit.id) return undefined;
    seen.add(p);
  }
  return hit;
}
