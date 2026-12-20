// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyCanvas, GROUP, RECORD_REF } from './model';
import { collectionGroup, insertPayload } from './insert';
import { board } from './store.svelte';

beforeEach(() => {
  board.rkey = null; // keeps saving off
  board.canvas = emptyCanvas('t');
});

describe('dropping a collection', () => {
  it('lands as a plain group named for it, holding its cards', () => {
    const cards = ['at://did:plc:a/network.cosmik.card/1', 'at://did:plc:a/network.cosmik.card/2'];
    const ids = insertPayload(
      { kind: 'collection', uri: 'at://did:plc:a/network.cosmik.collection/c', name: 'Reading list', cardUris: cards },
      { x: 0, y: 0 },
      { exact: true },
    );
    const [g, ...rest] = ids.map((id) => board.canvas!.nodes.find((n) => n.id === id)!);
    // A group, not a reference to the collection: nothing on it looks like it follows the collection.
    expect(g.content).toEqual({ $type: GROUP, label: 'Reading list' });
    expect(g.color).toBeUndefined();
    expect(rest.map((n) => n.content.$type)).toEqual([RECORD_REF, RECORD_REF]);
    expect(rest.map((n) => ('uri' in n.content ? n.content.uri : null))).toEqual(cards);
    expect(rest.every((n) => n.parent === g.id)).toBe(true);
  });

  it('keeps a name within a group name’s length, and an unnamed one untitled', () => {
    const long = '😀'.repeat(70);
    expect(collectionGroup(long)).toEqual({ $type: GROUP, label: '😀'.repeat(64) });
    expect(collectionGroup('  ')).toEqual({ $type: GROUP });
  });
});

describe('collection names', () => {
  it('cuts by grapheme, and takes a name that is not text as untitled', () => {
    const family = '👨‍👩‍👧';
    expect(collectionGroup(family.repeat(70))).toEqual({ $type: GROUP, label: family.repeat(64) });
    expect(collectionGroup(5)).toEqual({ $type: GROUP });
    expect(collectionGroup(undefined)).toEqual({ $type: GROUP });
  });
});
