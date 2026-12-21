import { describe, expect, it } from 'vitest';
import { emptyCanvas, group, note, type CanvasNode, type CanvasRecord, type StoredCanvasRecord } from './model';
import { fromRecord, mergeLayers, MAX_SKEW, toRecord } from './record';

const T0 = new Date('2026-12-01T00:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const box = (id: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({ id, x: 0, y: 0, w: 200, h: 100, content: note(id), ...extra });
const json = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Save, then load, the way the store does. */
function save(canvas: CanvasRecord, when: Date, prev?: StoredCanvasRecord, base?: CanvasRecord) {
  return json(toRecord(json(canvas), when, prev, base));
}

describe('stamps on your own items', () => {
  const first = () => save({ ...emptyCanvas('t', T0), nodes: [box('a'), box('b')], edges: [{ id: 'e', from: 'a', to: 'b' }] }, T0);

  it('a new canvas has none', () => {
    const rec = first();
    expect(rec.nodes.every((n) => !n.stamps)).toBe(true);
    expect(rec.nameAt).toBeUndefined();
  });

  it('only the groups that changed are stamped, and they keep their stamp after', () => {
    const rec = first();
    const c = fromRecord(rec);
    c.nodes[0].x = 50;
    c.nodes[1].color = 'pink';
    const r2 = save(c, at(1000), rec);
    expect(r2.nodes[0].stamps).toEqual({ place: T0.getTime() + 1000 });
    expect(r2.nodes[1].stamps).toEqual({ color: T0.getTime() + 1000 });
    const c2 = fromRecord(r2);
    c2.nodes[1].w = 300;
    const r3 = save(c2, at(2000), r2);
    expect(r3.nodes[0].stamps).toEqual({ place: T0.getTime() + 1000 });
    expect(r3.nodes[1].stamps).toEqual({ color: T0.getTime() + 1000, size: T0.getTime() + 2000 });
  });

  it('stamps a connection by meaning and route separately', () => {
    const rec = first();
    const c = fromRecord(rec);
    c.edges[0].label = 'because';
    expect(save(c, at(5), rec).edges[0].stamps).toEqual({ meaning: T0.getTime() + 5 });
  });

  it('never stamps earlier than what the layer already holds', () => {
    const rec = first();
    const c = fromRecord(rec);
    c.nodes[0].x = 1;
    const r2 = save(c, at(10_000), rec);
    const c2 = fromRecord(r2);
    c2.nodes[0].x = 2;
    // A clock that went backwards still moves forward.
    expect(save(c2, at(0), r2).nodes[0].stamps?.place).toBe(T0.getTime() + 10_001);
  });

  it('stamps a rename', () => {
    const rec = first();
    const c = fromRecord(rec);
    c.name = 'Renamed';
    expect(save(c, at(7), rec).nameAt).toBe(T0.getTime() + 7);
  });
});

describe('comments and the per-viewer view', () => {
  it('writes comments apart from nodes, and which are open in view', () => {
    const c = { ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'c1', text: 'hi' }], notesOpen: true }), box('b')] };
    const rec = save(c, T0);
    expect(rec.comments).toEqual([{ key: 'c1', target: 'a', text: 'hi' }]);
    expect(rec.view).toEqual({ notesOpen: ['a'] });
    const back = fromRecord(rec);
    expect(back.nodes[0].notes).toEqual([{ id: 'c1', text: 'hi' }]);
    expect(back.nodes[0].notesOpen).toBe(true);
  });

  it('drops your comments with the node you removed', () => {
    const rec = save({ ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'c1', text: 'hi' }] })] }, T0);
    const c = fromRecord(rec);
    c.nodes = [];
    expect(save(c, at(1), rec).comments).toBeUndefined();
  });
});

describe('merging layers', () => {
  const OWNER = 'did:plc:owner';
  const ALEX = 'did:plc:alex';

  /** The owner's canvas with two cards, and Alex's empty layer of it. */
  function shared() {
    const owner = save({ ...emptyCanvas('Plans', T0), nodes: [box('a'), box('g', { content: group('G'), w: 600, h: 400 })] }, T0);
    const alex = save({ ...emptyCanvas('Plans', T0) }, T0);
    return { owner, alex };
  }
  const view = (owner: unknown, alex: unknown, self: string, now = T0.getTime() + 60_000) =>
    mergeLayers(
      [
        { did: OWNER, value: owner },
        { did: ALEX, value: alex },
      ],
      self,
      now,
    );

  it('marks other members’ items with who made them', () => {
    const { owner, alex } = shared();
    const forAlex = view(owner, alex, ALEX);
    expect(forAlex.nodes.map((n) => n.by)).toEqual([OWNER, OWNER]);
    expect(view(owner, alex, OWNER).nodes.map((n) => n.by)).toEqual([undefined, undefined]);
  });

  it('writes your change to someone else’s card as a patch, and the merge applies it', () => {
    const { owner, alex } = shared();
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.nodes[0].x = 400;
    edited.nodes[0].parent = 'g';
    const alex2 = save(edited, at(1000), alex, base);
    expect(alex2.nodes).toEqual([]);
    expect(alex2.patches).toEqual([{ target: 'a', of: 'node', stamps: { place: T0.getTime() + 1000 }, x: 400, y: 0, parent: 'g' }]);
    const merged = view(owner, alex2, OWNER);
    expect(merged.nodes[0]).toMatchObject({ id: 'a', x: 400, parent: 'g' });
    expect(merged.nodes[0].by).toBeUndefined();
  });

  it('takes each group from whoever changed it last', () => {
    const { owner, alex } = shared();
    // Alex moves the card at +1s and colours it at +3s; the owner moves it at +2s.
    const base = view(owner, alex, ALEX);
    const a1 = json(base);
    a1.nodes[0].x = 111;
    const alex2 = save(a1, at(1000), alex, base);
    const base2 = view(owner, alex2, ALEX);
    const a2 = json(base2);
    a2.nodes[0].color = 'blue';
    const alex3 = save(a2, at(3000), alex2, base2);
    const o = fromRecord(owner);
    o.nodes[0].x = 222;
    const owner2 = save(o, at(2000), owner);
    const merged = view(owner2, alex3, OWNER);
    expect(merged.nodes[0].x).toBe(222);
    expect(merged.nodes[0].color).toBe('blue');
    // The owner moving it again later wins over Alex's older move.
    expect(view(owner2, alex3, ALEX).nodes[0].x).toBe(222);
  });

  it('unsets a field the winning patch leaves out', () => {
    const owner = save({ ...emptyCanvas('t', T0), nodes: [box('a', { color: 'pink' })] }, T0);
    const alex = save(emptyCanvas('t', T0), T0);
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    delete edited.nodes[0].color;
    const alex2 = save(edited, at(10), alex, base);
    expect(view(owner, alex2, OWNER).nodes[0].color).toBeUndefined();
  });

  it('breaks a tie in favour of the later DID', () => {
    const { owner, alex } = shared();
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.nodes[0].color = 'green';
    const alex2 = save(edited, at(500), alex, base);
    const o = fromRecord(owner);
    o.nodes[0].color = 'gray';
    const owner2 = save(o, at(500), owner);
    // 'did:plc:owner' > 'did:plc:alex'
    expect(view(owner2, alex2, ALEX).nodes[0].color).toBe('gray');
  });

  it('removes and brings back someone else’s card, with its connections', () => {
    const owner = save({ ...emptyCanvas('t', T0), nodes: [box('a'), box('b')], edges: [{ id: 'e', from: 'a', to: 'b' }] }, T0);
    const alex = save(emptyCanvas('t', T0), T0);
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.nodes = edited.nodes.filter((n) => n.id !== 'b');
    edited.edges = [];
    const alex2 = save(edited, at(100), alex, base);
    const gone = view(owner, alex2, OWNER);
    expect(gone.nodes.map((n) => n.id)).toEqual(['a']);
    expect(gone.edges).toEqual([]);
    // Undo: the card comes back, and wins over the removal.
    const base2 = view(owner, alex2, ALEX);
    const alex3 = save(json(base), at(200), alex2, base2);
    const back = view(owner, alex3, OWNER);
    expect(back.nodes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(back.edges.map((e) => e.id)).toEqual(['e']);
  });

  it('lets anyone resolve a comment or change its words', () => {
    const owner = save({ ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'c1', text: 'mine' }] })] }, T0);
    const alex = save(emptyCanvas('t', T0), T0);
    const base = view(owner, alex, ALEX);
    expect(base.nodes[0].notes).toEqual([{ id: 'c1', text: 'mine', by: OWNER }]);
    const edited = json(base);
    edited.nodes[0].notes![0].resolved = true;
    edited.nodes[0].notes![0].text = 'rewritten';
    const alex2 = save(edited, at(10), alex, base);
    expect(view(owner, alex2, OWNER).nodes[0].notes).toEqual([{ id: 'c1', text: 'rewritten', resolved: true }]);
  });

  it('lets anyone move a comment, and everyone sees the same order', () => {
    // The owner's two comments and Alex's one, all on the same card.
    const owner = save({ ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'o1', text: 'one', rank: 'a' }, { id: 'o2', text: 'two', rank: 'm' }] })] }, T0);
    const alex0 = save(emptyCanvas('t', T0), T0);
    const start = json(view(owner, alex0, ALEX));
    start.nodes[0].notes!.push({ id: 'x1', text: 'mine', rank: 'z' });
    const alex = save(start, at(5), alex0, view(owner, alex0, ALEX));
    const order = (who: string, a = alex) => view(owner, a, who).nodes[0].notes!.map((n) => n.id);
    // Alex's own come first in the claim order, but ranks win, for both of them.
    expect(order(ALEX)).toEqual(['o1', 'o2', 'x1']);
    expect(order(OWNER)).toEqual(['o1', 'o2', 'x1']);
    // Alex moves the owner's second comment to the top.
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.nodes[0].notes![1].rank = '5';
    const alex2 = save(edited, at(10), alex, base);
    expect(alex2.patches).toEqual([{ target: 'o2', of: 'comment', rank: '5', stamps: { place: at(10).getTime() } }]);
    expect(order(ALEX, alex2)).toEqual(['o2', 'o1', 'x1']);
    expect(order(OWNER, alex2)).toEqual(['o2', 'o1', 'x1']);
  });

  it('shows notes with no rank in the same order to everyone', () => {
    const owner = save({ ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'o1', text: 'one' }, { id: 'o2', text: 'two' }] })] }, T0);
    const alex0 = save(emptyCanvas('t', T0), T0);
    const start = json(view(owner, alex0, ALEX));
    start.nodes[0].notes!.push({ id: 'x1', text: 'mine' });
    const alex = save(start, at(5), alex0, view(owner, alex0, ALEX));
    delete alex.comments![0].rank;
    const order = (who: string) => view(owner, alex, who).nodes[0].notes!.map((n) => n.id);
    expect(order(ALEX)).toEqual(['o1', 'o2', 'x1']);
    expect(order(OWNER)).toEqual(['o1', 'o2', 'x1']);
  });

  it('puts your comment on someone else’s card in your own layer', () => {
    const { owner, alex } = shared();
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.nodes[0].notes = [{ id: 'c9', text: 'nice' }];
    edited.nodes[0].notesOpen = true;
    const alex2 = save(edited, at(10), alex, base);
    expect(alex2.comments).toEqual([{ key: 'c9', target: 'a', text: 'nice' }]);
    expect(alex2.patches).toBeUndefined();
    expect(view(owner, alex2, OWNER).nodes[0].notes).toEqual([{ id: 'c9', text: 'nice', by: ALEX }]);
    // Open for Alex only.
    expect(view(owner, alex2, ALEX).nodes[0].notesOpen).toBe(true);
    expect(view(owner, alex2, OWNER).nodes[0].notesOpen).toBeUndefined();
  });

  it('keeps patches on items it isn’t showing, untouched', () => {
    const alex = save(emptyCanvas('t', T0), T0);
    const withPatch = { ...alex, patches: [{ target: 'zz', of: 'node' as const, stamps: { color: 5 }, color: 'blue' as const }] };
    const c = fromRecord(withPatch);
    c.nodes.push(box('mine'));
    expect(save(c, at(1), withPatch, fromRecord(withPatch)).patches).toEqual(withPatch.patches);
  });

  it('caps stamps from the future at the reader’s clock plus skew', () => {
    const { owner, alex } = shared();
    const now = T0.getTime();
    const cheat = { ...alex, patches: [{ target: 'a', of: 'node', stamps: { color: now + 10 * MAX_SKEW }, color: 'pink' }] };
    const o = fromRecord(owner);
    o.nodes[0].color = 'blue';
    const owner2 = save(o, new Date(now + MAX_SKEW + 1), owner);
    expect(view(owner2, cheat, OWNER, now).nodes[0].color).toBe('blue');
  });

  it('ignores malformed patches and the same key in two layers', () => {
    const { owner } = shared();
    const alex = {
      ...save({ ...emptyCanvas('t', T0), nodes: [box('a', { x: 999 })] }, T0),
      patches: [
        { target: 'a', of: 'node', stamps: { place: 5 }, x: 'nope', y: 1 },
        { target: 'a', of: 'wat', stamps: { place: 5 } },
        { target: 'a', of: 'node', stamps: { content: 5 }, content: { $type: 'bogus' } },
        'junk',
      ],
    };
    const merged = view(owner, alex, OWNER);
    expect(merged.nodes.filter((n) => n.id === 'a')).toHaveLength(1);
    expect(merged.nodes[0]).toMatchObject({ x: 0, content: note('a') });
  });

  it('takes the latest name', () => {
    const { owner, alex } = shared();
    const base = view(owner, alex, ALEX);
    const edited = json(base);
    edited.name = 'Better plans';
    const alex2 = save(edited, at(10), alex, base);
    expect(view(owner, alex2, OWNER).name).toBe('Better plans');
  });

  it('keeps your card in your layer while someone else has it off, so bringing it back works', () => {
    const owner = save(
      { ...emptyCanvas('t', T0), nodes: [box('g', { content: group('G'), w: 600, h: 400 }), box('n', { parent: 'g', notes: [{ id: 'c1', text: 'hi' }] }), box('m')], edges: [{ id: 'e', from: 'n', to: 'm' }] },
      T0,
    );
    const alex = save(emptyCanvas('t', T0), T0);
    const base = view(owner, alex, ALEX);
    const off = json(base);
    off.nodes = off.nodes.filter((n) => n.id !== 'n' && n.id !== 'g');
    off.edges = [];
    const alex2 = save(off, at(100), alex, base);
    // The owner edits something else and saves while 'n' and its frame are hidden.
    const ownerView = view(owner, alex2, OWNER);
    expect(ownerView.nodes.map((n) => n.id)).toEqual(['m']);
    const edited = json(ownerView);
    edited.nodes[0].x = 5;
    const owner2 = save(edited, at(200), owner, ownerView);
    expect(owner2.nodes.map((n) => n.key).sort()).toEqual(['g', 'm', 'n']);
    expect(owner2.edges.map((e) => e.key)).toEqual(['e']);
    expect(owner2.comments?.map((c) => c.key)).toEqual(['c1']);
    // Alex undoes: everything is back, 'n' still in its frame.
    const alex3 = save(json(base), at(300), alex2, view(owner2, alex2, ALEX));
    const back = view(owner2, alex3, OWNER);
    expect(back.nodes.find((n) => n.id === 'n')).toMatchObject({ parent: 'g', notes: [{ id: 'c1', text: 'hi' }] });
    expect(back.edges.map((e) => e.id)).toEqual(['e']);
  });

  it('keeps a parent that is only hidden from this merge', () => {
    // Its frame is in a layer this merge didn't read.
    const plain = save({ ...emptyCanvas('t', T0), nodes: [box('n')] }, T0);
    const owner = { ...plain, nodes: [{ ...plain.nodes[0], parent: 'elsewhere' }] };
    const merged = view(owner, save(emptyCanvas('t', T0), T0), OWNER);
    expect(merged.nodes[0].parent).toBeUndefined();
    expect(save(merged, at(10), owner, merged).nodes[0].parent).toBe('elsewhere');
  });

  it('reads members other than the owner in DID order, whatever order they come in', () => {
    const owner = save(emptyCanvas('t', T0), T0);
    const b = { ...save({ ...emptyCanvas('t', T0), nodes: [box('dup', { x: 1 })] }, T0), name: 'B', nameAt: 5 };
    const c = { ...save({ ...emptyCanvas('t', T0), nodes: [box('dup', { x: 2 })] }, T0), name: 'C', nameAt: 5 };
    const one = mergeLayers([{ did: OWNER, value: owner }, { did: 'did:plc:b', value: b }, { did: 'did:plc:c', value: c }], OWNER, T0.getTime());
    const two = mergeLayers([{ did: OWNER, value: owner }, { did: 'did:plc:c', value: c }, { did: 'did:plc:b', value: b }], OWNER, T0.getTime());
    expect(two).toEqual(one);
    expect(one.name).toBe('C');
  });

  it('refuses a patch kind that only an object prototype has', () => {
    const { owner } = shared();
    const bad = { ...owner, patches: [{ target: 'a', of: 'constructor', stamps: { place: 1 } }, { target: 'a', of: '__proto__', stamps: { place: 1 } }] };
    expect(() => fromRecord(bad)).not.toThrow();
  });
});

describe('comment keys', () => {
  it('never writes the same comment key twice', () => {
    const c = { ...emptyCanvas('t', T0), nodes: [box('a', { notes: [{ id: 'k', text: 'one' }] }), box('b', { notes: [{ id: 'k', text: 'two' }] })] };
    const rec = save(c, T0);
    expect(rec.comments?.map((x) => x.key)).toEqual(['k', 'k-b']);
    expect(fromRecord(rec).nodes[1].notes).toEqual([{ id: 'k-b', text: 'two' }]);
  });
});

describe('collection frames from before collections were cards', () => {
  const col = 'at://did:plc:a/network.cosmik.collection/c';
  const card = 'at://did:plc:a/network.cosmik.card/1';
  const ref = (uri: string) => ({ $type: 'app.skyreader.canvas.board#recordRef' as const, uri });

  it('become plain groups of what they held, remembering the collection', () => {
    const rec = save({ ...emptyCanvas('t', T0), nodes: [box('f', { content: ref(col) }), box('a', { content: ref(card), parent: 'f' })], edges: [] }, T0);
    const c = fromRecord(rec);
    const f = c.nodes.find((n) => n.id === 'f')!;
    expect(f.content).toEqual(group());
    expect(f.fromCollection).toBe(col);
    expect(c.nodes.find((n) => n.id === 'a')!.parent).toBe('f');
    // Never stored: saving it again writes a plain group.
    expect(save(c, at(1000), rec).nodes.find((n) => n.key === 'f')!.content).toEqual(group());
  });

  it('leave a collection that holds nothing as the card that lists it', () => {
    const rec = save({ ...emptyCanvas('t', T0), nodes: [box('f', { content: ref(col) })], edges: [] }, T0);
    const f = fromRecord(rec).nodes[0];
    expect(f.content).toEqual(ref(col));
    expect(f.fromCollection).toBeUndefined();
  });
});
