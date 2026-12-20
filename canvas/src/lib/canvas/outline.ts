/**
 * The canvas as an outline: groups and frames with their members nested
 * under them, each level in reading order (rows top to bottom, left to right
 * within a row), and each item's connections listed under it.
 * Pure functions, so the shape can be tested without a browser.
 */

import { connectionType, isDirected } from './connectionTypes';
import type { CanvasEdge, CanvasNode } from './model';

export interface OutlineItem {
  node: CanvasNode;
  children: OutlineItem[];
  /** Connections that start here (undirected ones are listed under their first end). */
  links: CanvasEdge[];
}

/**
 * Reading order: take nodes by their middle from the top down; a node joins
 * the current row when it and the row's first node each have their middle
 * within the other's height (so a row of cards that don't line up exactly
 * still reads left to right, but a tall item doesn't swallow the rows beside it).
 */
export function readingOrder<T extends { x: number; y: number; w: number; h: number }>(nodes: T[]): T[] {
  const mid = (n: T) => n.y + n.h / 2;
  const byMid = [...nodes].sort((a, b) => mid(a) - mid(b) || a.x - b.x);
  const rows: T[][] = [];
  for (const n of byMid) {
    const row = rows[rows.length - 1];
    if (row && mid(n) <= row[0].y + row[0].h && mid(row[0]) >= n.y) row.push(n);
    else rows.push([n]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x || a.y - b.y));
}

export function buildOutline(nodes: CanvasNode[], edges: CanvasEdge[]): OutlineItem[] {
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<string | undefined, CanvasNode[]>();
  for (const n of nodes) {
    // A parent that isn't drawn (gone, or a kind this build doesn't know) leaves the node at the top.
    const p = n.parent && ids.has(n.parent) && n.parent !== n.id ? n.parent : undefined;
    const list = kids.get(p);
    if (list) list.push(n);
    else kids.set(p, [n]);
  }
  const links = new Map<string, CanvasEdge[]>();
  for (const e of edges) {
    if (!ids.has(e.from)) continue;
    const list = links.get(e.from);
    if (list) list.push(e);
    else links.set(e.from, [e]);
  }
  const seen = new Set<string>();
  const item = (node: CanvasNode): OutlineItem => {
    seen.add(node.id);
    return { node, children: level(node.id), links: links.get(node.id) ?? [] };
  };
  const level = (parent: string | undefined): OutlineItem[] =>
    readingOrder((kids.get(parent) ?? []).filter((n) => !seen.has(n.id))).map(item);
  const out = level(undefined);
  // Parents that loop back on each other never reach the top: list them there anyway.
  for (const n of readingOrder(nodes)) if (!seen.has(n.id)) out.push(item(n));
  return out;
}

/** How many items the outline holds, at every depth. */
export function outlineSize(items: OutlineItem[]): number {
  return items.reduce((s, i) => s + 1 + outlineSize(i.children), 0);
}

/** What a connection says, as read from its first end: "Supports", "→", or its own label. */
export function linkVerb(e: CanvasEdge): string {
  const label = e.label?.trim();
  const type = connectionType(e.connectionType)?.name;
  return label || type || (isDirected(e) ? 'Leads to' : 'Related');
}

/** One line of text: runs of whitespace (newlines included) become one space. */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The outline as a Markdown list, for pasting elsewhere. `label` gives each
 * node's text; connections follow their item as "→ Supports: Other title".
 */
export function outlineMarkdown(
  name: string,
  items: OutlineItem[],
  label: (id: string) => { title: string; isGroup: boolean },
): string {
  const lines = [`# ${oneLine(name)}`, ''];
  const walk = (list: OutlineItem[], depth: number) => {
    for (const item of list) {
      const pad = '  '.repeat(depth);
      const l = label(item.node.id);
      const title = oneLine(l.title);
      lines.push(`${pad}- ${l.isGroup ? `**${title}**` : title}`);
      for (const a of item.node.notes ?? []) if (a.text.trim() && !a.resolved) lines.push(`${pad}  - Note: ${oneLine(a.text)}`);
      for (const e of item.links) {
        const arrow = isDirected(e) ? '→' : '—';
        const note = e.note?.trim() ? ` (${oneLine(e.note)})` : '';
        lines.push(`${pad}  - ${arrow} ${linkVerb(e)}: ${oneLine(label(e.to).title)}${note}`);
      }
      walk(item.children, depth + 1);
    }
  };
  walk(items, 0);
  return lines.join('\n') + '\n';
}
