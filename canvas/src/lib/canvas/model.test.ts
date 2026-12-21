import { describe, expect, it } from 'vitest';
import type { CanvasNode } from './model';
import {
  edgeAnchor,
  emptyCanvas,
  adoptByPosition,
  frameAt,
  gridLayout,
  withMembers,
  canvasRef,
  CANVAS_REF,
  liftOut,
  MOVE_GAP,
  putInto,
  takeOut,
  group,
  groupBounds,
  GROUP,
  GROUP_HEADER,
  GROUP_PAD,
  link,
  LINK,
  nodesInside,
  note,
  recordRef,
  spaceRecordRef,
  type CanvasRecord,
} from './model';
import { fromRecord, toRecord } from './record';
import { parseAtUri, parseSpaceRecordUri, postUriFromInput } from '../atproto/uri';
import { grantsMarginPublish, grantsSemble, grantsSembleCollections, grantsSkyreader } from '../atproto/scopes';
import { edgeText, isDirected } from './connectionTypes';

const base = (): CanvasRecord => ({
  ...emptyCanvas('Test', new Date('2026-12-15T00:00:00Z')),
  nodes: [
    { id: 'a', x: 10.6, y: -3.2, w: 12, h: 200.4, content: note('hi') },
    { id: 'b', x: 0, y: 0, w: 100, h: 100, content: recordRef('at://did:plc:x/app.bsky.feed.post/1') },
  ],
  edges: [
    { id: 'e1', from: 'a', to: 'b' },
    { id: 'e2', from: 'a', to: 'gone' },
    { id: 'e3', from: 'b', to: 'b' },
  ],
});

describe('toRecord', () => {
  it('stores integers only and clamps sizes', () => {
    const rec = toRecord(base());
    expect(rec.nodes[0]).toMatchObject({ x: 11, y: -3, w: 40, h: 200 });
    for (const n of rec.nodes) for (const k of ['x', 'y', 'w', 'h'] as const) expect(Number.isInteger(n[k])).toBe(true);
  });

  it('drops dangling and self edges', () => {
    expect(toRecord(base()).edges.map((e) => e.key)).toEqual(['e1']);
  });

  it('round-trips through fromRecord', () => {
    const rec = toRecord(base());
    expect(rec.nodes.map((n) => n.key)).toEqual(['a', 'b']);
    expect(JSON.stringify(rec)).not.toContain('"id"');
    const back = fromRecord(JSON.parse(JSON.stringify(rec)));
    expect(back.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(back.edges).toEqual([{ id: 'e1', from: 'a', to: 'b' }]);
    expect(toRecord(back, new Date(rec.updatedAt!))).toEqual(rec);
  });
});

describe('fromRecord', () => {
  it('drops malformed nodes and the edges that pointed at them', () => {
    const out = fromRecord({
      name: 'x',
      nodes: [
        { id: 'ok', x: 0, y: 0, w: 50, h: 50, content: spaceRecordRef('at:space/did:plc:a/t/self/did:plc:a/c/1') },
        { id: 'bad', x: 'no', y: 0, w: 50, h: 50, content: note('x') },
        { id: 'bad2', x: 0, y: 0, w: 50, h: 50, content: { $type: 'other' } },
      ],
      edges: [{ id: 'e', from: 'ok', to: 'bad' }],
    });
    expect(out.nodes.map((n) => n.id)).toEqual(['ok']);
    expect(out.edges).toEqual([]);
  });
});

describe('layout helpers', () => {
  it('finds nodes whose centre is inside a frame', () => {
    const nodes = base().nodes;
    expect(nodesInside({ x: -10, y: -10, w: 120, h: 70 }, nodes).map((n) => n.id)).toEqual(['b']);
  });

  it('grids boxes inside a frame that contains them all', () => {
    const { positions, frame } = gridLayout(5, { x: 0, y: 0 });
    expect(positions).toHaveLength(5);
    for (const p of positions) {
      expect(p.x + 260).toBeLessThanOrEqual(frame.x + frame.w);
      expect(p.y + 170).toBeLessThanOrEqual(frame.y + frame.h);
    }
  });

  it('anchors edges on the rect border', () => {
    expect(edgeAnchor({ x: 0, y: 0, w: 100, h: 50 }, { x: 1000, y: 25 })).toEqual({ x: 100, y: 25 });
    expect(edgeAnchor({ x: 0, y: 0, w: 100, h: 50 }, { x: 50, y: -500 })).toEqual({ x: 50, y: 0 });
  });
});

describe('uris', () => {
  it('parses at:// and at:space addresses', () => {
    expect(parseAtUri('at://did:plc:a/network.cosmik.card/3k')).toEqual({
      repo: 'did:plc:a',
      collection: 'network.cosmik.card',
      rkey: '3k',
    });
    expect(
      parseSpaceRecordUri('at:space/did:plc:a/app.skyreader.space.saved/self/did:plc:a/app.skyreader.feed.saved/3k'),
    ).toMatchObject({
      space: 'at:space/did:plc:a/app.skyreader.space.saved/self',
      repo: 'did:plc:a',
      collection: 'app.skyreader.feed.saved',
      rkey: '3k',
    });
  });

  it('turns a bsky.app link into a post uri', () => {
    expect(postUriFromInput('https://bsky.app/profile/alice.test/post/3abc')).toBe(
      'at://alice.test/app.bsky.feed.post/3abc',
    );
    expect(postUriFromInput('https://example.com')).toBeNull();
  });
});

describe('grantsSkyreader', () => {
  it('needs a grant on both spaces', () => {
    expect(grantsSkyreader('atproto repo:x')).toBe(false);
    expect(
      grantsSkyreader(
        'atproto space:app.skyreader.space.saved?skey=self&action=read space:app.skyreader.space.highlights?collection=at.margin.note',
      ),
    ).toBe(true);
    expect(grantsSkyreader('atproto space:*')).toBe(true);
  });
});

import { freeSpot } from './insert';
describe('freeSpot', () => {
  it('keeps the spot when it is clear, and moves off an occupied one', () => {
    expect(freeSpot({ x: 0, y: 0 }, { w: 100, h: 100 }, [])).toEqual({ x: 0, y: 0 });
    const taken = [{ x: 0, y: 0, w: 100, h: 100 }];
    const p = freeSpot({ x: 0, y: 0 }, { w: 100, h: 100 }, taken);
    const overlaps = p.x < 100 && p.x + 100 > 0 && p.y < 100 && p.y + 100 > 0;
    expect(overlaps).toBe(false);
  });
});

describe('groups', () => {
  it('round-trips a group, dropping an empty label', () => {
    const c = emptyCanvas('G');
    c.nodes = [
      { id: 'g1', x: 0, y: 0, w: 400, h: 300, content: group('  Claims  ') },
      { id: 'g2', x: 0, y: 0, w: 400, h: 300, content: group('') },
    ];
    const rec = toRecord(c);
    expect(rec.nodes[0].content).toEqual({ $type: GROUP, label: 'Claims' });
    expect(rec.nodes[1].content).toEqual({ $type: GROUP });
    expect(fromRecord(rec).nodes.map((n) => n.content)).toEqual([group('Claims'), group()]);
  });

  it('drops groups with a malformed label', () => {
    const rec = { name: 'x', nodes: [{ key: 'g', x: 0, y: 0, w: 100, h: 100, content: { $type: GROUP, label: 5 } }], edges: [] };
    expect(fromRecord(rec).nodes).toEqual([]);
  });

  it('draws a group around nodes with room for its title, and the nodes count as inside it', () => {
    const nodes = [
      { id: 'a', x: 100, y: 100, w: 200, h: 100, content: note('a') },
      { id: 'b', x: 400, y: 300, w: 100, h: 50, content: note('b') },
    ];
    const r = groupBounds(nodes);
    expect(r).toEqual({ x: 100 - GROUP_PAD, y: 100 - GROUP_HEADER, w: 400 + GROUP_PAD * 2, h: 250 + GROUP_HEADER + GROUP_PAD });
    expect(nodesInside(r, nodes).map((n) => n.id)).toEqual(['a', 'b']);
  });
});

describe('node kinds from newer builds', () => {
  it('keeps them, and edges to them, through a load and save', () => {
    const future = { key: 'f', x: 1, y: 2, w: 100, h: 100, content: { $type: 'app.skyreader.canvas.board#sketch', strokes: [[1, 2]] } };
    const rec = {
      name: 'x',
      createdAt: '2026-12-16T00:00:00Z',
      nodes: [{ key: 'a', x: 0, y: 0, w: 100, h: 100, content: note('a') }, future],
      edges: [{ key: 'e', from: 'a', to: 'f', label: 'see' }],
    };
    const loaded = fromRecord(rec);
    expect(loaded.nodes.map((n) => n.id)).toEqual(['a']);
    const saved = toRecord(loaded);
    expect(saved.nodes[1]).toEqual(future);
    expect(saved.edges).toEqual([{ key: 'e', from: 'a', to: 'f', label: 'see' }]);
  });
});

describe('membership', () => {
  const g = (id: string, x: number, y: number, w: number, h: number, parent?: string) => ({ id, x, y, w, h, content: group(id), parent });
  const n = (id: string, x: number, y: number, parent?: string) => ({ id, x, y, w: 100, h: 60, content: note(id), parent });

  it('stores a parent that exists and drops one that is missing or loops', () => {
    const c = emptyCanvas('M');
    c.nodes = [g('outer', 0, 0, 800, 600), g('inner', 50, 50, 400, 300, 'outer'), n('a', 100, 100, 'inner'), n('b', 0, 0, 'gone')];
    const rec = toRecord(c);
    expect(rec.nodes.map((x) => x.parent)).toEqual([undefined, 'outer', 'inner', undefined]);
    c.nodes[0].parent = 'inner'; // outer → inner → outer
    const parents = toRecord(c).nodes.map((x) => x.parent);
    // One link of the loop is cut; everything else keeps its parent.
    expect(parents.slice(0, 2).filter(Boolean)).toHaveLength(1);
    expect(parents.slice(2)).toEqual(['inner', undefined]);
    expect(fromRecord(rec).nodes[2].parent).toBe('inner');
    expect(rec.explicitMembership).toBe(true);
  });

  it('breaks parent loops when reading a record', () => {
    const rec = {
      name: 'x',
      nodes: [
        { key: 'a', x: 0, y: 0, w: 100, h: 100, content: group(), parent: 'b' },
        { key: 'b', x: 0, y: 0, w: 100, h: 100, content: group(), parent: 'a' },
        { key: 'c', x: 0, y: 0, w: 100, h: 100, content: group(), parent: 'c' },
        { key: 'd', x: 0, y: 0, w: 100, h: 100, content: note('d'), parent: 'a' },
      ],
      edges: [],
    };
    const nodes = fromRecord(rec).nodes;
    expect(nodes.slice(0, 2).filter((n) => n.parent)).toHaveLength(1);
    expect(nodes[2].parent).toBeUndefined();
    expect(nodes[3].parent).toBe('a');
    expect(fromRecord(rec).explicitMembership).toBe(false);
  });

  it('collects members however deeply nested', () => {
    const nodes = [g('outer', 0, 0, 800, 600), g('inner', 0, 0, 400, 300, 'outer'), n('a', 0, 0, 'inner'), n('b', 0, 0)];
    expect([...withMembers(['outer'], nodes)].sort()).toEqual(['a', 'inner', 'outer']);
  });

  it('finds the frame drawn on top at a point', () => {
    const nodes = [g('outer', 0, 0, 800, 600), g('inner', 50, 50, 400, 300), n('a', 60, 60)];
    expect(frameAt({ x: 100, y: 100 }, nodes)?.id).toBe('inner');
    expect(frameAt({ x: 100, y: 100 }, nodes, new Set(['inner']))?.id).toBe('outer');
    expect(frameAt({ x: 900, y: 100 }, nodes)).toBeUndefined();
  });

  it('gives old canvases the membership they had by position', () => {
    const nodes = [g('outer', 0, 0, 800, 600), g('inner', 50, 50, 400, 300), n('a', 60, 60), n('b', 600, 400), n('c', 2000, 0)];
    adoptByPosition(nodes);
    expect(nodes.map((x) => x.parent)).toEqual([undefined, 'outer', 'inner', 'outer', undefined]);
  });
});

describe('typed connections', () => {
  it('stores type, note and Semble address, and drops empty ones', () => {
    const c = base();
    c.edges = [
      { id: 'e1', from: 'a', to: 'b', connectionType: 'SUPPORTS', note: '  because  ', semble: 'at://did:plc:x/network.cosmik.connection/1' },
      { id: 'e2', from: 'b', to: 'a', label: ' ', note: '' },
    ];
    const out = toRecord(c);
    expect(out.edges[0]).toEqual({
      key: 'e1',
      from: 'a',
      to: 'b',
      connectionType: 'SUPPORTS',
      note: 'because',
      semble: 'at://did:plc:x/network.cosmik.connection/1',
    });
    expect(out.edges[1]).toEqual({ key: 'e2', from: 'b', to: 'a' });
    const back = fromRecord(out);
    expect(back.edges[0]).toMatchObject({ id: 'e1', connectionType: 'SUPPORTS', note: 'because' });
  });

  it('drops malformed fields on read', () => {
    const c = fromRecord({ ...toRecord(base()), edges: [{ key: 'e', from: 'a', to: 'b', note: 5, connectionType: {} }] });
    expect(c.edges[0]).toEqual({ id: 'e', from: 'a', to: 'b' });
  });

  it('names and directs edges by type', () => {
    expect(edgeText({ connectionType: 'LEADS_TO' })).toBe('Leads to');
    expect(edgeText({ connectionType: 'LEADS_TO', label: 'causes' })).toBe('causes');
    expect(edgeText({ connectionType: 'MYSTERY' })).toBeUndefined();
    expect(isDirected({ connectionType: 'RELATED' })).toBe(false);
    expect(isDirected({ connectionType: 'SUPPORTS' })).toBe(true);
    expect(isDirected({})).toBe(true);
  });

  it('knows when Semble connections may be written', () => {
    expect(grantsSemble('atproto repo:app.skyreader.canvas.board')).toBe(false);
    expect(grantsSemble('atproto repo:network.cosmik.connection')).toBe(true);
    expect(grantsMarginPublish('atproto repo:at.margin.note')).toBe(true);
    expect(grantsMarginPublish('atproto repo:network.cosmik.connection')).toBe(false);
    expect(grantsMarginPublish('atproto repo?collection=at.margin.note&collection=x')).toBe(true);
    expect(grantsSemble('atproto repo:network.cosmik.connection?action=create')).toBe(true);
    expect(grantsSemble('atproto repo?collection=a.b.c&collection=network.cosmik.connection')).toBe(true);
    expect(grantsSemble('atproto repo:*')).toBe(true);
  });

  it('knows when Semble collections may be changed: their links and cards both', () => {
    expect(grantsSembleCollections('atproto repo:network.cosmik.connection')).toBe(false);
    expect(grantsSembleCollections('atproto repo:network.cosmik.collectionLink')).toBe(false);
    expect(grantsSembleCollections('atproto repo:network.cosmik.collectionLink repo:network.cosmik.card')).toBe(true);
    expect(grantsSembleCollections('atproto repo?collection=network.cosmik.card&collection=network.cosmik.collectionLink')).toBe(true);
    expect(grantsSembleCollections('atproto repo:*')).toBe(true);
  });
});

describe('canvas cards', () => {
  it('reads and writes a card for another canvas', () => {
    const rec = toRecord({
      ...emptyCanvas('Outer'),
      nodes: [{ id: 'c', x: 0, y: 0, w: 320, h: 220, content: canvasRef('3abc') }],
    });
    const back = fromRecord(rec);
    expect(back.nodes[0].content).toEqual({ $type: CANVAS_REF, rkey: '3abc' });
    expect(back.unknown).toBeUndefined();
  });

  it('drops a card with no key', () => {
    const back = fromRecord({ name: 'x', nodes: [{ key: 'c', x: 0, y: 0, w: 50, h: 50, content: { $type: CANVAS_REF } }], edges: [] });
    expect(back.nodes).toEqual([]);
  });
});

describe('liftOut', () => {
  const card = { id: 'card', x: 0, y: 0, w: 320, h: 220, content: canvasRef('k') };
  const canvas = (): Pick<CanvasRecord, 'nodes' | 'edges'> => ({
    nodes: [
      { id: 'g', x: 0, y: 0, w: 500, h: 400, parent: 'outer', content: group('Ideas') },
      { id: 'a', x: 10, y: 60, w: 100, h: 100, parent: 'g', content: note('a') },
      { id: 'b', x: 200, y: 60, w: 100, h: 100, parent: 'g', content: note('b') },
      { id: 'outer', x: -100, y: -100, w: 900, h: 900, content: group('Outer') },
      { id: 'x', x: 800, y: 0, w: 100, h: 100, content: note('x') },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'x', to: 'a', semble: 'at://did:plc:me/network.cosmik.connection/1' },
      { id: 'e3', from: 'x', to: 'b' },
      { id: 'e4', from: 'b', to: 'x' },
      { id: 'e5', from: 'x', to: 'outer' },
    ],
  });

  it('moves a group with its members, and edges between them', () => {
    const { inner } = liftOut(canvas(), ['g'], card);
    expect(inner.nodes.map((n) => n.id)).toEqual(['g', 'a', 'b']);
    // The group's own parent stays behind.
    expect(inner.nodes[0].parent).toBeUndefined();
    expect(inner.nodes[1].parent).toBe('g');
    expect(inner.edges.map((e) => e.id)).toEqual(['e1']);
  });

  it('leaves a card in the shared parent, with outside connections ending at it', () => {
    const { outer } = liftOut(canvas(), ['g'], card);
    expect(outer.nodes.map((n) => n.id)).toEqual(['outer', 'x', 'card']);
    expect(outer.nodes[2].parent).toBe('outer');
    // x→a (shared, so kept with its Semble link) and bare x→b both become x→card; the bare one doubles up and goes.
    const ends = outer.edges.map((e) => `${e.id}:${e.from}>${e.to}`);
    expect(ends).toEqual(['e5:x>outer', 'e2:x>card', 'e4:card>x']);
    expect(outer.edges.find((e) => e.id === 'e2')!.semble).toBeDefined();
  });

  it('keeps connections that say something, even when they double up', () => {
    const c = canvas();
    c.edges[1] = { id: 'e2', from: 'x', to: 'a', connectionType: 'SUPPORTS' };
    c.edges[2] = { id: 'e3', from: 'x', to: 'b', label: 'contradicts' };
    const { outer } = liftOut(c, ['g'], card);
    expect(outer.edges.filter((e) => e.from === 'x' && e.to === 'card').map((e) => e.id)).toEqual(['e2', 'e3']);
  });

  it('does not change the canvas it was given', () => {
    const c = canvas();
    const before = JSON.stringify(c);
    liftOut(c, ['a'], card);
    expect(JSON.stringify(c)).toBe(before);
  });

  it('ignores ids that are not on the canvas', () => {
    const { inner, outer } = liftOut(canvas(), ['nope'], card);
    expect(inner.nodes).toEqual([]);
    expect(outer.nodes).toHaveLength(6);
  });
});

describe('link nodes', () => {
  it('round-trip, and a non-web address is dropped', async () => {
    const { link, emptyCanvas, LINK } = await import('./model');
    const c = emptyCanvas('x');
    c.nodes.push({ id: 'a', x: 0, y: 0, w: 260, h: 90, content: link('https://example.com/') });
    const stored = toRecord(c);
    expect(stored.nodes[0].content).toEqual({ $type: LINK, url: 'https://example.com/' });
    const back = fromRecord({ ...stored, nodes: [...stored.nodes, { key: 'b', x: 0, y: 0, w: 50, h: 50, content: { $type: LINK, url: 'javascript:alert(1)' } }] });
    expect(back.nodes.map((n) => n.id)).toEqual(['a']);
  });
});

describe('card presets', () => {
  const card = (preset?: unknown) => ({ key: 'a', x: 0, y: 0, w: 260, h: 52, content: { $type: LINK, url: 'https://example.com/' }, preset });

  it('stores small and medium, and leaves large (the default) out', () => {
    for (const p of ['small', 'medium'] as const) {
      const c = { ...emptyCanvas('t'), nodes: [{ id: 'a', x: 0, y: 0, w: 260, h: 52, content: link('https://example.com/'), preset: p }] };
      const stored = toRecord(c);
      expect(stored.nodes[0].preset).toBe(p);
      expect(fromRecord(JSON.parse(JSON.stringify(stored))).nodes[0].preset).toBe(p);
    }
    const large = toRecord({ ...emptyCanvas('t'), nodes: [{ id: 'a', x: 0, y: 0, w: 260, h: 52, content: link('https://example.com/'), preset: 'large' }] });
    expect(large.nodes[0].preset).toBeUndefined();
  });

  it('drops presets it does not know when reading', () => {
    const back = fromRecord({ name: 't', nodes: [card('huge'), { ...card(3), key: 'b' }, { ...card('large'), key: 'c' }], edges: [] });
    expect(back.nodes.map((n) => n.preset)).toEqual([undefined, undefined, 'large']);
  });
});

describe('attached notes', () => {
  const host = (extra: Partial<CanvasNode>): CanvasNode => ({ id: 'a', x: 0, y: 0, w: 200, h: 100, content: note('card'), ...extra });

  it('round-trips in order, with whether they show', () => {
    const c = { ...emptyCanvas('t'), nodes: [host({ notes: [{ id: 'n1', text: 'first' }, { id: 'n2', text: 'second' }], notesOpen: true })] };
    const stored = toRecord(c);
    expect(stored.comments).toEqual([{ key: 'n1', target: 'a', text: 'first' }, { key: 'n2', target: 'a', text: 'second' }]);
    expect(stored.view).toEqual({ notesOpen: ['a'] });
    const back = fromRecord(JSON.parse(JSON.stringify(stored)));
    expect(back.nodes[0].notes).toEqual([{ id: 'n1', text: 'first' }, { id: 'n2', text: 'second' }]);
    expect(back.nodes[0].notesOpen).toBe(true);
  });

  it('leaves out blank notes, and the open flag when nothing is left', () => {
    const stored = toRecord({ ...emptyCanvas('t'), nodes: [host({ notes: [{ id: 'n1', text: '  ' }], notesOpen: true })] });
    expect(stored.comments).toBeUndefined();
    expect(stored.view).toBeUndefined();
  });

  it('reads notes kept inside nodes by older records, and writes them as comments', () => {
    const old = {
      name: 't',
      nodes: [
        { key: 'a', x: 0, y: 0, w: 200, h: 100, content: note('x'), notes: [{ key: 'n1', text: 'one', resolved: true }], notesOpen: true },
        { key: 'b', x: 0, y: 0, w: 200, h: 100, content: note('y'), notes: [{ key: 'n1', text: 'two' }] },
      ],
      edges: [],
    };
    const back = fromRecord(old);
    expect(back.nodes[0].notes).toEqual([{ id: 'n1', text: 'one', resolved: true }]);
    expect(back.nodes[0].notesOpen).toBe(true);
    // Keys were only unique per node: the second is renamed rather than lost.
    expect(back.nodes[1].notes).toEqual([{ id: 'n1-b', text: 'two' }]);
    const stored = toRecord(back, new Date(), old);
    expect(stored.nodes.some((n) => 'notes' in n || 'notesOpen' in n)).toBe(false);
    expect(stored.comments?.map((c) => [c.key, c.target])).toEqual([['n1', 'a'], ['n1-b', 'b']]);
    expect(stored.view).toEqual({ notesOpen: ['a'] });
  });

  it('drops malformed and repeated notes when reading', () => {
    const back = fromRecord({
      name: 't',
      nodes: [{ key: 'a', x: 0, y: 0, w: 200, h: 100, content: note('x'), notes: [{ key: 'n1', text: 'ok' }, { key: 'n1', text: 'again' }, { text: 'no key' }, 'junk'], notesOpen: 'yes' }],
      edges: [],
    });
    expect(back.nodes[0].notes).toEqual([{ id: 'n1', text: 'ok' }]);
    expect(back.nodes[0].notesOpen).toBeUndefined();
  });
});

describe('resolved attached notes', () => {
  it('keeps the resolved mark through a save and load', () => {
    const c = { ...emptyCanvas('t'), nodes: [{ id: 'a', x: 0, y: 0, w: 200, h: 100, content: note('card'), notes: [{ id: 'n1', text: 'done', resolved: true }, { id: 'n2', text: 'open' }] } as CanvasNode] };
    const stored = toRecord(c);
    expect(stored.comments).toEqual([{ key: 'n1', target: 'a', text: 'done', resolved: true }, { key: 'n2', target: 'a', text: 'open' }]);
    expect(fromRecord(JSON.parse(JSON.stringify(stored))).nodes[0].notes).toEqual([{ id: 'n1', text: 'done', resolved: true }, { id: 'n2', text: 'open' }]);
  });
});

describe('takeOut and putInto', () => {
  const source = (): Pick<CanvasRecord, 'nodes' | 'edges'> => ({
    nodes: [
      { id: 'g', x: 100, y: 100, w: 500, h: 400, parent: 'outer', content: group('Ideas') },
      { id: 'a', x: 110, y: 160, w: 100, h: 100, parent: 'g', content: note('a') },
      { id: 'b', x: 300, y: 160, w: 100, h: 100, parent: 'g', content: note('b') },
      { id: 'outer', x: 0, y: 0, w: 900, h: 900, content: group('Outer') },
      { id: 'x', x: 800, y: 0, w: 100, h: 100, content: note('x') },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'x', to: 'a' },
      { id: 'e3', from: 'outer', to: 'x' },
    ],
  });

  it('takes a group with its members and the edges among them, and drops crossing ones', () => {
    const { moved, rest } = takeOut(source(), ['g']);
    expect(moved.nodes.map((n) => n.id)).toEqual(['g', 'a', 'b']);
    expect(moved.nodes[0].parent).toBeUndefined();
    expect(moved.nodes[1].parent).toBe('g');
    expect(moved.edges.map((e) => e.id)).toEqual(['e1']);
    expect(rest.nodes.map((n) => n.id)).toEqual(['outer', 'x']);
    expect(rest.edges.map((e) => e.id)).toEqual(['e3']);
  });

  it('keeps positions on an empty canvas', () => {
    const { moved } = takeOut(source(), ['g']);
    const out = putInto({ nodes: [], edges: [] }, moved);
    expect(out.nodes.map((n) => [n.id, n.x, n.y])).toEqual([
      ['g', 100, 100],
      ['a', 110, 160],
      ['b', 300, 160],
    ]);
  });

  it('places them to the right of what is there, tops lined up, with fresh ids where taken', () => {
    const { moved } = takeOut(source(), ['g']);
    const target = {
      nodes: [
        { id: 'a', x: -50, y: 40, w: 200, h: 100, content: note('other a') },
        { id: 'z', x: 300, y: 500, w: 100, h: 100, content: note('z') },
      ],
      edges: [{ id: 'e1', from: 'a', to: 'z' }],
    };
    let n = 0;
    const out = putInto(target, moved, () => `new${++n}`);
    expect(out.nodes.slice(0, 2)).toEqual(target.nodes);
    const [g, a, b] = out.nodes.slice(2);
    expect([g.id, a.id, b.id]).toEqual(['g', 'new1', 'b']);
    expect(g.x).toBe(400 + MOVE_GAP);
    expect(g.y).toBe(40);
    expect(a.x - g.x).toBe(10);
    expect(a.parent).toBe('g');
    const e = out.edges[1];
    expect(e).toMatchObject({ id: 'new2', from: 'new1', to: 'b' });
  });
});
