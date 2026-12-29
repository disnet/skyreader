// What Semble and Margin are, said wherever their names come up: a reader who
// has never heard of them shouldn't have to look them up. The highlight toolbar
// uses the same lines, and docs-site's words.md has the long version.

import type { LaneId } from '$lib/components/articleCardView.types';

/** The second line under a menu item that saves or connects something there. */
export const PUBLIC_APP_HINTS = {
  semble: 'Public. An app for collecting links',
  margin: 'Public. An app for notes on web pages',
  connect: 'Public. Links this article to another',
} as const;

/** What linking all your saves does, beside "Link to Semble or Margin". */
export const LINK_SAVES_HINT = 'Keeps your saves in a public collection there';

/** What each way to add yours to a discussion is. */
export const LANE_MEANINGS: Record<LaneId, string> = {
  linkblog: 'Your page of links you’ve shared.',
  leaflet: 'An app for writing and publishing.',
  bluesky: 'A post from your own account.',
  margin: 'An app for notes on web pages.',
  semble: 'An app for collecting links and connecting one to another.',
};
