import { describe, expect, it } from 'vitest';
import { emptyCanvas, note, type CanvasNode, type CanvasRecord, type StoredCanvasRecord } from './model';
import { fromRecord, mergeLayers, toRecord } from './record';
import { editText, readBytes, storedBytes, textOf } from './noteText';

const TIM = 'did:plc:tim';
const ALEX = 'did:plc:alex';
const json = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const card = (id: string, text: string): CanvasNode => ({ id, x: 0, y: 0, w: 200, h: 100, content: note(text) });
const textIn = (c: CanvasRecord, id: string) => {
  const n = c.nodes.find((n) => n.id === id)!;
  return n.content.$type === 'com.disnetdev.epsilon.canvas#note' ? n.content.text : null;
};
const setText = (c: CanvasRecord, id: string, text: string): CanvasRecord => ({
  ...c,
  nodes: c.nodes.map((n) => (n.id === id ? { ...n, content: note(text) } : n)),
});

/** Tim's canvas with one note, shared with Alex (who has an empty layer). */
function start(text = 'hello world') {
  const tim = json(toRecord({ ...emptyCanvas('Plans'), nodes: [card('n1', text)] }, new Date(1000)));
  const alex = json(toRecord(emptyCanvas('Plans'), new Date(1000)));
  return { tim, alex };
}
const view = (layers: { tim: unknown; alex: unknown }, self: string) =>
  mergeLayers(
    [
      { did: TIM, value: layers.tim },
      { did: ALEX, value: layers.alex },
    ],
    self,
    5000,
  );
/** One member's save after editing the note from what they last saw. */
function edit(layers: { tim: StoredCanvasRecord; alex: StoredCanvasRecord }, who: 'tim' | 'alex', text: string, when: number, client: number) {
  const self = who === 'tim' ? TIM : ALEX;
  const seen = view(layers, self);
  return json(toRecord(setText(seen, 'n1', text), new Date(when), layers[who], seen, { texts: true, clientID: client }));
}

describe('note text on a shared canvas', () => {
  it('keeps both people’s edits when they type in the same note at once', () => {
    const layers = start();
    const tim = edit(layers, 'tim', 'hello brave world', 2000, 11);
    const alex = edit(layers, 'alex', 'hello world!', 2001, 22);
    const both = { tim, alex };
    expect(textIn(view(both, TIM), 'n1')).toBe('hello brave world!');
    expect(textIn(view(both, ALEX), 'n1')).toBe('hello brave world!');
  });

  it('doesn’t repeat an edit on later saves', () => {
    let layers = start();
    layers = { ...layers, tim: edit(layers, 'tim', 'hello brave world', 2000, 11) };
    layers = { ...layers, alex: edit(layers, 'alex', 'hello brave world!', 3000, 22) };
    layers = { ...layers, tim: edit(layers, 'tim', 'Hello brave world!', 4000, 11) };
    expect(textIn(view(layers, ALEX), 'n1')).toBe('Hello brave world!');
  });

  it('agrees on text that was there before anyone’s edits, even when both start from it', () => {
    const layers = start('one two');
    const tim = edit(layers, 'tim', 'zero one two', 2000, 11);
    const alex = edit(layers, 'alex', 'one two three', 2001, 22);
    expect(textIn(view({ tim, alex }, TIM), 'n1')).toBe('zero one two three');
  });

  it('writes nothing extra on a canvas that isn’t shared', () => {
    const c = { ...emptyCanvas('Mine'), nodes: [card('n1', 'a')] };
    const first = json(toRecord(c, new Date(1000)));
    const next = toRecord(setText(c, 'n1', 'ab'), new Date(2000), first, c);
    expect(next.texts).toBeUndefined();
  });

  it('stores updates as atproto bytes and reads them back', () => {
    const u = editText('n1', 'abc', [], undefined, undefined, 5)!;
    const back = readBytes(json(storedBytes(u)))!;
    expect(textOf([back])).toBe('abc');
  });

  it('keeps a heavily edited note’s update small', () => {
    let own: Uint8Array | undefined;
    let text = '';
    for (let i = 0; i < 400; i++) {
      const next = i % 2 ? text.slice(0, -20) : text + 'x'.repeat(40);
      own = editText('n1', next, [], own, text, 7);
      text = next;
    }
    expect(textOf([own])).toBe(text);
    expect(own!.length).toBeLessThan(20000);
  });

  it('skips an update that won’t parse instead of failing the canvas', () => {
    const layers = start();
    const tim = edit(layers, 'tim', 'hello brave world', 2000, 11);
    const alex = edit(layers, 'alex', 'hello world!', 2001, 22);
    const bad = json(alex) as StoredCanvasRecord & { texts: { update: { $bytes: string } }[] };
    bad.texts[0].update.$bytes = 'AAEC/////////w';
    expect(() => view({ tim, alex: bad }, TIM)).not.toThrow();
  });

  it('shows a newer plain-text edit (from an older build), and the next edit builds on it', () => {
    let layers = start();
    layers = { ...layers, tim: edit(layers, 'tim', 'hello brave world', 2000, 11) };
    // Alex's older build: a plain patch, no Yjs edits.
    const seen = view(layers, ALEX);
    layers = { ...layers, alex: json(toRecord(setText(seen, 'n1', 'rewritten'), new Date(3000), layers.alex, seen)) };
    expect(textIn(view(layers, TIM), 'n1')).toBe('rewritten');
    layers = { ...layers, tim: edit(layers, 'tim', 'rewritten twice', 4000, 11) };
    expect(textIn(view(layers, ALEX), 'n1')).toBe('rewritten twice');
  });

  it('never splits an emoji', () => {
    const layers = start('a😀');
    const tim = edit(layers, 'tim', 'a😃😀', 2000, 11);
    expect(textIn(view({ ...layers, tim }, ALEX), 'n1')).toBe('a😃😀');
  });

  it('doesn’t keep deleted words in the record', () => {
    let layers = start('note');
    layers = { ...layers, tim: edit(layers, 'tim', 'note hunter2', 2000, 11) };
    layers = { ...layers, tim: edit(layers, 'tim', 'note', 3000, 11) };
    const bytes = readBytes((layers.tim as StoredCanvasRecord).texts![0].update)!;
    expect(new TextDecoder().decode(bytes)).not.toContain('hunter2');
    expect(textIn(view(layers, ALEX), 'n1')).toBe('note');
  });

  it('keeps the plain text when a layer’s edits build on others not read', () => {
    let layers = start();
    layers = { ...layers, tim: edit(layers, 'tim', 'hello brave world', 2000, 11) };
    layers = { ...layers, alex: edit(layers, 'alex', 'hello brave world!', 3000, 22) };
    // Alex's layer alone: his edit sits on Tim's words.
    const alone = fromRecord(layers.alex);
    expect(alone.nodes.find((n) => n.id === 'n1')).toBeUndefined(); // Tim's note isn't in Alex's layer
    expect(() => toRecord(alone, new Date(4000), layers.alex, alone, { texts: true, clientID: 22 })).not.toThrow();
    const again = toRecord(alone, new Date(4000), layers.alex, alone, { texts: true, clientID: 22 });
    expect(again.texts?.map((t) => t.target)).toEqual(['n1']); // still kept for Tim's note
  });

  it('lets a note too big for edits merge as plain text', () => {
    const big = 'y'.repeat(19_990);
    const layers = start('x');
    const tim = edit(layers, 'tim', big, 2000, 11);
    expect((tim as StoredCanvasRecord).texts).toBeUndefined();
    expect(textIn(view({ ...layers, tim }, ALEX), 'n1')).toBe(big);
  });
});
