---
paths:
  - 'src/routes/saved-pdf.ts'
  - 'src/routes/extract.ts'
  - 'src/services/{epub,pdf-extractor,pdf-quota,saved-file-store,linked-originals,checked-file,feed-proxy-client}.ts'
---

# PDFs and EPUBs

**PDFs** are a Supporter feature (`TierLimits.pdfSaves`), by link or upload. By link, the proxy
fetches and the pdf-extractor Worker parses; `FeedProxyClient.extract` sends `allowPdf: false` for a
reader without the plan or out of their daily parses (`services/pdf-quota.ts`). An upload
(`POST /api/saved/pdf`, raw bytes) is streamed into R2 as it arrives, checked on the way (size,
signature, SHA-256; `checkedFile` in `routes/saved-pdf.ts`), and then streamed from R2 to the
extractor (`services/pdf-extractor.ts`), so the API Worker never holds a whole file (up to 50 MB),
only a 5 MiB multipart part (`SavedFileStore.put` with a bare stream); a refused or unreadable
file is deleted again. It becomes an ordinary URL-less save (`source = 'upload'`,
`content_type = 'pdf'`), so highlights and search key on its record uri like any other save. The
original file is kept private in R2 (`SAVED_FILES`, one row per file in `saved_files`), served only
to its owner at `GET /api/saved/<rkey>/file`, and deleted with the save. Uploads never reach a
Semble/Margin backing collection. In the reader's private space an upload is a save like any other
(its `app.skyreader.feed.saved` record has no `url`; mirrored on upload and by the backfill), and
its text goes there with the rest; the file itself too, unless they turn off keeping their files there
(`app.skyreader.archive.file`, `services/spaces/snapshots-sync.ts`: a mirror, R2 stays the source; that queued pass does hold one file whole while it uploads it, read into
a single buffer of its known size). A PDF saved by link keeps its original the same way:
`storeLinkedOriginalForUrl` fetches it from the URL under `waitUntil` after the save, and
`GET /api/saved/<rkey>/file` keeps it on first open for a save that has none (streaming it through
uncached only when storage is full). Limits: file size, uploads per month (uploads only) and stored
bytes (every kept original plus every snapshot picture, `storedFileBytes`) from the plan, plus the
shared daily parse cap. Snapshot pictures are Supporter-only too (`TierLimits.snapshotImages`).
Every read, write and delete of a kept original goes through `SavedFileStore`
(`src/services/saved-file-store.ts`), never the bucket directly: `saved_files.storage` names the
store holding each file (`'r2'`, the only one today, located by `r2_key`), with `blob_cid` /
`record_uri` reserved for a file kept as a blob in the reader's atproto space. The pictures a
snapshot keeps go through it too (`putImage`). Snapshot bodies and staged linked books are not kept
originals and still use `SAVED_FILES` directly.

**EPUBs** ride the same plan flag and the same upload/storage limits (`maxEpubUploadBytes` is their
own size cap, 50 MB like a PDF's), but are read in this Worker (`src/services/epub.ts`: unzip, walk the OPF
spine, strip each chapter to reading markup with `HTMLRewriter`, one
`<section data-epub-chapter="N">` per chapter, capped at 1 MB like a PDF's text), so they spend no
daily parse allowance. The book is never held whole: `parseEpub` takes a `RangedFile` and reads the
zip's tail, its central directory, then 1 MB windows holding the entries it parses, so an
upload is parsed from where it was kept and a linked book from where it was staged. An upload is
`POST /api/saved/epub` (`content_type = 'epub'`, original kept in R2 like a PDF's). By link, the proxy's `/extract` recognises an EPUB and answers `epub: true`
without caching; `FeedProxyClient.extract` then fetches and reads the book itself, and the save keeps
its original like a linked PDF (`storeLinkedOriginalForUrl`). Pictures stay in the book: the text
carries `<img data-epub-src="<path in zip>">`, and `GET /api/saved/<rkey>/asset?path=` serves one
entry out of the kept original with four ranged R2 reads (`readStoredEpubEntry`), owner-only and
sandboxed (an SVG must not run as a page on the API origin); a linked save with no kept original
keeps it on the first picture asked for — once per save, not per picture (`keepLinkedOriginalOnce`:
an in-isolate promise plus a one-a-minute D1 claim in `rate_limits`; the other requests wait for its
row), and answers `pdf_storage_full` when there's no room, which the reader turns into a note. The
book is downloaded once per save by link: `extractEpub` streams it into R2 before reading it
(`stageLinkedBook` in `services/linked-originals.ts`, `staged/epub/<did>/<sha256(url)>.epub`, replacing
an earlier read's), the save moves that object into place instead of
fetching again (hashing it on the way), and the hourly cron sweeps staged books no save adopted. Ids and internal hrefs are scoped by spine position
(`#epub-c3-note12`, `epubAnchorId`), which the frontend's footnote navigation follows. The book's
own table of contents (the EPUB 3 nav's `toc`, else the EPUB 2 NCX) rides the text as
`data-toc-title` / `data-toc-level` on the element each entry lands on (its chapter's section when
the entry names the chapter, or its target didn't survive the cleanup), which the reader's
Contents list reads. The cover the package names (EPUB 3 `cover-image`, EPUB 2
`<meta name="cover">`, else an image item called cover) opens the text as
`<section data-epub-cover>` when no kept chapter already shows it; the frontend reads the book's
first picture-only section off its body (`epubCoverPath`) for the Shelf and Home cards, so no
column holds it and older books whose spine opens on a cover page get one too.
