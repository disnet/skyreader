import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { decodeEntities } from '$lib/utils/entities';

// The view-model for one Home lane tile. HomePage builds these from saved items +
// read state so HomeLane / HomeLaneCard stay purely presentational.
export interface LaneCardVM {
  key: string;
  /** Absent for tiles that navigate instead of opening the reader (rooms). */
  displayItem?: FeedDisplayItem;
  /** And the address of what one goes to. */
  url?: string;
  title: string;
  domain: string | null;
  image: string | null;
  faviconUrl: string;
  /** "6 min left" for in-progress, "8 min read" otherwise, or null when unknown. */
  metaLabel: string | null;
  /** 0–1 reading progress; drives the spine bar on the Continue reading lane. */
  progress: number | null;
  /** Read marker (room lanes): dims the title and shows a check by the meta line. */
  read?: boolean;
  /** Its first words, which a phone's tile shows in place of a missing picture. */
  opening?: string;
}

/** More than a tile holds, and little enough to keep in the Home snapshot. */
const OPENING_LENGTH = 220;

/** A description as a tile's `opening`, unless it only repeats the title. */
export function laneOpening(
  description: string | null | undefined,
  title: string
): string | undefined {
  // Decoded first: some descriptions carry their markup encoded. Cut first too,
  // as only the start is wanted.
  const text = decodeEntities((description || '').slice(0, 2000))
    .replace(/<\/?[a-z][^<>]*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const bare = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (!bare(text) || bare(text) === bare(title)) return undefined;
  return [...text].slice(0, OPENING_LENGTH).join('');
}
