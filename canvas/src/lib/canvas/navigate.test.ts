// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A board and an openCanvas that waits to be let through, the latest open winning, as the store's does. */
const S = vi.hoisted(() => {
  const waiting: (() => void)[] = [];
  let opening = 0;
  const board = {
    rkey: null as string | null,
    canvas: null as { name: string; nodes: { id: string }[] } | null,
    visibility: 'private',
    selected: [] as string[],
    list: ['G', 'P', 'C', 'X'].map((rkey) => ({ rkey, visibility: 'private' })),
    listLoaded: true,
    trail: [] as { rkey: string; visibility: string }[],
  };
  const show = (rkey: string, trail: typeof board.trail = []) => {
    board.rkey = rkey;
    board.trail = trail;
    board.selected = [];
    board.canvas = { name: rkey, nodes: [{ id: 'n1' }] };
  };
  async function openCanvas(rkey: string, _v: string, trail: typeof board.trail = []) {
    const mine = ++opening;
    await new Promise<void>((go) => waiting.push(go));
    if (mine === opening) show(rkey, trail);
  }
  return { waiting, board, show, openCanvas };
});

vi.mock('./store.svelte', () => ({
  board: S.board,
  findNode: (id: string) => S.board.canvas?.nodes.find((n) => n.id === id),
  loadCanvasList: async () => S.board.list,
  openCanvas: S.openCanvas,
  openShared: async () => {},
}));
vi.mock('./nested.svelte', () => ({
  isCanvasCard: () => false,
  enterCanvas: async () => {},
  backTo: (i: number) => S.openCanvas(S.board.trail[i].rkey, 'private', S.board.trail.slice(0, i)),
}));
vi.mock('./storage', () => ({ sharedAuthority: new Map() }));
vi.mock('./view.svelte', () => ({ focusOn: () => {} }));
vi.mock('../ui.svelte', () => ({ ui: {} }));

const { followAddress, syncAddress } = await import('./navigate.svelte');
const { board, show, waiting } = S;

const settle = () => new Promise((go) => setTimeout(go, 20));
/** Let every waiting open through, and the frames after it. */
async function letThrough() {
  for (let i = 0; i < 10; i++) {
    while (waiting.length) waiting.shift()!();
    await settle();
  }
}
const address = () => location.pathname + location.search;

beforeEach(() => {
  board.rkey = null;
  board.canvas = null;
  syncAddress();
  history.replaceState(null, '', '/');
});

describe('the address bar', () => {
  it('replaces the bare address, steps for another canvas, and only replaces for a selection', () => {
    const start = history.length;
    show('G');
    syncAddress();
    expect(address()).toBe('/c/G');
    expect(history.length).toBe(start);
    show('P');
    syncAddress();
    expect(address()).toBe('/c/P');
    expect(history.length).toBe(start + 1);
    board.selected = ['n1'];
    syncAddress();
    expect(address()).toBe('/c/P?card=n1');
    board.selected = ['n1', 'n2'];
    syncAddress();
    expect(address()).toBe('/c/P');
    expect(history.length).toBe(start + 1);
    expect(document.title).toBe('P · Skyreader Canvas');
  });

  it('leaves no step back to a deleted canvas', () => {
    show('G');
    syncAddress();
    show('X');
    syncAddress();
    const before = history.length;
    board.rkey = null;
    board.canvas = null;
    syncAddress();
    show('G');
    syncAddress();
    expect(history.length).toBe(before);
    expect(address()).toBe('/c/G');
  });
});

describe('Back and Forward', () => {
  it('ends on the canvas the address names when pressed twice quickly', async () => {
    show('C', [
      { rkey: 'G', visibility: 'private' },
      { rkey: 'P', visibility: 'private' },
    ]);
    syncAddress();
    history.replaceState(null, '', '/c/P');
    const first = followAddress();
    await settle();
    history.replaceState(null, '', '/c/G');
    const second = followAddress();
    await letThrough();
    await Promise.all([first, second]);
    expect(board.rkey).toBe('G');
    expect(address()).toBe('/c/G');
  });

  it('leaves the address alone while the canvas loads, then names the card', async () => {
    show('C');
    syncAddress();
    const before = history.length;
    history.replaceState(null, '', '/c/P?card=n1');
    const going = followAddress();
    await settle();
    // Something on the canvas still open changes meanwhile.
    board.selected = ['n1'];
    syncAddress();
    expect(address()).toBe('/c/P?card=n1');
    await letThrough();
    await going;
    expect(board.rkey).toBe('P');
    expect(board.selected).toEqual(['n1']);
    expect(address()).toBe('/c/P?card=n1');
    expect(history.length).toBe(before);
  });
});
