// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyCanvas, group, GROUP, note, RECORD_REF } from '../canvas/model';
import { addNode, board } from '../canvas/store.svelte';
import { library } from '../library.svelte';
import { mentionCandidates, mentionTitle, openMention } from './mentions';

const coll = 'at://did:plc:a/network.cosmik.collection/c';
const cards = ['at://did:plc:a/network.cosmik.card/1', 'at://did:plc:a/network.cosmik.card/2'];

beforeEach(() => {
  board.rkey = null; // keeps saving off
  board.canvas = emptyCanvas('t');
  library.semble = {
    collections: [{ uri: coll, name: 'Reading list', cardUris: cards }],
    cards: new Map(),
    loose: [],
  } as unknown as typeof library.semble;
});

describe('mentioning a collection', () => {
  it('puts its card on the canvas once, then finds that card', () => {
    const from = addNode(note('see @Reading list'), { x: 0, y: 0 });
    openMention(coll, from.id);
    openMention(coll, from.id);
    const lists = board.canvas!.nodes.filter((n) => n.content.$type === RECORD_REF && n.content.uri === coll);
    expect(lists).toHaveLength(1);
    expect(board.selected).toEqual([lists[0].id]);
    expect(board.canvas!.nodes).toHaveLength(2);
    expect(mentionTitle(coll)).not.toMatch(/Put this on the canvas/);
    // Not offered again as something to place.
    expect(mentionCandidates('Reading', from).some((c) => c.href === coll)).toBe(false);
  });

  it('finds a group its cards were copied into', () => {
    const from = addNode(note('see @Reading list'), { x: 0, y: 0 });
    const g = addNode(group('Reading list'), { x: 400, y: 0 });
    for (const uri of cards) board.canvas!.nodes.push({ id: uri, x: 410, y: 40, w: 100, h: 60, content: { $type: RECORD_REF, uri }, parent: g.id });
    openMention(coll, from.id);
    expect(board.selected).toEqual([g.id]);
    expect(board.canvas!.nodes.filter((n) => n.content.$type === GROUP)).toHaveLength(1);
  });
});
