# Library cases

What each thing a reader can do does to their library, written once and run by everything that
does it: the server (`backend/test/library-cases.spec.ts`), the iPhone app
(`mobile/ios/SkyreaderKit`) and, when it comes, the Android app, which change their own copy at once and send the action after.

Each file in `cases/` is a list of cases:

- `name`: what it shows.
- `saves`, `collections`: the library before, in the shape `GET /api/library/sync` sends it
  (`LibrarySave` and `LibraryCollection` in `backend/src/services/library-sync.ts`). What's left out
  is empty, off or null. A save's `collections` follow from the collections' `saves`.
- `actions`: what's sent to `POST /api/library/actions`, in order. Each has its `id` unless the
  case gives one.
- `refused`: places in `actions` (from 0) of those the server turns down. An app turns them down too.
- `after`: the library then. Only the fields named are compared, each of them whole.
  `gone` names saves and collections that aren't there any more.

`page.json` is one whole answer of `GET /api/library/sync`: the server's test checks that it sends
exactly that, and each app's that it can read it.

Every case must also hold when its actions are all sent twice, and when all are applied twice.

Real ids are UUIDs: an id seen before is an action already done, whichever device sent it.

Times are epoch milliseconds, given small on purpose. A save's rkey and a collection's id are 13
characters (a TID).
