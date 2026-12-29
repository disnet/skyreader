---
paths:
  - 'src/routes/{newsletters,bsky-sources,push,subscriptions}.ts'
  - 'src/services/{newsletters,newsletter-email,bsky-sources,push-feeds,local-only-sources}.ts'
---

# Sources only one reader sees: newsletters, Bluesky likes and bookmarks, push feeds

**Email newsletters** (Supporter) arrive through the Worker's `email()` handler, not HTTP:
Cloudflare Email Routing hands it mail for `NEWSLETTER_EMAIL_DOMAIN`, and each message becomes a
`feed_items` row under a per-sender, per-reader `newsletter:<inbox_id>/<sender>` feed. Those
subscriptions are private and local-only — never crawled, never on the PDS, readable only by the
inbox owner — and every subscription path checks `isNewsletterSubscription`. See
[`docs/plans/EMAIL_NEWSLETTERS.md`](../../../docs/plans/EMAIL_NEWSLETTERS.md).

**Bluesky likes and bookmarks** are the same kind of private, local-only subscription
(`bsky-likes:<did>` / `bsky-bookmarks:<did>`, `src/services/bsky-sources.ts`): turned on from
Manage Sources (`POST /api/v2/bluesky-sources`), their link posts are ingested into `feed_items`
by a gated refresh that runs under `waitUntil` after each `GET /api/v2/timeline`. Likes are read
from the reader's own repo and hydrated through the public appview (no extra scope); bookmarks
need `BSKY_BOOKMARKS_SCOPES` (`getBookmarks`, proxied to the appview). Every guard that keeps a
newsletter off the PDS and out of the crawl set asks `isLocalOnlySubscription` /
`notLocalOnlySql` (`src/services/local-only-sources.ts`), which covers both.

**Push feeds** are the third kind (`push:<did>/<hash of the name>`, `src/services/push-feeds.ts`):
a reader's own named feeds, filled by `POST /api/push` (an app password with the `push` scope,
write-only) or the MCP tool `publish_to_feed` (the `mcp:push` scope, ticked on the consent page;
a connection without it doesn't see the tool). A post to a new name makes the feed; a repeated
`guid` is ignored. Markdown is rendered with `marked` here and sanitized by the reader like
any feed body. Supporter (`liveIntegrations`), 200 posts a day per reader. No cap of their own: push feeds
count toward the plan's source caps like any other.
