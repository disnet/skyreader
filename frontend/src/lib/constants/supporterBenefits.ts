import { freeLimits, supporterLimits } from './tierLimits';

export interface SupporterBenefit {
  id: string;
  name: string;
  line: string;
  /** What the free plan has of it. */
  free?: string;
  /** What a new Supporter does first with it: a page, or something over this one. */
  start?: { label: string } & ({ href: string } | { open: 'upload' | 'search' });
}

/**
 * What the Supporter plan adds, for both sides of /supporter: what a free reader is
 * offered and what a Supporter has. One list, so neither leaves out the feature
 * that sent someone there. Mirrors `backend/src/config/tier-limits.ts`.
 *
 * Search and saved searches are listed only once they're on in this environment.
 */
export function supporterBenefits(live: {
  search: boolean;
  savedSearch: boolean;
}): SupporterBenefit[] {
  const all: (SupporterBenefit | false)[] = [
    {
      id: 'feeds',
      name: `${supporterLimits.feeds} active feeds`,
      line: 'Follow widely without rationing slots.',
      free: freeLimits.feeds,
    },
    {
      id: 'saves',
      name: `${supporterLimits.saves} saves a month`,
      line: 'Save from the web, your phone, or the extension.',
      free: freeLimits.saves,
    },
    {
      id: 'newsletters',
      name: 'Newsletters by email',
      line: 'A private address; read them here, not in your inbox.',
      start: { label: 'Get your address', href: '/settings/newsletters' },
    },
    {
      id: 'files',
      name: 'PDFs and EPUBs',
      line: 'Save by link or upload; read and highlight them like any article.',
      start: { label: 'Upload one', open: 'upload' },
    },
    live.search && {
      id: 'search',
      name: 'Search everything you’ve read',
      line: 'Find a passage by its words, across reads, saves and notes.',
      start: { label: 'Search', open: 'search' },
    },
    {
      id: 'ai-apps',
      name: 'AI apps',
      line: 'Let Claude or another AI app search and read your library.',
      start: { label: 'Connect one', href: '/settings/ai-apps' },
    },
    {
      id: 'notes-apps',
      name: 'Obsidian and Zotero sync',
      line: 'Highlights and notes, with citations, where you write.',
      start: { label: 'Set it up', href: '/settings/notes-apps' },
    },
    live.savedSearch && {
      id: 'saved-searches',
      name: `${supporterLimits.savedSearches} saved searches`,
      line: 'Channels that fill with whatever matches your keywords.',
    },
    {
      id: 'pictures',
      name: 'Pictures kept',
      line: 'A saved article keeps its pictures, so they outlast the site.',
    },
    {
      id: 'watches',
      name: `Watch ${supporterLimits.watchedSaves} saves for updates`,
      line: 'Hear when something you saved is mentioned or cited.',
      free: freeLimits.watchedSaves,
    },
    {
      id: 'room',
      name: `Room for ${supporterLimits.mirrored} feeds in all`,
      line: 'Active and parked, for a long list from another app.',
      free: freeLimits.mirrored,
    },
  ];
  return all.filter((b) => b !== false);
}
