// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyCanvas, note } from './model';
import { SETTLE_MS, canRedo, canUndo, reconcile, redo, sameCanvas, undo } from './history.svelte';
import { addEdge, addNode, board, edgeHooks, historyHooks, moveNodes, removeNodes, updateEdge, updateNode } from './store.svelte';

const xs = () => board.canvas!.nodes.map((n) => n.x);

beforeEach(() => {
  vi.useFakeTimers();
  board.rkey = null; // keeps saving off
  board.canvas = emptyCanvas('t');
  historyHooks.opened();
});
afterEach(() => {
  vi.useRealTimers();
  edgeHooks.removed = () => {};
  edgeHooks.changed = () => {};
});

describe('undo and redo', () => {
  it('takes back an edit and puts it back', () => {
    addNode(note('a'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    expect(canUndo()).toBe(true);
    undo();
    expect(board.canvas!.nodes).toHaveLength(0);
    expect(canRedo()).toBe(true);
    redo();
    expect(board.canvas!.nodes).toHaveLength(1);
  });

  it('makes a whole drag one step, however long the pointer is held', () => {
    const n = addNode(note('a'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    window.dispatchEvent(new Event('pointerdown'));
    for (let i = 0; i < 5; i++) {
      moveNodes([n.id], 10, 0);
      vi.advanceTimersByTime(SETTLE_MS * 2);
    }
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(SETTLE_MS);
    expect(xs()).toEqual([50]);
    undo();
    expect(xs()).toEqual([0]);
    undo();
    expect(board.canvas!.nodes).toHaveLength(0);
  });

  it('runs quick edits together, and splits them at a pause', () => {
    const n = addNode(note(''), { x: 0, y: 0 });
    updateNode(n.id, { content: note('h') });
    updateNode(n.id, { content: note('hi') });
    vi.advanceTimersByTime(SETTLE_MS);
    updateNode(n.id, { content: note('hi there') });
    undo(); // undo settles the step under way first
    expect(board.canvas!.nodes[0].content).toEqual(note('hi'));
    undo();
    expect(board.canvas!.nodes).toHaveLength(0);
  });

  it('forgets redo after a new edit', () => {
    addNode(note('a'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    addNode(note('b'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    expect(canRedo()).toBe(false);
  });

  it('starts afresh when another canvas opens', () => {
    addNode(note('a'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    board.canvas = emptyCanvas('other');
    historyHooks.opened();
    expect(canUndo()).toBe(false);
  });

  it('takes a shared connection off Semble when undo removes it, and brings one back unshared', () => {
    const a = addNode(note('a'), { x: 0, y: 0 });
    const b = addNode(note('b'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    const e = addEdge(a.id, b.id)!;
    vi.advanceTimersByTime(SETTLE_MS);
    updateEdge(e.id, { semble: 'at://did:plc:x/network.cosmik.connection/1' });
    vi.advanceTimersByTime(SETTLE_MS);
    const removed = vi.fn();
    edgeHooks.removed = removed;
    // Sharing isn't a step of its own: this undoes adding the connection.
    undo();
    expect(board.canvas!.edges).toHaveLength(0);
    expect(removed).toHaveBeenCalledWith([expect.objectContaining({ id: e.id, semble: expect.any(String) })]);
    redo();
    expect(board.canvas!.edges).toEqual([expect.not.objectContaining({ semble: expect.anything() })]);
  });

  it('brings back removed cards and their connections', () => {
    const a = addNode(note('a'), { x: 0, y: 0 });
    const b = addNode(note('b'), { x: 0, y: 0 });
    addEdge(a.id, b.id);
    vi.advanceTimersByTime(SETTLE_MS);
    board.selected = [a.id];
    removeNodes([a.id]);
    vi.advanceTimersByTime(SETTLE_MS);
    undo();
    expect(board.canvas!.nodes.map((n) => n.id)).toEqual([a.id, b.id]);
    expect(board.canvas!.edges).toHaveLength(1);
  });
});

describe('reconcile', () => {
  const edge = (id: string, extra = {}) => ({ id, from: 'a', to: 'b', ...extra });
  it('keeps current shares and asks Semble to follow type and note changes', () => {
    const now = { name: 't', nodes: [], edges: [edge('e', { semble: 'at://x', connectionType: 'SUPPORTS' }), edge('f', { semble: 'at://y', note: 'n2' })] };
    const to = { name: 't', nodes: [], edges: [edge('e', { connectionType: 'OPPOSES' }), edge('f', { semble: 'at://old', note: 'n1' })] };
    const r = reconcile(now, to);
    expect(r.snap.edges.map((e) => e.semble)).toEqual(['at://x', 'at://y']);
    expect(r.changed).toEqual([
      ['e', 'type'],
      ['f', 'note'],
    ]);
    expect(r.gone).toEqual([]);
  });

  it('ignores shares when comparing', () => {
    expect(sameCanvas({ name: 't', nodes: [], edges: [edge('e')] }, { name: 't', nodes: [], edges: [edge('e', { semble: 'at://x' })] })).toBe(true);
  });
});

describe('undo right after an edit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    board.canvas = emptyCanvas('t');
    historyHooks.opened();
  });
  it('can be redone, even when undo had to finish the step first', () => {
    const n = addNode(note('a'), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    moveNodes([n.id], 10, 0);
    undo(); // the move's step is still open
    expect(xs()).toEqual([0]);
    redo();
    expect(xs()).toEqual([10]);
  });
});

describe('steps end at a key pressed on the canvas', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    board.canvas = emptyCanvas('t');
    historyHooks.opened();
  });
  it('keeps typing and a following Delete apart', () => {
    const n = addNode(note(''), { x: 0, y: 0 });
    vi.advanceTimersByTime(SETTLE_MS);
    const field = document.createElement('textarea');
    document.body.append(field);
    for (const t of ['h', 'hi']) {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: t.at(-1), bubbles: true }));
      updateNode(n.id, { content: note(t) });
    }
    field.remove();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }));
    removeNodes([n.id]);
    undo();
    expect(board.canvas!.nodes[0].content).toEqual(note('hi'));
  });
});
