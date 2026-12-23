import { describe, expect, it } from 'vitest';
import { exampleCanvas, EXAMPLE_NAME } from './example';
import { emptyCanvas, NOTE } from './model';
import { fromRecord, toRecord } from './record';
import { connectionType } from './connectionTypes';

describe('example canvas', () => {
  it('has cards and connections between them, with known connection types', () => {
    const { nodes, edges } = exampleCanvas();
    expect(nodes.length).toBeGreaterThanOrEqual(3);
    expect(edges.length).toBeGreaterThanOrEqual(2);
    const ids = new Set(nodes.map((n) => n.id));
    expect(ids.size).toBe(nodes.length);
    for (const e of edges) {
      expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
      if (e.connectionType) expect(connectionType(e.connectionType), e.connectionType).toBeDefined();
    }
  });

  it('survives being written and read back', () => {
    const ex = exampleCanvas();
    const back = fromRecord(toRecord({ ...emptyCanvas(EXAMPLE_NAME), ...ex }));
    expect(back.name).toBe(EXAMPLE_NAME);
    expect(back.nodes.map((n) => n.id)).toEqual(ex.nodes.map((n) => n.id));
    expect(back.edges.map((e) => [e.from, e.to, e.connectionType])).toEqual(ex.edges.map((e) => [e.from, e.to, e.connectionType]));
    expect(back.nodes.filter((n) => n.content.$type === NOTE).every((n) => 'text' in n.content && n.content.text.length <= 2000)).toBe(true);
  });

  it('names no keys or clicks when worded for touch', () => {
    const { nodes, edges } = exampleCanvas(true);
    const text = nodes.map((n) => ('text' in n.content ? n.content.text : '')).join(' ');
    expect(text).not.toMatch(/press|click|scroll|shift/i);
    expect(edges).toHaveLength(exampleCanvas().edges.length);
  });

  it('makes fresh ids each time, so two examples never share cards', () => {
    const a = exampleCanvas().nodes.map((n) => n.id);
    const b = new Set(exampleCanvas().nodes.map((n) => n.id));
    expect(a.some((id) => b.has(id))).toBe(false);
  });
});
