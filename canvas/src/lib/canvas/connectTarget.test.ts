import { describe, expect, it } from 'vitest';
import { tapTarget } from './connectTarget';
import { GROUP, note, type CanvasNode } from './model';

const card = (id: string, x: number, y: number, parent?: string): CanvasNode => ({ id, x, y, w: 100, h: 100, content: note(id), ...(parent ? { parent } : {}) });
const group = (id: string, x: number, y: number, size: number, parent?: string): CanvasNode => ({ ...card(id, x, y, parent), w: size, h: size, content: { $type: GROUP, name: id } as CanvasNode['content'] });

describe('tapTarget', () => {
  it('is the topmost card under the tap, and nothing on open canvas', () => {
    const nodes = [card('a', 0, 0), card('b', 200, 0), card('c', 250, 0)];
    expect(tapTarget(nodes, 'a', { x: 260, y: 50 })?.id).toBe('c');
    expect(tapTarget(nodes, 'a', { x: 500, y: 500 })).toBeUndefined();
  });

  it('is nothing on the card itself, whatever lies behind it', () => {
    const at = { x: 50, y: 50 };
    expect(tapTarget([card('b', 0, 0), card('a', 0, 0)], 'a', at)).toBeUndefined();
    expect(tapTarget([group('g', -50, -50, 400), card('a', 0, 0)], 'a', at)).toBeUndefined();
  });

  it('takes a group anywhere on it', () => {
    expect(tapTarget([group('g', 200, 0, 400), card('a', 0, 0)], 'a', { x: 500, y: 300 })?.id).toBe('g');
  });

  it('takes the groups a card is in only by their titles, however deep', () => {
    const outer = group('outer', 0, 0, 900);
    const inner = group('inner', 100, 100, 500, 'outer');
    const a = card('a', 200, 200, 'inner');
    for (const nodes of [[outer, inner, a], [inner, outer, a]]) {
      expect(tapTarget(nodes, 'a', { x: 850, y: 850 })).toBeUndefined();
      expect(tapTarget(nodes, 'a', { x: 550, y: 550 })).toBeUndefined();
      expect(tapTarget(nodes, 'a', { x: 850, y: 5 })?.id).toBe('outer');
    }
  });

  it('goes by the card that was pressed, where its name or notes stand outside its box', () => {
    const nodes = [group('g', 200, 0, 600), card('a', 0, 0), card('b', 500, 200, 'g')];
    expect(tapTarget(nodes, 'a', { x: 400, y: 220 }, 'b')?.id).toBe('b');
    expect(tapTarget(nodes, 'a', { x: 400, y: 220 }, 'a')).toBeUndefined();
  });
});
