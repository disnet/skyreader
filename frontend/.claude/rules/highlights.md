---
paths:
  - 'src/lib/utils/highlight*.ts'
  - 'src/lib/utils/{textSelector,selectionSteps,selectionUnits,paginatedSelection,endDrag,wrapTextRange,marginHighlightImport}.ts'
  - 'src/lib/hooks/useHighlights.svelte.ts'
  - 'src/lib/stores/highlightReview.svelte.ts'
  - 'src/lib/services/margin*.ts'
  - 'src/lib/components/feed/Highlight*.svelte'
  - 'src/lib/components/feed/{Marginalia,MarginNote,PagedView,TouchSelectionBar,SelectionSteps,ReaderHighlights}.svelte'
---

# Highlights

Highlights live in the `highlights` label's opaque `props.highlights` array, merged per-highlight by
id across alias rows (`utils/highlightAliases.ts`). Several things ride that array beyond the quote
itself: `pinnedAt` and `tags` (set from the `/highlights` library, whose pure filter/sort/facet logic
is `utils/highlightLibrary.ts`; tags are per-highlight, separate from item `tag:` labels), `lastReviewedAt` (the repeat-avoidance of **Look back**, `HighlightReview`, called the review deck in code; synced for free), `reviewIntent`
(`soon`/`later`/`someday`/`never` — the deck's frequency tuning; `later` is the neutral default, and
even `never` only stops the highlight being dealt, it stays in the list and on Margin), and
`sourceUrl`/`sourceTitle` (source metadata: stamped on every new highlight from its article, and set
on highlights imported from Margin whose article isn't in any local cache — the search index's only
title for an item that was just highlighted).

A change is sent as that highlight's change, never the array: `persistHighlightUnion` compares before
and after (`utils/highlightChanges.ts`) and posts each highlight added, edited (naming the fields it
set) or removed, with when, to `POST /api/highlights`; offline it waits in the sync queue's `highlight`
collection, one entry a highlight. So two devices offline at once keep both changes. The array comes
back in the label delta, and what's still to be sent is laid over it. Fields are opaque to the server,
so any new per-highlight field reaches D1 and syncs across devices with no migration. `utils/highlightSource.ts` is the shared resolver both the list and the deck use so
they degrade identically. See [`docs/plans/HIGHLIGHT_REVIEW.md`](../../../docs/plans/HIGHLIGHT_REVIEW.md).

On a highlight's toolbar (`HighlightPopover`), anything that sends the passage somewhere goes in Share's
list, in words, and says "Public" if it is. Nothing public is an icon beside Note.

## Selecting and re-bounding in paged mode

Paged mode has no scroller, so a native selection used to stop at the page edge.
`PagedView` now carries a live selection through every page turn (`onTurn` →
`utils/paginatedSelection.ts` finds a text point strictly inside the newly visible
page and `Selection.extend()`s onto it), and a selection focus that dwells in the
trailing edge zone turns the page by itself. Both are DOM-anchored, so the
`translateX` that shows a page never touches the selection.

An existing highlight can be re-bounded by direct manipulation: clicking one
selects it (`useHighlights.selectedHighlightId`), which raises its toolbar _and_
`HighlightHandles` — a grab knob just off each end of the passage. Dragging a knob
re-bounds it; releasing commits. There is no mode to be in or fall out of, and no
"adjust" state to make visible: the handles are the affordance, and clicking
anywhere else puts them down.

A finger keeps the offset it grabbed the knob with, since it hides the words under
it. A mouse or pen drops it more than a few pixels above or below where it took the knob,
and the end goes to the word pointed at, so knobs take no pointer during a drag. The
keyboard moves an end without one, and leaves the knobs grabbable.

Nothing in the article is mutated during a drag. The highlight's own marks are
dimmed with an inline `background-color`, the dragged bounds are painted as a
fixed overlay, and the pivot boundary stays a live `Range` — so caret hit-testing
(`caretPositionFromPoint`) and the pivot both survive the whole gesture. Geometry
is re-read every frame because the text under a handle moves for reasons that
emit no event: a page turn animates a transform, a font change reflows, a commit
replaces the marks. In paged mode a handle is drawn only when its own end is on
the visible page.

Two constants are coupled and must move together: the knob's touch target
reaches 24px past its line, and `HighlightPopover`'s `gap` is 26px for an
existing highlight — the toolbar is the higher layer, so a smaller gap silently
eats the press that would grab a handle.

The commit replaces the selector in place (`mutateHighlightUnion`'s `selector`
op), so the id, note, review state and Margin linkage survive. Because a
selection can run across pages, it can also outgrow the selector's
5 000-character `exact` cap; over-long selections are refused with a toast
(`exceedsSelectorLimit`) rather than saved silently short.
