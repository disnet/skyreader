/** The camera: screen = world * zoom + offset. Not saved; each device keeps its own. */

import type { CanvasNode } from './model';

export const view = $state({ x: 0, y: 0, zoom: 1, width: 800, height: 600 });

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 3;

export function toWorld(sx: number, sy: number) {
  return { x: (sx - view.x) / view.zoom, y: (sy - view.y) / view.zoom };
}

export function viewCenter() {
  return toWorld(view.width / 2, view.height / 2);
}

export function zoomAt(sx: number, sy: number, factor: number) {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const w = toWorld(sx, sy);
  view.zoom = next;
  view.x = sx - w.x * next;
  view.y = sy - w.y * next;
}

export function fitTo(nodes: CanvasNode[], pad = 80) {
  if (nodes.length === 0) {
    view.x = view.width / 2;
    view.y = view.height / 2;
    view.zoom = 1;
    return;
  }
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.w));
  const maxY = Math.max(...nodes.map((n) => n.y + n.h));
  const zoom = Math.min(
    1.2,
    Math.max(MIN_ZOOM, Math.min((view.width - pad * 2) / (maxX - minX), (view.height - pad * 2) / (maxY - minY))),
  );
  view.zoom = zoom;
  view.x = (view.width - (maxX - minX) * zoom) / 2 - minX * zoom;
  view.y = (view.height - (maxY - minY) * zoom) / 2 - minY * zoom;
}
