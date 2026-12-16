import { describe, expect, it } from 'vitest';
import { group, note, type CanvasEdge, type CanvasNode } from './model';
import { buildOutline, outlineMarkdown, outlineSize, readingOrder } from './outline';

const n = (id: string, x: number, y: number, extra: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  x,
  y,
  w: 100,
  h: 60,
  content: note(id),
  ...extra,
});
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('readingOrder', () => {
  it('reads rows top to bottom and left to right, tolerating ragged rows', () => {
    const nodes = [n('c', 300, 10), n('d', 0, 200), n('a', 0, 0), n('b', 150, 30)];
    expect(ids(readingOrder(nodes))).toEqual(['a', 'b', 'c', 'd']);
  });

  it("doesn't let a tall item swallow the rows beside it", () => {
    const tall = n('tall', 0, 0, { h: 600 });
    const nodes = [tall, n('r2a', 200, 300), n('r1b', 350, 0), n('r1a', 200, 0), n('r2b', 350, 300)];
    expect(ids(readingOrder(nodes))).toEqual(['r1a', 'r1b', 'tall', 'r2a', 'r2b']);
  });
});

describe('buildOutline', () => {
  it('nests members under their group, each level in reading order', () => {
    const g = n('g', 0, 300, { w: 600, h: 300, content: group('Ideas') });
    const nodes = [n('m2', 200, 400, { parent: 'g' }), g, n('top', 0, 0), n('m1', 20, 400, { parent: 'g' })];
    const out = buildOutline(nodes, []);
    expect(ids(out.map((i) => i.node))).toEqual(['top', 'g']);
    expect(ids(out[1].children.map((i) => i.node))).toEqual(['m1', 'm2']);
    expect(outlineSize(out)).toBe(4);
  });

  it('puts nodes whose parent is missing at the top', () => {
    const out = buildOutline([n('a', 0, 0, { parent: 'gone' })], []);
    expect(ids(out.map((i) => i.node))).toEqual(['a']);
  });

  it('lists every node once even if parents loop', () => {
    const out = buildOutline([n('a', 0, 0, { parent: 'b' }), n('b', 0, 100, { parent: 'a' })], []);
    expect(outlineSize(out)).toBe(2);
  });

  it('lists each connection under the item it starts from', () => {
    const edges: CanvasEdge[] = [{ id: 'e', from: 'b', to: 'a', connectionType: 'SUPPORTS' }];
    const out = buildOutline([n('a', 0, 0), n('b', 0, 200)], edges);
    expect(out[0].links).toEqual([]);
    expect(ids(out[1].links)).toEqual(['e']);
  });
});

describe('outlineMarkdown', () => {
  it('writes a nested list with groups in bold and connections under their item', () => {
    const nodes = [n('g', 0, 0, { w: 600, h: 300, content: group('Ideas') }), n('x', 20, 60, { parent: 'g' }), n('y', 0, 400)];
    const edges: CanvasEdge[] = [
      { id: 'e1', from: 'x', to: 'y', connectionType: 'SUPPORTS', note: 'because\nreasons' },
      { id: 'e2', from: 'y', to: 'x', connectionType: 'RELATED' },
    ];
    const titles: Record<string, string> = { g: 'Ideas', x: 'First\nthought', y: 'Second' };
    const md = outlineMarkdown('My board', buildOutline(nodes, edges), (id) => ({ title: titles[id], isGroup: id === 'g' }));
    expect(md).toBe(
      ['# My board', '', '- **Ideas**', '  - First thought', '    - → Supports: Second (because reasons)', '- Second', '  - — Related: First thought', ''].join('\n'),
    );
  });
});
