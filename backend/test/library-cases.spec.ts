import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibrarySave } from '../src/services/library-sync';
import { setUp, seedLibrary, type Library } from './library-helpers';

// The cases every app runs too (shared/library/README.md), against the real thing.

type Action = { id?: string } & Record<string, unknown>;
interface Case extends Partial<Library> {
  name: string;
  actions: Action[];
  refused?: number[];
  after: { saves?: Partial<LibrarySave>[]; collections?: { id: string }[]; gone?: string[] };
}
const files = import.meta.glob<Case[]>('../../shared/library/cases/*.json', {
  eager: true,
  import: 'default',
});

let app: Awaited<ReturnType<typeof setUp>>;
beforeEach(async () => {
  app = await setUp();
});

it('finds the cases', () => expect(Object.keys(files).length).toBeGreaterThan(5));

for (const [path, cases] of Object.entries(files)) {
  describe(path.split('/').pop()!.replace('.json', ''), () => {
    it.each(cases)(
      '$name',
      async ({ saves = [], collections = [], actions, refused = [], after }) => {
        await seedLibrary(app.did, { saves, collections });
        const sent = actions.map((action, i) => ({ id: `a${i}`, ...action }));
        const answer = actions.map((_, i) => !refused.includes(i));
        // Again as if the first answer never got here, then as if none had been noted as done.
        for (const round of ['sent', 'sent again', 'applied again']) {
          if (round === 'applied again') {
            await env.DB.prepare('DELETE FROM library_actions WHERE user_did = ?')
              .bind(app.did)
              .run();
          }
          const { status, body } = await app.send(sent);
          expect(status).toBe(200);
          expect(body.results.map((r: { ok: boolean }) => r.ok)).toEqual(answer);
          const page = await app.library();
          const matches = (actual: object | undefined, wanted: object) => {
            expect(actual).toBeDefined();
            for (const [field, value] of Object.entries(wanted)) {
              expect((actual as Record<string, unknown>)[field], `${round}: ${field}`).toEqual(
                value
              );
            }
          };
          for (const save of after.saves ?? []) {
            matches(
              page.saves.find((s) => s.rkey === save.rkey),
              save
            );
          }
          for (const collection of after.collections ?? []) {
            matches(
              page.collections.find((c) => c.id === collection.id),
              collection
            );
          }
          const there = [...page.saves.map((s) => s.rkey), ...page.collections.map((c) => c.id)];
          for (const key of after.gone ?? []) expect(there).not.toContain(key);
        }
      }
    );
  });
}
