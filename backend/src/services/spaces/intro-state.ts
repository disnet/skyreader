/**
 * The one-time private-backups dialog's answer (`users.spaces_intro_dismissed`).
 * A leaf module, so the sign-in callback can record a refusal without pulling
 * the dialog's routes (and their imports) into auth's import graph.
 */

import type { Env } from '../../types';

/**
 * Count the dialog as answered, unless the reader already answered it. For a
 * sign-in that had to leave a space scope out (the reader's PDS or auth server
 * refused it: asking again could only end the same way), and for a brand-new
 * account (its first sign-in just asked for the spaces, and anything public it
 * turns on later is its own fresh choice).
 */
export async function markSpacesIntroAnswered(env: Env, did: string): Promise<void> {
  await env.DB.prepare(
    'UPDATE users SET spaces_intro_dismissed = 1 WHERE did = ? AND spaces_intro_dismissed IS NULL'
  )
    .bind(did)
    .run();
}
