import { expect, it, vi } from 'vitest';
import type { SkyboardContents } from '../sources/skyboard';

const BOARD = 'at://did:plc:a/dev.skyboard.board/b';
const T1 = 'at://did:plc:a/dev.skyboard.task/1';
const T2 = 'at://did:plc:a/dev.skyboard.task/2';
/** Each read waits here for the test to answer it. */
const reads: ((uris: string[]) => void)[] = [];

vi.mock('../sources/skyboard', async (orig) => ({
  ...(await orig<typeof import('../sources/skyboard')>()),
  readBoard: () =>
    new Promise<SkyboardContents>((go) =>
      reads.push((uris) =>
        go({
          board: { uri: BOARD, cid: 'c', name: 'B', columns: [], labels: [], open: false },
          columns: [{ name: 'To do', uris }],
          tasks: new Map(uris.map((uri) => [uri, { uri, title: uri, column: 'To do', labels: [] }])),
          partial: false,
        }),
      ),
    ),
}));

import { collectionMembers, refreshCollection } from './collections.svelte';
import { peekResolved } from './resolve.svelte';

const settle = () => new Promise((r) => setTimeout(r, 0));

it('keeps the latest read of a board, and re-reads the cards of tasks that left it', async () => {
  expect(collectionMembers(BOARD)).toEqual({ state: 'loading' });
  await settle();
  reads[0]([T1, T2]);
  await settle();
  expect(collectionMembers(BOARD)).toMatchObject({ state: 'ok', uris: [T1, T2], sections: [{ name: 'To do' }] });
  expect(peekResolved(T2)?.state).toBe('ok');

  refreshCollection(BOARD);
  refreshCollection(BOARD);
  reads[2]([T1]);
  await settle();
  reads[1]([T1, T2]);
  await settle();
  expect(collectionMembers(BOARD)).toMatchObject({ state: 'ok', uris: [T1] });
  expect(peekResolved(T2)).toBeUndefined();
});
