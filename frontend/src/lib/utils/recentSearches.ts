// What was searched for on this device, newest first, for each account. Offered
// before typing (SearchOverlay), and cleared with the rest on signing out (clearAllData).

const STORAGE_PREFIX = 'skyreader-recent-searches:';
const KEPT = 5;

/** `query` first, once however it was capitalized. */
export function withSearch(recent: string[], query: string): string[] {
  const words = query.trim();
  if (!words) return recent;
  const same = (other: string) => other.toLowerCase() === words.toLowerCase();
  return [words, ...recent.filter((other) => !same(other))].slice(0, KEPT);
}

export function readSearches(owner: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_PREFIX + owner) ?? '[]');
    return Array.isArray(stored) ? stored.filter((s) => typeof s === 'string').slice(0, KEPT) : [];
  } catch {
    return [];
  }
}

export function writeSearches(owner: string, recent: string[]): void {
  try {
    if (recent.length === 0) localStorage.removeItem(STORAGE_PREFIX + owner);
    else localStorage.setItem(STORAGE_PREFIX + owner, JSON.stringify(recent));
  } catch {
    // Kept for this tab only.
  }
}

export function clearStoredSearches(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // No storage to clear.
  }
}
