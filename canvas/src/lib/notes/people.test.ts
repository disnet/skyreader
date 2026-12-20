import { describe, expect, it } from 'vitest';
import { emptyCanvas, note, type CanvasNode } from '../canvas/model';
import { toRecord } from '../canvas/record';
import { isPersonHref, layerMentions, layerTexts, mentionedIn, personDid, personHref, plainText } from './people';

const ALICE = 'did:plc:alice123';
const BOB = 'did:web:bob.example.com';
const box = (id: string, text: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({ id, x: 0, y: 0, w: 200, h: 100, content: note(text), ...extra });

describe('person mentions', () => {
  it('are links to a DID, told apart from records', () => {
    expect(personHref(ALICE)).toBe(`at://${ALICE}`);
    expect(personDid(`at://${ALICE}`)).toBe(ALICE);
    expect(isPersonHref(`at://${ALICE}/app.bsky.feed.post/3k`)).toBe(false);
    expect(personDid('#card-abc')).toBeNull();
  });

  it('are found in Markdown, once each', () => {
    const text = `hi [@alice.test](at://${ALICE}) and [@bob](at://${BOB}), again [@alice](at://${ALICE}); not [a post](at://${ALICE}/app.bsky.feed.post/1)`;
    expect(mentionedIn(text)).toEqual([ALICE, BOB]);
    expect(plainText(text)).toBe('hi @alice.test and @bob, again @alice; not a post');
  });
});

describe('a layer’s text', () => {
  const layer = {
    nodes: [
      { key: 'n1', content: { $type: 'x#note', text: `ask [@a](at://${ALICE})` }, stamps: { content: 5 } },
      { key: 'n2', content: { $type: 'x#recordRef', uri: 'at://x/y/z' } },
    ],
    edges: [{ key: 'e1', from: 'n1', to: 'n2', note: `why [@b](at://${BOB})` }],
    comments: [{ key: 'c1', target: 'n2', text: 'a comment' }],
    patches: [
      { target: 'their', of: 'node', content: { text: `edited [@a](at://${ALICE})` }, stamps: { content: 9 } },
      { target: 'theirEdge', of: 'edge', note: 'n', stamps: { meaning: 3 } },
    ],
  };

  it('covers notes, connections, comments and patches, with where they are', () => {
    expect(layerTexts(layer)).toEqual([
      { key: 'node:n1', text: `ask [@a](at://${ALICE})`, target: 'n1', at: 5 },
      { key: 'comment:c1', text: 'a comment', target: 'n2', at: undefined },
      { key: 'edge:e1', text: `why [@b](at://${BOB})`, target: 'n1', at: undefined },
      { key: 'patch:node:their', text: `edited [@a](at://${ALICE})`, target: 'their', at: 9 },
      { key: 'patch:edge:theirEdge', text: 'n', at: 3 },
    ]);
    expect(layerMentions(layer)).toEqual([ALICE, BOB]);
  });

  it('shrugs off records that aren’t shaped right', () => {
    expect(layerTexts(null)).toEqual([]);
    expect(layerTexts({ nodes: 'no', comments: [null, 3, { key: 1 }] })).toEqual([]);
  });

  it('is listed in the record’s mentions, and only when there are any', () => {
    const canvas = { ...emptyCanvas('t'), nodes: [box('a', `hey [@a](at://${ALICE})`), box('b', 'plain')] };
    expect(toRecord(canvas).mentions).toEqual([ALICE]);
    expect(toRecord({ ...canvas, nodes: [box('b', 'plain')] })).not.toHaveProperty('mentions');
    const withComment = { ...canvas, nodes: [box('b', 'plain', { notes: [{ id: 'c', text: `cc [@b](at://${BOB})` }] })] };
    expect(toRecord(withComment).mentions).toEqual([BOB]);
  });
});
