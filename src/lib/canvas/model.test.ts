import { describe, expect, it } from 'vitest';
import {
  edgeAnchor,
  emptyCanvas,
  fromRecord,
  gridLayout,
  group,
  groupBounds,
  GROUP,
  GROUP_HEADER,
  GROUP_PAD,
  nodesInside,
  note,
  recordRef,
  spaceRecordRef,
  toRecord,
  type CanvasRecord,
} from './model';
import { parseAtUri, parseSpaceRecordUri, postUriFromInput } from '../atproto/uri';
import { grantsSkyreader } from '../atproto/scopes';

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
    const future = { key: 'f', x: 1, y: 2, w: 100, h: 100, content: { $type: 'com.disnetdev.epsilon.canvas#sketch', strokes: [[1, 2]] } };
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
