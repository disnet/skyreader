import { env } from 'cloudflare:test';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handleSavedTrash } from '../src/routes/saved-trash';
import { restoreSavedTrash } from '../src/services/saved-trash';
import * as mirror from '../src/services/spaces/mirror';
import * as settings from '../src/routes/settings';
import { storedFileBytes } from '../src/services/archive/snapshot-images';
import type { Session } from '../src/types';

// The routes over the trash, and what a reader's own delete puts there. Moving in
// what another app removed, restoring and purging are in spaces-backfill.spec.ts.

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
  it('shows nothing and restores nothing while saves are backed by Semble or Margin', async () => {
    await trash('3ltrash000001', 10);
    vi.spyOn(settings, 'getUserSettings').mockResolvedValue({
      backing: { provider: 'margin' },
    } as Awaited<ReturnType<typeof settings.getUserSettings>>);
    const list = await handleSavedTrash(
      new Request('https://x/api/saved/trash'),
      env,
      session,
      ctx
    );
    expect(await list.json()).toEqual({ saves: [], total: 0 });
    const res = await handleSavedTrash(
      new Request('https://x/api/saved/trash/restore', {
        method: 'POST',
        body: JSON.stringify({ rkeys: ['3ltrash000001'] }),
      }),
      env,
      session,
      ctx
    );
    expect(res.status).toBe(409);
  });

  it("doesn't count a trashed save's file against storage", async () => {
    await env.DB.prepare('DELETE FROM saved_files WHERE user_did = ?').bind(DID).run();
    await env.DB.batch(
      ['3ltrash000001', '3lkept0000001'].map((rkey) =>
        env.DB.prepare(
          `INSERT INTO saved_files (user_did, rkey, r2_key, mime_type, size, sha256, created_at)
           VALUES (?, ?, ?, 'application/pdf', 100, 'abc', 1)`
        ).bind(DID, rkey, `files/${rkey}`)
      )
    );
    await trash('3ltrash000001', 10);
    expect(await storedFileBytes(env, DID)).toBe(100);
  });

  it('lists the trash, newest first', async () => {
    await trash('3ltrash000001', 10);
    await trash('3ltrash000002', 20);
    const res = await handleSavedTrash(new Request('https://x/api/saved/trash'), env, session, ctx);
    const body = (await res.json()) as {
      saves: Array<{ rkey: string; expiresAt: number }>;
      total: number;
    };
    expect(body.total).toBe(2);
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

  it('lists nothing for a page the reader has saved again', async () => {
    await trash('3ltrash000001', 10);
    await env.DB.prepare(
      `INSERT INTO saved_articles (user_did, rkey, url, source, saved_at, created_at)
       VALUES (?, '3lagain000000', 'https://a.test/3ltrash000001', 'url', 1, 1)`
    )
      .bind(DID)
      .run();
    const res = await handleSavedTrash(new Request('https://x/api/saved/trash'), env, session, ctx);
    expect(await res.json()).toEqual({ saves: [], total: 0 });
  });

  it('deletes for good only what was asked, with its file, and never a save put back', async () => {
    for (const rkey of ['3ltrash000001', '3ltrash000002', '3ltrash000003']) await trash(rkey, 10);
    await env.DB.prepare('DELETE FROM saved_files WHERE user_did = ?').bind(DID).run();
    await env.DB.batch(
      ['3ltrash000001', '3ltrash000002', '3ltrash000003'].map((rkey) =>
        env.DB.prepare(
          `INSERT INTO saved_files (user_did, rkey, r2_key, mime_type, size, sha256, created_at)
           VALUES (?, ?, ?, 'application/pdf', 100, 'abc', 1)`
        ).bind(DID, rkey, `files/${rkey}`)
      )
    );
    vi.spyOn(mirror, 'mirrorSaveToSpace').mockResolvedValue();
    // Put back: its row is live, even were its entry still there.
    await restoreSavedTrash(env, DID, ['3ltrash000003']);
    await trash('3ltrash000003', 10);
    const sent = vi.spyOn(env.JOBS, 'sendBatch').mockResolvedValue(undefined as never);

    const res = await handleSavedTrash(
      new Request('https://x/api/saved/trash/delete', {
        method: 'POST',
        body: JSON.stringify({ rkeys: ['3ltrash000001', '3ltrash000003'] }),
      }),
      env,
      session,
      ctx
    );
    expect(res.status).toBe(200);
    const left = async (table: string) =>
      (
        await env.DB.prepare(`SELECT rkey FROM ${table} WHERE user_did = ? ORDER BY rkey`)
          .bind(DID)
          .all<{ rkey: string }>()
      ).results.map((r) => r.rkey);
    expect(await left('saved_trash')).toEqual(['3ltrash000002']);
    expect(await left('saved_files')).toEqual(['3ltrash000002', '3ltrash000003']);
    expect([...sent.mock.calls[0][0]].map((m) => m.body)).toMatchObject([
      { type: 'saved.cleanup', did: DID, rkeys: ['3ltrash000001'] },
    ]);
  });

  it('refuses a malformed restore', async () => {
    const bodies = [
      ...[[], ['../x'], 'x', Array.from({ length: 51 }, () => '3ltrash000001')].map((rkeys) => ({
        rkeys,
      })),
      null,
      7,
    ];
    for (const body of bodies) {
      const res = await handleSavedTrash(
        new Request('https://x/api/saved/trash/restore', {
          method: 'POST',
          body: JSON.stringify(body),
        }),
        env,
        session,
        ctx
      );
      expect(res.status).toBe(400);
    }
  });
});
