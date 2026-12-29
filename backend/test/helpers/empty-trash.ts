import { env } from 'cloudflare:test';
import { vi } from 'vitest';
import { runJob, type Job } from '../../src/services/jobs';
import { deleteFromTrash, listSavedTrash } from '../../src/services/saved-trash';

/** Delete all of a reader's trash for good, cleanup jobs and all. Returns the rkeys it held. */
export async function emptyTrash(did: string): Promise<string[]> {
  const rkeys = (await listSavedTrash(env, did)).saves.map((s) => s.rkey);
  const jobs: Job[] = [];
  const queue = vi.spyOn(env.JOBS, 'sendBatch').mockImplementation(async (messages) => {
    for (const m of messages) jobs.push(m.body as Job);
    return undefined as never;
  });
  await deleteFromTrash(env, did, rkeys, Date.now() + 1);
  queue.mockRestore();
  for (const job of jobs) await runJob(env, job);
  return rkeys;
}
