/**
 * The one-time private-backups dialog's answer (`users.spaces_intro_dismissed`).
 * A leaf module, so the sign-in callback can record a refusal without pulling
 * the dialog's routes (and their imports) into auth's import graph.
 */

import type { Env } from '../../types';

/**
 * A sign-in that had to leave a space scope out (the reader's PDS or auth
 * server refused it) counts as the dialog answered: asking again could only
 * end the same way. Kept if the reader already answered.
 */
export async function noteSpacesRefused(env: Env, did: string): Promise<void> {
  await env.DB.prepare(
    'UPDATE users SET spaces_intro_dismissed = 1 WHERE did = ? AND spaces_intro_dismissed IS NULL'
  )
    .bind(did)
    .run();
}
