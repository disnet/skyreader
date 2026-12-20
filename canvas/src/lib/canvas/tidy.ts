/**
 * Tidy up: line messy cards up in rows, keeping their sizes and roughly the
 * order you'd read them in. Pure functions, so they can be tested without a browser.
 */

import { GROUP_HEADER, GROUP_PAD, isFrame, withMembers, type CanvasNode, type Rect } from './model';

export const TIDY_GAP = 24;

type Box = Rect & { id: string };

/**
 * Boxes in reading order: top to bottom in rows, left to right within a row.
 * A box joins the row above when its top is above that row's middle.
 */
export function readingOrder<T extends Rect>(boxes: T[]): T[] {
  const byTop = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: T[][] = [];
  let bottom = -Infinity;
  for (const b of byTop) {
    const row = rows[rows.length - 1];
    if (row && b.y < bottom) {
      row.push(b);
    } else {
      rows.push([b]);
    }
    const r = rows[rows.length - 1];
    // The row reaches down to the middle of its shortest box.
    bottom = Math.min(...r.map((x) => x.y + x.h / 2));
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x - b.x));
}

/**
 * Place boxes left to right in rows, starting at `origin`, wrapping when a row
 * would pass a width chosen to make the whole roughly square in count
 * (about √n per row). Returns each box's new top-left and the size of the lot.
 */
export function rowLayout(
  boxes: { w: number; h: number }[],
  origin: { x: number; y: number },
  gap = TIDY_GAP,
): { positions: { x: number; y: number }[]; size: { w: number; h: number } } {
  if (!boxes.length) return { positions: [], size: { w: 0, h: 0 } };
  const perRow = Math.ceil(Math.sqrt(boxes.length));
  const avgW = boxes.reduce((s, b) => s + b.w, 0) / boxes.length;
  const maxW = Math.max(...boxes.map((b) => b.w));
  const limit = Math.max(maxW, perRow * avgW + (perRow - 1) * gap);
  const positions: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  let width = 0;
  for (const b of boxes) {
    if (x > 0 && x + b.w > limit + 0.5) {
      y += rowH + gap;
      x = 0;
      rowH = 0;
    }
    positions.push({ x: origin.x + x, y: origin.y + y });
    width = Math.max(width, x + b.w);
    rowH = Math.max(rowH, b.h);
    x += b.w + gap;
  }
  return { positions, size: { w: width, h: y + rowH } };
}

/** What tidying changes: new geometry for each node that moves or resizes. */
export type TidyPlan = Map<string, Partial<Rect>>;

type TidyTarget =
  | { kind: 'frame'; frame: CanvasNode; members: CanvasNode[] }
  | { kind: 'sets'; sets: { parent: string | undefined; set: CanvasNode[] }[] };

/**
 * What a tidy-up of `ids` lays out, or null when there's nothing to tidy:
 * - one frame (a group or collection): what's directly inside it;
 * - several nodes: the chosen ones that aren't carried by another chosen
 *   frame, in sets of siblings (cards in different groups stay in their own).
 */
export function tidyTarget(ids: string[], nodes: CanvasNode[]): TidyTarget | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chosen = ids.map((id) => byId.get(id)).filter((n): n is CanvasNode => !!n);
  if (chosen.length === 1) {
    const frame = chosen[0];
    if (!isFrame(frame)) return null;
    const members = nodes.filter((n) => n.parent === frame.id);
    return members.length ? { kind: 'frame', frame, members } : null;
  }
  const chosenIds = new Set(chosen.map((n) => n.id));
  const carried = (n: CanvasNode) => {
    const seen = new Set<string>();
    for (let p = n.parent; p && !seen.has(p); p = byId.get(p)?.parent) {
      if (chosenIds.has(p)) return true;
      seen.add(p);
    }
    return false;
  };
  const byParent = new Map<string | undefined, CanvasNode[]>();
  for (const n of chosen) {
    if (carried(n)) continue;
    const p = n.parent && byId.has(n.parent) ? n.parent : undefined;
    byParent.set(p, [...(byParent.get(p) ?? []), n]);
  }
  const sets = [...byParent].filter(([, set]) => set.length >= 2).map(([parent, set]) => ({ parent, set }));
  return sets.length ? { kind: 'sets', sets } : null;
}

/**
 * Plan a tidy-up of `ids` (see tidyTarget). A frame is fitted around its
 * laid-out members; a set of siblings is laid out from its top-left corner.
 * Frames that move carry their members. Frames holding what moved grow, never
 * shrink, so their members stay inside. Returns null when there's nothing to do.
 */
export function planTidy(ids: string[], nodes: CanvasNode[]): TidyPlan | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  // Working copy of every node's geometry; the plan is what differs at the end.
  const geo = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y, w: n.w, h: n.h }]));

  const moveTo = (n: CanvasNode, to: { x: number; y: number }) => {
    const g = geo.get(n.id)!;
    const dx = to.x - g.x;
    const dy = to.y - g.y;
    if (!dx && !dy) return;
    for (const id of withMembers([n.id], nodes)) {
      const m = geo.get(id)!;
      m.x += dx;
      m.y += dy;
    }
  };
  const arrange = (set: CanvasNode[], origin: { x: number; y: number }) => {
    const ordered = readingOrder(set.map((n) => ({ ...geo.get(n.id)!, id: n.id }) as Box));
    const { positions, size } = rowLayout(ordered, origin);
    ordered.forEach((b, i) => moveTo(byId.get(b.id)!, positions[i]));
    return size;
  };

  const target = tidyTarget(ids, nodes);
  if (!target) return null;
  /** Containers whose contents changed, innermost first, to grow afterwards. */
  const touched: string[] = [];
  if (target.kind === 'frame') {
    const { frame, members } = target;
    const size = arrange(members, { x: frame.x + GROUP_PAD, y: frame.y + GROUP_HEADER });
    const g = geo.get(frame.id)!;
    g.w = size.w + GROUP_PAD * 2;
    g.h = GROUP_HEADER + size.h + GROUP_PAD;
    if (frame.parent) touched.push(frame.parent);
  } else {
    for (const { parent, set } of target.sets) {
      const origin = {
        x: Math.min(...set.map((n) => geo.get(n.id)!.x)),
        y: Math.min(...set.map((n) => geo.get(n.id)!.y)),
      };
      arrange(set, origin);
      if (parent) touched.push(parent);
    }
  }

  // Grow each container (and the ones holding it) to fit its members again.
  const seen = new Set<string>();
  const depth = (id: string) => {
    let d = 0;
    const s = new Set<string>();
    for (let p = byId.get(id)?.parent; p && !s.has(p); p = byId.get(p)?.parent) {
      s.add(p);
      d++;
    }
    return d;
  };
  const queue = [...touched];
  for (let i = 0; i < queue.length; i++) {
    const p = byId.get(queue[i])?.parent;
    if (p && byId.has(p) && !queue.includes(p)) queue.push(p);
  }
  queue.sort((a, b) => depth(b) - depth(a));
  for (const id of queue) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    const members = nodes.filter((n) => n.parent === id).map((n) => geo.get(n.id)!);
    if (!members.length) continue;
    const f = geo.get(id)!;
    const left = Math.min(f.x, ...members.map((m) => m.x - GROUP_PAD));
    const top = Math.min(f.y, ...members.map((m) => m.y - GROUP_HEADER));
    const right = Math.max(f.x + f.w, ...members.map((m) => m.x + m.w + GROUP_PAD));
    const bottom = Math.max(f.y + f.h, ...members.map((m) => m.y + m.h + GROUP_PAD));
    Object.assign(f, { x: left, y: top, w: right - left, h: bottom - top });
  }

  const plan: TidyPlan = new Map();
  for (const n of nodes) {
    const g = geo.get(n.id)!;
    const patch: Partial<Rect> = {};
    for (const k of ['x', 'y', 'w', 'h'] as const) if (Math.round(g[k]) !== Math.round(n[k])) patch[k] = Math.round(g[k]);
    if (Object.keys(patch).length) plan.set(n.id, patch);
  }
  return plan;
}
