import { isArchiveFeedSource } from '$lib/utils/newsletters';
import type { Subscription } from '$lib/types';

/** The sources a reader follows, as a list of them shows them: by folder, then those in none. */
export interface SourceFolders {
  folders: { name: string; sources: Subscription[] }[];
  loose: Subscription[];
}

export function sourceName(sub: Subscription): string {
  return sub.customTitle || sub.title || '';
}

function sourceSortRank(sub: Subscription): number {
  if (isArchiveFeedSource(sub.sourceType)) return 0;
  if (sub.sourceType === 'atproto.documents' && sub.feedUrl?.startsWith('at://')) return 2;
  if (sub.sourceType === 'atproto.documents') return 3;
  return 4;
}

function sortSources(sources: Subscription[]): Subscription[] {
  return [...sources].sort(
    (a, b) =>
      sourceSortRank(a) - sourceSortRank(b) ||
      sourceName(a).localeCompare(sourceName(b), undefined, { sensitivity: 'base' })
  );
}

export function sourcesByFolder(subscriptions: Subscription[]): SourceFolders {
  const byFolder = new Map<string, Subscription[]>();
  for (const sub of subscriptions) {
    if (sub.category) byFolder.set(sub.category, [...(byFolder.get(sub.category) ?? []), sub]);
  }
  return {
    folders: [...byFolder]
      .map(([name, sources]) => ({ name, sources: sortSources(sources) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    loose: sortSources(subscriptions.filter((sub) => !sub.category)),
  };
}
