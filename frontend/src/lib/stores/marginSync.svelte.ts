// What the reader can be told about the Margin highlight sync: whether a poll is
// out, when one last finished, whether it was partial, and whether edits and
// deletes made here can reach Margin yet (the read needs no permission; writing
// back does). The poll itself runs silently app-wide (see
// services/marginHighlightImport.ts); this is what lets /highlights and Settings
// say it is happening at all.
//
// The last-synced time is kept per device and per account in localStorage, so
// "Synced 5m ago" survives a reload but never shows one account another's.

const STORAGE_KEY = 'skyreader-margin-sync';

interface Stored {
  did: string;
  at: number;
}

function readStored(did: string | null | undefined): number | null {
  if (!did) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return parsed.did === did && typeof parsed.at === 'number' ? parsed.at : null;
  } catch {
    return null;
  }
}

function writeStored(did: string, at: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ did, at } satisfies Stored));
  } catch {
    // Storage blocked: the time just won't outlive this page.
  }
}

let syncing = $state(false);
let truncated = $state(false);
const WRITABLE_KEY = 'skyreader-margin-writable';

function readWritable(): boolean | null {
  try {
    const raw = localStorage.getItem(WRITABLE_KEY);
    return raw === 'true' ? true : raw === 'false' ? false : null;
  } catch {
    return null;
  }
}

// Remembered across loads, so a reader who hasn't allowed Margin access isn't
// asked again by a queued write on every launch, and a delete is refused up
// front before the first listing of the session lands. The listing corrects it.
let writable = $state<boolean | null>(readWritable());
let failed = $state(false);
let syncedAt = $state<{ did: string; at: number } | null>(null);

export const marginSyncStore = {
  get syncing() {
    return syncing;
  },
  get truncated() {
    return truncated;
  },
  /** The last poll couldn't reach Margin; cleared by the next one that does. */
  get failed() {
    return failed;
  },
  /**
   * Whether the session can write to Margin, as the last listing said: false
   * means edits and deletes of Margin highlights wait until the reader allows
   * Margin access. Null until a listing has answered (or from an older backend).
   */
  get writable() {
    return writable;
  },
  /** When a poll last finished for this account on this device, or null. */
  lastSyncedAt(did: string | null | undefined): number | null {
    if (!did) return null;
    if (syncedAt?.did === did) return syncedAt.at;
    return readStored(did);
  },
  started() {
    syncing = true;
  },
  finished(
    did: string | null | undefined,
    result: { truncated: boolean } | null,
    options: { failed?: boolean } = {}
  ) {
    syncing = false;
    failed = options.failed ?? false;
    if (!result) return;
    truncated = result.truncated;
    if (did) {
      const at = Date.now();
      syncedAt = { did, at };
      writeStored(did, at);
    }
  },
  /** What the latest listing, or a refused write, said about the grant. */
  setWritable(value: boolean) {
    const regained = writable === false && value;
    writable = value;
    try {
      localStorage.setItem(WRITABLE_KEY, String(value));
    } catch {
      // Storage blocked: it just won't outlive this page.
    }
    // Margin writes held for want of the grant can go now (a grant made in
    // another tab, say). Dynamic: the sync store imports the queue, which
    // imports this.
    if (regained) {
      void import('$lib/stores/sync.svelte').then(({ syncStore }) => syncStore.triggerSync());
    }
  },
  /** Test seam: forget everything but the stored time. */
  reset() {
    syncing = false;
    truncated = false;
    writable = null;
    failed = false;
    try {
      localStorage.removeItem(WRITABLE_KEY);
    } catch {
      // Nothing stored, then.
    }
  },
};
