import { integrationLabel, type ShelfLinkProvider } from '$lib/types';

export type AppScopes = Record<ShelfLinkProvider, boolean>;

/** Where a public collection is kept: in a new one, with no `uri`, or one they have. */
export interface KeptIn {
  provider: ShelfLinkProvider;
  uri?: string;
  /** The name of the one they have there. */
  name?: string;
  description?: string | null;
  /** On their public bookmarks (provider 'bookmarks'), where a tag is the collection. */
  tag?: string;
}

/** What each app is, after "Kept in Semble, ". */
export const ABOUT_APP = {
  semble: 'an app for collecting links',
  margin: 'an app for notes on web pages',
} as const;

/** What the button says when Skyreader may not write there yet. */
export function allowLabel(provider: ShelfLinkProvider): string {
  return provider === 'bookmarks'
    ? 'Allow access to your bookmarks'
    : `Allow ${integrationLabel(provider)}`;
}
