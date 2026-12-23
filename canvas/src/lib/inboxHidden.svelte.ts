/**
 * The kinds left out of the library's Inbox (likes, say, when there are too
 * many of them): one setting for the whole app, kept on this device.
 */

import type { InboxKind } from './inbox';

const KEY = 'canvas:inboxHidden';

function load(): InboxKind[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((k): k is InboxKind => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

export const inboxHidden = $state<{ kinds: InboxKind[] }>({ kinds: load() });

export function toggleInboxKind(kind: InboxKind) {
  inboxHidden.kinds = inboxHidden.kinds.includes(kind) ? inboxHidden.kinds.filter((k) => k !== kind) : [...inboxHidden.kinds, kind];
  try {
    localStorage.setItem(KEY, JSON.stringify(inboxHidden.kinds));
  } catch {
    // Private mode or full storage: the setting lasts this visit.
  }
}
