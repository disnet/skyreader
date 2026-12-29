---
paths:
  - 'src/lib/utils/sites.ts'
  - 'src/lib/utils/sitePosts.ts'
  - 'src/lib/stores/sites.svelte.ts'
  - 'src/lib/components/sites/**'
  - 'src/lib/components/feed/FeedPage.svelte'
---

# Feeds by site

An option beside List and Expand on `/feeds`, a folder, and one source (`preferences.feedsBySite`,
device-local; `sitesScope` in `FeedPage.svelte` says where it's offered). The page is made of
sites, each with its latest few posts and as much room as the reader gives it. It's the iPhone
app's Feeds tab (`mobile/ios/Skyreader/Feeds/`, rules in SkyreaderKit's `Feeds.swift`): change
what shows in one and change the other.

- `utils/sites.ts`: pure. What hides a post, how sites are grouped, a post's age.
- `stores/sites.svelte.ts`: `GET /api/sites`, kept in Dexie's `metadata` under `sites:<did>`. What
  the reader does is laid over an answer that set out before the server had it. Its functions read
  and write the same state, so call them from an effect inside `untrack`.
- `components/sites/`: `SitesView` hosts the page, its reader and every action.

Room and rules are the account's (`PATCH /api/sites/:rkey`); hiding one post is a `hidden` label.
**Only this page honors them**: List, Expand and channels show everything. A post opens from the
stores when they have it, else as a stub whose text the reader fetches (`sitesStore.itemFor`).
