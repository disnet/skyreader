import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handleSavedTrash } from '../src/routes/saved-trash';
import * as mirror from '../src/services/spaces/mirror';
import type { Session } from '../src/types';

// The routes over the trash for saves another app removed from the private
// space. The trash itself (moving in, restoring, purging) is covered with the
// pass that fills it, in spaces-backfill.spec.ts.

const DID = 'did:plc:savedtrashroute';
const session = { did: DID, grantedScopes: 'atproto' } as Session;
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

async function trash(rkey: string, trashedAt: number) {
  await env.DB.prepare(
    `INSERT INTO saved_trash (user_did, rkey, url, title, saved_at, row_json, trashed_at)
     VALUES (?, ?, ?, 'Gone', 1, ?, ?)`
  )
    .bind(
      DID,
      rkey,
      `https://a.test/${rkey}`,
      JSON.stringify({
        user_did: 'did:plc:someoneelse',
        rkey: 'ignored',
        url: `https://a.test/${rkey}`,
        title: 'Gone',
        source: 'url',
        saved_at: 1,
        created_at: 1,
        not_a_column: 'x',
      }),
      trashedAt
    )
    .run();
}

beforeEach(async () => {
  for (const table of ['saved_articles', 'saved_trash', 'user_settings']) {
    await env.DB.prepare(`DELETE FROM ${table} WHERE user_did = ?`).bind(DID).run();
  }
  waits.length = 0;
  vi.restoreAllMocks();
});

describe('saved trash routes', () => {
  it('lists the trash, newest first', async () => {
    await trash('3ltrash000001', 10);
    await trash('3ltrash000002', 20);
    const res = await handleSavedTrash(new Request('https://x/api/saved/trash'), env, session, ctx);
    const body = (await res.json()) as { saves: Array<{ rkey: string; expiresAt: number }> };
    expect(body.saves.map((s) => s.rkey)).toEqual(['3ltrash000002', '3ltrash000001']);
    expect(body.saves[0].expiresAt).toBe(20 + 30 * 24 * 60 * 60 * 1000);
  });

  it("restores into the reader's own row, and mirrors it back to the space", async () => {
    await trash('3ltrash000001', 10);
    const mirrored = vi.spyOn(mirror, 'mirrorSaveToSpace').mockResolvedValue();
    const res = await handleSavedTrash(
      new Request('https://x/api/saved/trash/restore', {
        method: 'POST',
        body: JSON.stringify({ rkeys: ['3ltrash000001'] }),
      }),
      env,
      session,
      ctx
    );
    expect(await res.json()).toEqual({
      restored: ['3ltrash000001'],
      alreadySaved: [],
      missing: [],
    });
    await Promise.all(waits);
    expect(mirrored).toHaveBeenCalledWith(env, session, '3ltrash000001');
    // Whose it is and its key come from the request, whatever the stored row says.
    expect(
      await env.DB.prepare('SELECT user_did, title FROM saved_articles WHERE rkey = ?')
        .bind('3ltrash000001')
        .first()
    ).toEqual({ user_did: DID, title: 'Gone' });
  });

  it('refuses a malformed restore', async () => {
    for (const rkeys of [[], ['../x'], 'x', Array.from({ length: 51 }, () => '3ltrash000001')]) {
      const res = await handleSavedTrash(
        new Request('https://x/api/saved/trash/restore', {
          method: 'POST',
          body: JSON.stringify({ rkeys }),
        }),
        env,
        session,
        ctx
      );
      expect(res.status).toBe(400);
    }
  });
});
