// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyCanvas, GROUP, isFrame, RECORD_REF } from './model';
import { collectionGroup, insertPayload } from './insert';
import { board } from './store.svelte';

beforeEach(() => {
  board.rkey = null; // keeps saving off
  board.canvas = emptyCanvas('t');
});

describe('dropping a collection', () => {
  it('lands as one card that lists it, not a group of copies', () => {
    const cards = ['at://did:plc:a/network.cosmik.card/1', 'at://did:plc:a/network.cosmik.card/2'];
    const uri = 'at://did:plc:a/network.cosmik.collection/c';
    const ids = insertPayload({ kind: 'collection', uri, cid: 'bafy', name: 'Reading list', cardUris: cards }, { x: 0, y: 0 }, { exact: true });
    expect(ids).toHaveLength(1);
    const n = board.canvas!.nodes.find((x) => x.id === ids[0])!;
    expect(n.content).toEqual({ $type: RECORD_REF, uri, cid: 'bafy' });
    expect(isFrame(n)).toBe(false);
    expect(board.canvas!.nodes).toHaveLength(1);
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
