/**
 * Accounts to mention, as the note editor's picker shows them: profiles of the
 * open shared canvas's members, and anyone else found by handle or name.
 */

import { profileOf, searchActors, type Profile } from '../atproto/identity';

export const people = $state<{
  /** Profiles looked up so far, by DID. */
  profiles: Record<string, Profile>;
  /** What a search found, by what was typed. */
  found: Record<string, Profile[]>;
}>({ profiles: {}, found: {} });

const asked = new Set<string>();

/** Look up these accounts' profiles, once each. */
export function ensureProfiles(dids: string[]) {
  for (const did of dids) {
    if (asked.has(did)) continue;
    asked.add(did);
    void profileOf(did).then((p) => (people.profiles[did] = p));
  }
}

/** The searches kept, oldest first, so typing for a long while doesn't keep every one. */
const KEEP = 30;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: AbortController | undefined;

/** Find accounts for what's typed after `@`, shortly after typing stops. Results land in people.found. */
export function searchPeople(query: string) {
  const q = query.trim().replace(/^@/, '');
  clearTimeout(timer);
  // Only what could be a handle or a name's start: a query about a card ("@pricing notes") stays here.
  if (q.length < 2 || q.length > 64 || /\s/.test(q) || people.found[q]) return;
  timer = setTimeout(() => {
    inFlight?.abort();
    const ctl = (inFlight = new AbortController());
    void searchActors(q, 6, ctl.signal).then((found) => {
      // Overtaken by a later search, or nothing (it never throws): nothing kept, so it can be asked again.
      if (ctl.signal.aborted || !found.length) return;
      const keys = Object.keys(people.found);
      if (keys.length >= KEEP) delete people.found[keys[0]];
      people.found[q] = found;
    });
  }, 150);
}
