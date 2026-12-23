/**
 * Undo and redo for the open canvas.
 *
 * Every edit goes through the store's touch(), which tells us. Edits close
 * together become one step: a step stays open while a pointer is held (a drag
 * or resize) and until edits pause for a moment (typing), so one undo takes
 * back one gesture. Each step keeps the whole canvas as it was before, which
 * is simple and small enough for a board of cards.
 *
 * Whether a connection is shared to Semble isn't undone: that record lives
 * elsewhere. Undo keeps each connection's current share, takes a connection
 * that undo removes off Semble, and brings back a removed one unshared.
 */

import type { CanvasEdge, CanvasNode } from './model';
import { board, currentRecord, edgeHooks, historyHooks, restoreCanvas } from './store.svelte';

export interface Snapshot {
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

/** How long edits must pause before they count as a finished step. */
export const SETTLE_MS = 600;
const LIMIT = 100;

/** The canvas as it is now, detached from Svelte's state. */
function current(): Snapshot | null {
  const c = board.canvas;
  if (!c) return null;
  return $state.snapshot({ name: c.name, nodes: c.nodes, edges: c.edges }) as Snapshot;
}

/** Same canvas, not counting Semble shares (which history leaves alone). */
export function sameCanvas(a: Snapshot, b: Snapshot): boolean {
  const key = (s: Snapshot) => JSON.stringify({ ...s, edges: s.edges.map(({ semble: _, sembleBy: _by, ...e }) => e) });
  return key(a) === key(b);
}

/**
 * Put `to` back while keeping what isn't ours to undo: each connection keeps
 * its share as it is now. Connections that go are taken off Semble (one added
 * from Semble stays there, and comes back as it was), and Semble
 * follows type and note changes on the ones that stay shared.
 */
export function reconcile(now: Snapshot, to: Snapshot): { snap: Snapshot; gone: CanvasEdge[]; changed: [string, 'type' | 'note'][] } {
  const nowEdges = new Map(now.edges.map((e) => [e.id, e]));
  const keep = new Set(to.edges.map((e) => e.id));
  const gone = now.edges.filter((e) => !keep.has(e.id));
  const changed: [string, 'type' | 'note'][] = [];
  const edges = to.edges.map((e): CanvasEdge => {
    const { semble, sembleBy, ...rest } = e;
    const cur = nowEdges.get(e.id);
    if (!cur && sembleBy) {
      // One added from Semble stayed there when it left the canvas, so it comes back as it was, unless its record has been deleted since.
      const uri = semble && currentRecord(semble);
      return uri === null ? rest : { ...rest, ...(uri ? { semble: uri } : {}), sembleBy };
    }
    if (cur?.sembleBy && !cur.semble) return { ...rest, sembleBy: cur.sembleBy };
    if (!cur?.semble) return rest;
    if ((cur.connectionType ?? '') !== (e.connectionType ?? '')) changed.push([e.id, 'type']);
    else if ((cur.note ?? '') !== (e.note ?? '')) changed.push([e.id, 'note']);
    return { ...rest, semble: cur.semble, ...(cur.sembleBy ? { sembleBy: cur.sembleBy } : {}) };
  });
  return { snap: { ...to, edges }, gone, changed };
}

const stacks = $state({ past: [] as Snapshot[], future: [] as Snapshot[], pending: false });
/** The canvas as of the last finished step. */
let base: Snapshot | null = null;
/** The canvas before the step under way, if one is. */
let open: Snapshot | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let held = false;
let restoring = false;

/** Finish the step under way, if any. */
function settle() {
  clearTimeout(timer);
  if (!open) return;
  const before = open;
  open = null;
  stacks.pending = false;
  const after = current();
  if (!after) return;
  base = after;
  if (sameCanvas(before, after)) return;
  stacks.past.push(before);
  if (stacks.past.length > LIMIT) stacks.past.shift();
  stacks.future = [];
}

function schedule() {
  clearTimeout(timer);
  if (!held) timer = setTimeout(settle, SETTLE_MS);
}

historyHooks.opened = () => {
  clearTimeout(timer);
  open = null;
  stacks.pending = false;
  base = current();
  stacks.past = [];
  stacks.future = [];
};

historyHooks.touched = () => {
  if (restoring) return;
  if (!open) {
    open = base ?? current();
    stacks.pending = true;
  }
  schedule();
};

function go(back: boolean) {
  settle();
  // Read the stacks only now: settling can replace them.
  const from = back ? stacks.past : stacks.future;
  const to = back ? stacks.future : stacks.past;
  const target = from.pop();
  const now = current();
  if (!target || !now) return;
  to.push(now);
  const { snap, gone, changed } = reconcile(now, target);
  restoring = true;
  try {
    restoreCanvas(snap);
  } finally {
    restoring = false;
  }
  base = current();
  if (gone.length) edgeHooks.removed(gone);
  for (const [id, what] of changed) edgeHooks.changed(id, what);
}

/**
 * Make `edit` a step of its own whose undo goes back to the canvas as it is
 * now, adjusted by `before`. A note removed because its text was cleared
 * comes back, on undo, with the text it had when writing began.
 */
export function stepFrom(before: (snap: Snapshot) => void, edit: () => void) {
  settle();
  const snap = current();
  if (!snap) return edit();
  before(snap);
  open = snap;
  stacks.pending = true;
  edit();
  settle();
}

export function undo() {
  go(true);
}

export function redo() {
  go(false);
}

export function canUndo() {
  return stacks.past.length > 0 || stacks.pending;
}

export function canRedo() {
  return stacks.future.length > 0 && !stacks.pending;
}

// A step lasts as long as the pointer is held, so a whole drag undoes at once.
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    () => {
      // A new gesture starts a new step.
      settle();
      held = true;
    },
    true,
  );
  const release = () => {
    if (!held) return;
    held = false;
    if (open) schedule();
  };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // A context menu can swallow the release.
  window.addEventListener('contextmenu', release, true);
  window.addEventListener('blur', release);
  // A key pressed on the canvas (Delete, N, G, T…) is a command of its own, not
  // more of the typing or dragging before it. Keys in a text field are typing.
  window.addEventListener(
    'keydown',
    (e) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (!['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) settle();
    },
    true,
  );
}
