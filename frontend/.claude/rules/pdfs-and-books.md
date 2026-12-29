---
paths:
  - 'src/lib/components/feed/PdfViewer.svelte'
  - 'src/lib/utils/pdf*.ts'
  - 'src/lib/utils/epub*.ts'
  - 'src/lib/utils/{footnoteNav,footnotePreview,fileUpload}.ts'
  - 'src/routes/dev/{pdf,book}/**'
  - 'vite.config.ts'
  - 'src/lib/components/feed/SavedReader.svelte'
  - 'src/lib/stores/saves.svelte.ts'
  - 'src/lib/utils/saveAnywhere.ts'
---

# Saved PDFs and EPUBs

## Saved PDFs: text and original

A saved PDF (`contentType: 'pdf'`) reads as its reflowed text, and `SavedReader` offers a
**Text / Original** toggle (remembered per device in `localStorage['skyreader-pdf-view']`). Original
mounts `feed/PdfViewer.svelte` in place of the text body: PDF.js (`pdfjs-dist`, legacy build,
lazy-imported so it costs nothing until used) draws each page to a canvas near the viewport and drops
it far away, with PDF.js's text layer on top for selection. The text body and its hooks unmount in
Original and re-attach on the way back; paged mode applies to the text only. The bytes come from `GET /api/saved/<rkey>/file`: the
original kept in R2, whether the PDF was uploaded or saved by link (the backend keeps a link's
original at save time, or on first open for an older save; most PDF hosts send no CORS headers). The CSP carries `worker-src 'self' blob:` for PDF.js's worker. PDF.js's image
decoders (OpenJPEG for JPEG 2000, JBIG2 for scans, QCMS for ICC colour) load by fixed filename from
its `wasmUrl` option, as WebAssembly or the JS fallback beside it; without `wasmUrl` those images
simply don't draw. `vite.config.ts`'s `pdfjsDecoders()` copies them to
`/_app/immutable/pdfjs/<pdfjs version>/` (outside the precache, fetched on demand), and they run in
the worker, a static asset the Pages middleware's CSP doesn't cover, so no `'wasm-unsafe-eval'` is
needed. The Original view opens at the zoom that PDF was last left at (`utils/pdfZoom.ts`,
`localStorage['skyreader-pdf-zoom']`, keyed by rkey via `PdfViewer`'s `zoomKey`; fit width is
unstored), and at the place it was last read, on any device: the `pdfPlace` item label on the
save's URI (`itemLabelsStore.getPdfPlace` / `setPdfPlace`, merged by `lastReadAt` like
`readProgress`), passed in as `place` and reported back through `onplace`. A place is the page in
the middle of the view and how far down it (`utils/pdfPlace.ts`), so it holds at any zoom or
width. It also carries the PDF's page count (`pages`), so `getReadActivity` counts Original-view
reading: the place's `lastReadAt` is activity, and when it's newer than any `readProgress` its
position is the progress (`pdfPlaceProgress`, in tenths of a page), so a PDF read only in Original
reaches Continue reading. A place saved before `pages` existed is activity without progress.
The viewer follows `place` (once laid out, on resize, and when a sync lands late) until the
reader scrolls, and reports nothing before that, so opening at the top can't overwrite it. While it's open, AppShell's font-size shortcuts (Shift +, Shift -, Shift 0) zoom it
instead (`claimPdfZoomShortcuts` / `openPdfZoom`). Harness: `/dev/pdf` (`?sample=jpx` for a JPEG 2000 image; highlighting there is live but local).

**The PDF's links work in Original.** After a page's text layer, `drawLinks` reads its
`getAnnotations()` and lays an `<a>` over each Link annotation in a `.pdf-links` layer above the
text layer (so the link, not the text, takes the tap; a link's click stops there and is never a
highlight tap). `utils/pdfLinks.ts` resolves the target up front: a web or mail URL opens in a new
tab (`javascript:`, `file:` and relative URLs are dropped); a destination, explicit or named, or a
`NextPage`-style action becomes a page and a `top` in PDF space. A jump drops a throwaway
`.pdf-jump` element at that point and `scrollIntoView`s it, so it works whichever element scrolls
(the reader overlay, or the window in the harness) and clears the header via `scroll-margin-top`.
Each jump pushes the scroller's offset onto `returnTo`, which the toolbar offers as ← page N;
a zoom change clears it, since an offset means nothing at another scale. The harness's page 1 and
`pdfFixture`'s `links` argument carry sample links.

**Zoom** keeps the point in the middle of the view where it was (`setZoom`, with the browser's own
scroll anchoring off on `.pdf-pages`). A page zoomed past the column spills into the reader's
whole width (`band`, the room beside the column less a 16px gutter), centred on the column while
it fits; only a page wider than all of that scrolls sideways inside `.pdf-pages`.

**Pinch** zooms the pages, not the app: `.pdf-pages` is `touch-action: pan-x pan-y` (and swallows
iOS's `gesturestart`), so two fingers on it are the viewer's. The pages follow the fingers as a
CSS transform, and on letting go `setZoom` lands the zoom (`clampPdfZoom`: anywhere from 50% to
300%, near-fit snapped to fit) with the point that was under the fingers where they let go. The
buttons and shortcuts step to the next of `PDF_ZOOM_STEPS` from wherever a pinch left it.

**Highlights are shared between the views**, because they are the same `TextQuoteSelector`s.
`utils/pdfTextModel.ts` reads every page's `getTextContent()` once and joins the runs the way the
extractor reflowed them (whitespace collapsed, a line-end `[a-z]-` joined to a lowercase
continuation without its hyphen, rotated runs dropped), keeping each character's offset. A
selector from either view then locates in the other with `locateQuote` (exact, then
whitespace-blind), and maps back to slices of runs. pdf.js draws one text-layer span per run
(`TextLayer.textDivs`), so a slice becomes a `Range`, and its rects become `.pdf-mark` boxes in a
layer under the text layer (multiplied into the drawing, so text stays selectable and crisp).
`PdfViewer` only draws and reports: `onselect` (mouse release), `oncommit` (a touch selection let
go of, mirroring the text view's commit-on-collapse) and `onhighlight` (a tap, found by hit-testing
the marks, since the text layer is on top). `SavedReader` hands those to `useHighlights`'s
`offerSelection` / `addHighlight` / `openHighlight`, so the same popover and writes serve both
views. There is no margin in Original, so the popover edits notes itself (`onNote` is dropped), and
a noted highlight wears a dot where it ends. Grab handles and double-click-a-paragraph are
text-view only. Text the extractor dropped (running headers, page numbers) can be highlighted on
the pages but won't show in the text. If you change how the extractor joins lines, change
`buildPdfTextModel` to match, or cross-view highlights stop lining up.

## Saved EPUBs

A saved EPUB (`contentType: 'epub'`, uploaded via `savesStore.uploadFile` → `POST /api/saved/epub`
or saved by link) reads as its text only, one `<section data-epub-chapter="N">` per chapter: the
book's markup is already the text, so there is no Original view and no `PdfViewer` path. Its
pictures arrive as `<img data-epub-src>` (a path in the kept book), which `SavedReader` points at
`savedAssetUrl` after sanitizing (`utils/epubContent.ts`); it's sanitized with no base URL, so the
book's own `#epub-c…` links stay hash links, and `handleFootnoteClick` (`utils/footnoteNav.ts`, run by
the link interception) follows them in place: a note opens beside its marker
(`utils/footnotePreview.ts`), a chapter or heading jumps, turning the page in paged mode. A book opens paged
whatever the reader-wide `readerViewMode`; a switch made while reading it is remembered for that
book alone (`utils/epubViewMode.ts`, `localStorage['skyreader-epub-view']`, keyed by rkey), so
`SavedReader`'s toggles write there, not to the preference, for an EPUB. It shares
the PDF plan flag (`limits.pdfSaves`) and upload limits, with its own size cap
(`limits.maxEpubUploadBytes`). An unreadable or plan-gated EPUB link fails as `PdfExtractionError`
with `format: 'epub'`, saved as the `epub` / `epubUpgrade` note (`utils/saveAnywhere.ts`).
A book's cover is the picture-only section its text opens with (the backend puts the package's
cover there): `toLightSaved` reads its path off the body (`epubCoverPath`) into `coverPath` before
dropping the body, and `savedCoverUrl` turns it into the Shelf cover and Home card image. It's an
owner-only asset URL, so it never goes into `image` or a share.
