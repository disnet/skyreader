// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyCanvas, GROUP, note } from '../canvas/model';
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
  it('puts it on the canvas once, then finds the group it made', () => {
    const from = addNode(note('see @Reading list'), { x: 0, y: 0 });
    openMention(coll, from.id);
    openMention(coll, from.id);
    const groups = board.canvas!.nodes.filter((n) => n.content.$type === GROUP);
    expect(groups).toHaveLength(1);
    expect(board.selected).toEqual([groups[0].id]);
    expect(board.canvas!.nodes).toHaveLength(1 + 1 + cards.length);
    expect(mentionTitle(coll)).not.toMatch(/Put this on the canvas/);
    // Not offered again as something to place.
    expect(mentionCandidates('Reading', from).some((c) => c.href === coll)).toBe(false);
  });
});
