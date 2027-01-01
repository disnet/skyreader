<script lang="ts" module>
  /**
   * Room (px) the margin needs beside the text to write in: the narrowest rail
   * plus the bracket gutter and the window edge. Below it, notes are glosses.
   */
  export const MIN_MARGIN_ROOM = 110 + 40 + 24;
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import MarginNote from './MarginNote.svelte';
  import { itemLabelsStore } from '$lib/stores/itemLabels.svelte';
  import { MARGINALIA_ATTR } from '$lib/utils/textSelector';
  import { bracketPath, leaderPath } from '$lib/utils/marginaliaInk';
  import { placeBrackets, placePrompt } from '$lib/utils/marginaliaLayout';
  import type { Highlight } from '$lib/types';
  import type { CommunityHighlightGroup } from '$lib/stores/communityHighlights.svelte';
  import type { useHighlights } from '$lib/hooks/useHighlights.svelte';
  import type { useCommunityHighlights } from '$lib/hooks/useCommunityHighlights.svelte';
  import type { PagedController } from './PagedView.svelte';

  /**
   * The reader's marginalia: where highlights' notes live instead of in a
   * popover over the text.
   *
   * - `margin` (desktop scroll reading): your notes sit in the right margin
   *   level with their passage, tied to it by a hand-drawn bracket; every
   *   highlight gets a bracket, so a page's annotations can be scanned the way
   *   a book's can. Other readers' notes (Margin community highlights) sit in
   *   the left margin in pencil — or, where the left margin is too narrow to
   *   write in, as bare brackets that open the community popover. On the ground
   *   (the new desktop design) the rest of the Desk stands there, so notes go in
   *   the right margin among your own.
   * - `margin` in paged reading: the rails hang beside the page window and
   *   carry only the page in view. A two-column spread writes each column's
   *   notes in its outer margin, as a book would; other readers' marks stay
   *   inline (the left margin is the left column's).
   * - `gloss` (mobile, or paged with no room beside the spread): there is no
   *   margin, so a note unfolds under its paragraph instead, pushing the text
   *   down rather than covering it.
   *
   * Sits inside the article's positioned wrapper (in paged reading, over the
   * page window); margin geometry is measured from the marks themselves,
   * relative to it.
   */
  interface Props {
    highlights: ReturnType<typeof useHighlights>;
    community: ReturnType<typeof useCommunityHighlights>;
    contentEl: () => HTMLElement | undefined;
    itemKey: () => string;
    layout: 'margin' | 'gloss';
    communityEnabled: boolean;
    /** Set in paged reading: the rails follow the page in view. */
    pager?: () => PagedController | undefined;
    /** When a highlight's earlier reading was, or null for this reading's. */
    datedFor?: (highlightId: string) => string | null;
    /**
     * The page is a card on the ground, so notes are on the ground beside it:
     * how far from the text they start, and where the free ground either side of
     * it starts and ends (px in the window).
     */
    ground?: { inset: number; start: number; end: number };
  }

  let {
    highlights,
    community,
    contentEl,
    itemKey,
    layout,
    communityEnabled,
    pager,
    datedFor,
    ground,
  }: Props = $props();

  interface Span {
    top: number;
    bottom: number;
    /** Height of one line of the passage, for telling a shared line from an overlap. */
    line?: number;
    /** Indices of its first and last marks in reading order. */
    first?: number;
    last?: number;
  }
  type Side = 'left' | 'right';
  interface OwnItem extends Span {
    id: string;
    highlight: Highlight;
    side: Side;
  }
  interface CommunityItem extends Span {
    id: string;
    group: CommunityHighlightGroup;
  }

  // Layout constants (px). The bracket gutter sits between the text and the
  // notes; brackets that overlap vertically step outward into lanes, each far
  // enough out that its hooks clear the beak of the bracket inside it.
  const GUTTER = 14;
  const LANE = 9;
  /** The outermost lane whose bracket (beak and leader) still clears the notes. */
  const MAX_LANE = 1;
  const NOTE_INSET = $derived(ground?.inset ?? 40);
  const STACK_GAP = 14;
  const EDGE = 24;
  const MIN_RAIL = 150;
  /** Room the ghost "add a note" takes, and so its hover target. */
  const GHOST_WIDTH = 120;

  let rootEl = $state<HTMLElement | null>(null);
  let rootHeight = $state(0);
  let own = $state<OwnItem[]>([]);
  let comm = $state<CommunityItem[]>([]);
  let rightSpace = $state(0);
  let leftSpace = $state(0);
  let heights = $state<Record<string, number>>({});
  /** The bare bracket pointed at, and the one with keyboard focus. */
  let pointed = $state<string | null>(null);
  let focused = $state<string | null>(null);
  /** The bracket whose prompt the notes make room for. */
  const roomFor = $derived(pointed ?? focused);
  /** The one highlight whose prompt shows. */
  const prompted = $derived(pointed ?? highlights.activeId ?? focused);

  // A prompt moved away from its bracket stays a moment after the pointer
  // leaves, long enough to reach it, even across another bracket.
  const REACH_MS = 400;
  let leaving: ReturnType<typeof setTimeout> | undefined;
  /** The bracket the pointer is on meanwhile. */
  let crossing: string | null = null;
  function stopWaiting() {
    clearTimeout(leaving);
    leaving = undefined;
    crossing = null;
  }
  function point(id: string) {
    if (leaving && id !== pointed) {
      crossing = id;
      return;
    }
    stopWaiting();
    pointed = id;
  }
  function unpoint(id: string, moved: boolean) {
    if (id !== pointed) {
      crossing = null;
      return;
    }
    stopWaiting();
    if (!moved) pointed = null;
    else
      leaving = setTimeout(() => {
        pointed = crossing;
        stopWaiting();
      }, REACH_MS);
  }
  $effect(() => stopWaiting);

  // ── Measurement ──────────────────────────────────────────────────
  /**
   * Index (in document order) of the last mark inside `mark`, itself included.
   * A highlight made inside an older one is a mark nested in the older mark, so
   * it comes after it in document order; counting it toward the older span
   * keeps the two reading as nested rather than one after the other.
   */
  function lastWithin(mark: HTMLElement, selector: string, index: number) {
    return index + mark.querySelectorAll(selector).length;
  }

  function spansFor(body: HTMLElement, selector: string, key: string, origin: DOMRect) {
    const spans = new Map<string, Span>();
    for (const [index, mark] of body.querySelectorAll<HTMLElement>(selector).entries()) {
      const id = mark.dataset[key];
      if (!id) continue;
      const through = lastWithin(mark, selector, index);
      for (const rect of mark.getClientRects()) {
        if (!rect.width && !rect.height) continue;
        const top = rect.top - origin.top;
        const bottom = rect.bottom - origin.top;
        const span = spans.get(id);
        if (!span) spans.set(id, { top, bottom, line: rect.height, first: index, last: through });
        else {
          span.last = through;
          span.top = Math.min(span.top, top);
          span.bottom = Math.max(span.bottom, bottom);
          span.line = Math.max(span.line ?? 0, rect.height);
        }
      }
    }
    return spans;
  }

  /**
   * Paged reading: the spans on the page in view, each with the side of the
   * spread it sits on. Measured against where the page will rest, not where
   * the flow is mid-turn, so the rails can change with the turn rather than
   * after it. A passage broken across columns is placed by its first visible
   * piece.
   */
  function pagedSpansFor(
    body: HTMLElement,
    selector: string,
    key: string,
    origin: DOMRect,
    paged: PagedController
  ) {
    const spans = new Map<string, Span & { side: Side; col: number }>();
    const flow = body.closest<HTMLElement>('.paged-content');
    if (!flow || !(paged.pageStride > 0)) return spans;
    const pageLeft = flow.getBoundingClientRect().left + paged.currentPage * paged.pageStride;
    const colStride = paged.pageStride / paged.columns;
    for (const [index, mark] of body.querySelectorAll<HTMLElement>(selector).entries()) {
      const id = mark.dataset[key];
      if (!id) continue;
      const through = lastWithin(mark, selector, index);
      for (const rect of mark.getClientRects()) {
        // A zero-width box (a mark's end at a line break) carries no ink.
        if (!rect.width) continue;
        const x = rect.left - pageLeft;
        if (x + rect.width <= 1 || x >= origin.width - 1) continue;
        // Placed by its middle: the ink's inline padding hangs every line a few
        // px outside its text, so a line starting the right column begins in
        // the gap and would read as the left column's by its left edge.
        const mid = x + rect.width / 2;
        const col = Math.max(0, Math.min(paged.columns - 1, Math.floor(mid / colStride)));
        const top = rect.top - origin.top;
        const bottom = rect.bottom - origin.top;
        const span = spans.get(id);
        if (!span || col < span.col) {
          const side: Side = paged.columns > 1 && col === 0 ? 'left' : 'right';
          spans.set(id, { top, bottom, line: rect.height, first: index, last: through, side, col });
        } else if (col === span.col) {
          span.last = through;
          span.top = Math.min(span.top, top);
          span.bottom = Math.max(span.bottom, bottom);
          span.line = Math.max(span.line ?? 0, rect.height);
        }
      }
    }
    return spans;
  }

  function measure() {
    const body = contentEl();
    const root = rootEl;
    if (!body || !root || layout !== 'margin') return;
    const origin = root.getBoundingClientRect();
    // On the ground the page slides over for a list: go by where it will be.
    const slid = ground ? (root.closest('.reader-overlay')?.getBoundingClientRect().left ?? 0) : 0;
    rightSpace = (ground?.end ?? window.innerWidth) - (origin.right - slid);
    leftSpace = origin.left - slid - (ground?.start ?? 0);

    const paged = pager?.();
    // An earlier reading's marks hidden by the reader take their notes along.
    const ownSelector = "mark.highlight[data-highlight-id]:not([data-reading='hidden'])";
    const ownSpans: Map<string, Span & { side?: Side }> = paged
      ? pagedSpansFor(body, ownSelector, 'highlightId', origin, paged)
      : spansFor(body, ownSelector, 'highlightId', origin);
    own = itemLabelsStore
      .getHighlights(itemKey())
      .flatMap((highlight) => {
        const span = ownSpans.get(highlight.id);
        if (!span) return [];
        const { top, bottom, line, first, last, side = 'right' } = span;
        return [{ id: highlight.id, highlight, top, bottom, line, first, last, side }];
      })
      .sort((a, b) => a.top - b.top);
    // A bracket that went away under the pointer (a page turned) never says it left.
    if (!own.some((item) => item.id === pointed)) pointed = null;
    if (!own.some((item) => item.id === focused)) focused = null;

    // Paged, the left margin belongs to the spread's left column.
    if (!communityEnabled || paged) {
      comm = [];
      return;
    }
    const commSpans = spansFor(body, 'mark.community-highlight', 'communityId', origin);
    comm = community.groups
      .flatMap((group) => {
        const span = commSpans.get(group.id);
        return span ? [{ id: group.id, group, ...span }] : [];
      })
      .sort((a, b) => a.top - b.top);
  }

  let measureRaf: number | null = null;
  function schedule() {
    if (measureRaf != null) return;
    measureRaf = requestAnimationFrame(() => {
      measureRaf = null;
      measure();
    });
  }

  // Re-measure whenever the marks are re-drawn…
  $effect(() => {
    void highlights.marksVersion;
    void community.version;
    void layout;
    void communityEnabled;
    void ground?.start;
    void ground?.end;
    // A page turn brings other passages into view.
    void pager?.()?.currentPage;
    schedule();
  });

  // An editor opening for a passage not yet measured (a highlight just made
  // for a note) is placed at once rather than next frame, so it can take focus
  // before the reader's first keystroke arrives.
  $effect(() => {
    const id = highlights.editingId;
    void highlights.marksVersion;
    if (id && layout === 'margin' && !untrack(() => own.some((item) => item.id === id))) {
      untrack(measure);
    }
  });

  // …and whenever anything reflows the text under them: width, type size,
  // images and embeds settling, the web font arriving.
  $effect(() => {
    const body = contentEl();
    if (!body || layout !== 'margin') return;
    const ro = new ResizeObserver(schedule);
    ro.observe(body);
    window.addEventListener('resize', schedule);
    document.fonts?.addEventListener('loadingdone', schedule);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      document.fonts?.removeEventListener('loadingdone', schedule);
      if (measureRaf != null) cancelAnimationFrame(measureRaf);
      measureRaf = null;
    };
  });

  // ── Margin layout ─────────────────────────────────────────────────
  const rightRail = $derived(Math.min(240, rightSpace - NOTE_INSET - EDGE));
  const leftRail = $derived(Math.min(220, leftSpace - NOTE_INSET - EDGE));
  const leftWritable = $derived(leftRail >= MIN_RAIL);

  /**
   * Crowded brackets: neighbours sharing a line split it and stack in one
   * column; a passage inside another nests, the outer bracket a lane out. Each
   * item comes back with `ink`, the extent its bracket is drawn over (and its
   * note placed by), and its `lane`.
   */
  function bracketed<T extends Span>(items: T[]): Inked<T>[] {
    const placed = placeBrackets(items, MAX_LANE);
    return items.map((item, i) => ({
      ...item,
      ink: { top: placed[i].top, bottom: placed[i].bottom },
      lane: placed[i].lane,
    }));
  }

  /**
   * Notes sit level with the top of their bracket; when the note above
   * runs long, the next one is pushed down just enough to clear it and a
   * pencil leader ties it back to its bracket. A page has a foot, so paged
   * notes that would run off it are lifted back up (and drawn back the same way).
   */
  function stack<T extends { id: string; ink: Span; room?: number }>(
    items: T[]
  ): Map<string, number> {
    const placed = new Map<string, number>();
    let cursor = -Infinity;
    for (const item of items) {
      const y = Math.max(item.ink.top - 2, cursor + STACK_GAP);
      placed.set(item.id, y);
      cursor = y + (item.room ?? heights[item.id] ?? 40);
    }
    if (pager && rootHeight > 0) {
      let floor = rootHeight;
      for (const item of [...items].reverse()) {
        const y = Math.max(
          0,
          Math.min(placed.get(item.id)!, floor - (item.room ?? heights[item.id] ?? 40))
        );
        placed.set(item.id, y);
        floor = y - STACK_GAP;
      }
    }
    return placed;
  }

  type Inked<T> = T & { ink: Span; lane: number };

  interface OwnRail {
    side: Side;
    items: Inked<OwnItem>[];
    written: Inked<OwnItem>[];
    y: Map<string, number>;
    /** Where each bare highlight's "add a note" shows, if there's room for it. */
    prompts: Map<string, number>;
  }

  /**
   * Places the notes of a rail, and the prompts of its bare highlights among
   * them. A prompt with no room shows only when its bracket is pointed at, and
   * then the notes move over for it, as they would for its editor.
   */
  function settle(
    items: Inked<OwnItem>[],
    theirs: Inked<CommunityItem>[] = []
  ): Pick<OwnRail, 'y' | 'prompts'> {
    const order = [...items, ...theirs].sort((a, b) => a.ink.top - b.ink.top);
    const isNote = (item: (typeof order)[number]) => 'group' in item || isWritten(item);
    const y = stack(order.filter(isNote));
    const prompts = new Map<string, number>();
    const foot = pager && rootHeight > 0 ? rootHeight : Infinity;
    let before = -Infinity;
    for (const [i, item] of order.entries()) {
      if (isNote(item)) {
        before = y.get(item.id)! + (heights[item.id] ?? 40);
        continue;
      }
      const next = order.slice(i + 1).find(isNote);
      const after = next ? y.get(next.id)! : foot;
      // The passage's own line is a little taller than the prompt's.
      const room = item.line ?? 24;
      const at = placePrompt(item.ink.top - 2, room, before, after, STACK_GAP);
      if (at != null) prompts.set(item.id, at);
      else if (item.id === roomFor) {
        const moved = stack(
          order.flatMap((o) => (o === item ? [{ ...o, room }] : isNote(o) ? [o] : []))
        );
        prompts.set(item.id, moved.get(item.id)!);
        return { y: moved, prompts };
      }
    }
    return { y, prompts };
  }

  const isWritten = (item: OwnItem) =>
    !!item.highlight.note?.trim() || highlights.editingId === item.id;

  function ownRail(side: Side, items: Inked<OwnItem>[], theirs?: Inked<CommunityItem>[]): OwnRail {
    return { side, items, written: items.filter(isWritten), ...settle(items, theirs) };
  }

  // Bracket geometry is derived apart from the notes' stacking, which also
  // reads note heights: a note growing as it's typed shouldn't re-lay brackets.
  // Without room on the left of a page on the ground, other readers' notes share the
  // right margin. Their marks are counted apart from yours, so where the two stand in
  // the text isn't compared.
  const hasNote = (item: CommunityItem) => item.group.people.some((p) => p.note);
  const crossed = $derived(!!ground && !leftWritable);
  const rightBrackets = $derived.by(() => {
    const mine: (OwnItem | CommunityItem)[] = own.filter((item) => item.side === 'right');
    const theirs = crossed ? comm.filter(hasNote) : [];
    return bracketed(
      [...mine, ...theirs.map((item) => ({ ...item, first: undefined, last: undefined }))].sort(
        (a, b) => a.top - b.top
      )
    );
  });
  const isTheirs = (item: OwnItem | CommunityItem) => 'group' in item;
  const leftBrackets = $derived(bracketed(own.filter((item) => item.side === 'left')));
  const rightComm = $derived(
    rightBrackets.filter((item): item is Inked<CommunityItem> => isTheirs(item))
  );
  const rightOwn = $derived(
    ownRail(
      'right',
      rightBrackets.filter((item): item is Inked<OwnItem> => !isTheirs(item)),
      rightComm
    )
  );
  const leftOwn = $derived(ownRail('left', leftBrackets));
  const leftComm = $derived(bracketed(crossed ? comm.filter((item) => !hasNote(item)) : comm));
  const writtenComm = $derived(leftWritable ? leftComm.filter(hasNote) : []);
  const commY = $derived(stack(writtenComm));

  function firstNote(group: CommunityHighlightGroup) {
    return group.people.find((p) => p.note) ?? group.people[0];
  }

  function names(group: CommunityHighlightGroup): string {
    const all = group.people.map((p) => p.displayName || p.handle || 'A reader');
    return all.length > 2 ? `${all.slice(0, 2).join(', ')} +${all.length - 2}` : all.join(', ');
  }

  // ── Gloss layout ──────────────────────────────────────────────────
  // The open gloss is drawn into a host element inserted right after the
  // passage's note marker (or its last mark), splitting the paragraph there:
  // a long paragraph shouldn't push the note a screen away from the passage
  // it's about. The host is a block inside the paragraph, so the text simply
  // resumes on the line below it. It is marked `data-marginalia`, so the
  // highlight machinery never reads its text as the article's.
  let glossHost = $state<HTMLElement | null>(null);

  /** Where a gloss can't sit mid-block, it goes after the whole block. */
  const UNSPLITTABLE = 'pre, table, h1, h2, h3, h4, h5, h6';

  /** The element the gloss goes right after, or null if the passage is gone. */
  function glossAnchor(body: HTMLElement, id: string): HTMLElement | null {
    const escaped = CSS.escape(id);
    const marks = body.querySelectorAll<HTMLElement>(
      `mark.highlight[data-highlight-id="${escaped}"]`
    );
    const marker = body.querySelector<HTMLElement>(
      `.highlight-note-marker[data-highlight-id="${escaped}"]`
    );
    let anchor: HTMLElement | null = marker ?? marks[marks.length - 1] ?? null;
    if (!anchor) return null;
    // Never inside a link (tapping the note would follow it) or a block that
    // can't take a note mid-way; step out to after it instead.
    const link = anchor.closest('a');
    if (link && body.contains(link)) anchor = link;
    const rigid = anchor.closest<HTMLElement>(UNSPLITTABLE);
    if (rigid && body.contains(rigid)) {
      anchor = rigid;
      while (anchor.parentElement && anchor.parentElement !== body) anchor = anchor.parentElement;
    }
    return anchor;
  }

  /** Put the host right after its anchor, touching the DOM only if it moved. */
  function placeGloss(host: HTMLElement, body: HTMLElement, id: string) {
    const anchor = glossAnchor(body, id);
    if (!anchor) host.remove();
    else if (anchor.nextSibling !== host) anchor.after(host);
  }

  // One host per open gloss. Redrawing the marks (saving the note, publishing
  // it) leaves the host where it is — the marks are rebuilt around it — so the
  // note isn't torn down and unfolded again, or blurred mid-edit, each time.
  $effect(() => {
    const id = highlights.glossId;
    const body = contentEl();
    if (layout !== 'gloss' || !id || !body) {
      glossHost = null;
      return;
    }
    const host = document.createElement('div');
    host.setAttribute(MARGINALIA_ATTR, '');
    host.className = 'marginalia-gloss-host';
    placeGloss(host, body, id);
    glossHost = host;
    return () => {
      const parent = host.parentNode;
      host.remove();
      // Rejoin the text the host split, so the paragraph is as it was.
      parent?.normalize();
    };
  });

  // …and follows its passage if a redraw does move it.
  $effect(() => {
    void highlights.marksVersion;
    const host = glossHost;
    const body = contentEl();
    const id = untrack(() => highlights.glossId);
    if (host && body && id) placeGloss(host, body, id);
  });

  const glossHighlight = $derived.by(() => {
    void highlights.marksVersion;
    const id = highlights.glossId;
    return id ? itemLabelsStore.getHighlights(itemKey()).find((h) => h.id === id) : undefined;
  });

  function portal(node: HTMLElement, target: HTMLElement) {
    target.appendChild(node);
    // Bring a freshly unfolded note into view if it opened below the fold.
    void tick().then(() => node.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    return {
      destroy() {
        node.remove();
      },
    };
  }

  // ── Shared note wiring ────────────────────────────────────────────
  function noteProps(highlight: Highlight) {
    const id = highlight.id;
    return {
      highlight,
      editing: highlights.editingId === id,
      active: highlights.activeId === id,
      onEdit: () => highlights.openNote(id),
      onSave: (note: string) => highlights.saveNote(id, note),
      onClose: () => highlights.closeNote(),
      onRemove: () => highlights.removeHighlightWithUndo(id),
      onPublish: highlights.publishToMargin ? () => highlights.publishToMargin?.(id) : undefined,
      onUnpublish: highlights.unpublishFromMargin
        ? () => highlights.unpublishFromMargin?.(id)
        : undefined,
      onHover: (on: boolean) => highlights.setActive(on ? id : null),
      dated: datedFor?.(id) ?? null,
    };
  }
</script>

<!-- Ties a note that had to move down back to its bracket. -->
{#snippet leader(item: Inked<Span & { id: string }>, y: number | undefined)}
  {@const by = (y ?? item.ink.top) - (item.ink.top - 2)}
  {#if Math.abs(by) > 8}
    {@const x = GUTTER + item.lane * LANE}
    {@const h = item.ink.bottom - item.ink.top + 4}
    {@const beakX = h < 34 ? 6 : 8.4}
    <path
      class="leader"
      transform="translate({beakX} {h / 2})"
      d={leaderPath(item.id, NOTE_INSET - x - beakX - 4, by - h / 2 + 11)}
    />
  {/if}
{/snippet}

{#snippet ownRailView(r: OwnRail, width: number)}
  {@const mirrored = r.side === 'left'}
  <aside
    class="rail"
    class:rail-right={!mirrored}
    class:rail-left={mirrored}
    aria-label={mirrored ? 'Your highlights and notes, left column' : 'Your highlights and notes'}
    style:--rail={`${width}px`}
  >
    <svg class="rail-ink" width={width + NOTE_INSET} height={rootHeight} aria-hidden="true">
      {#each r.items as item (item.id)}
        {@const x = GUTTER + item.lane * LANE}
        {@const h = item.ink.bottom - item.ink.top + 4}
        {@const written = !!item.highlight.note?.trim()}
        {@const active = highlights.activeId === item.id || highlights.editingId === item.id}
        {@const prompt = prompted === item.id ? r.prompts.get(item.id) : undefined}
        <!-- The left margin draws the same bracket, mirrored to face the text. -->
        <g
          class="bracket"
          class:written
          class:active
          transform={mirrored
            ? `translate(${width + NOTE_INSET - x} ${item.ink.top - 2}) scale(-1 1)`
            : `translate(${x} ${item.ink.top - 2})`}
        >
          <path d={bracketPath(item.id, h)} />
          {@render leader(item, r.y.get(item.id) ?? prompt)}
        </g>
      {/each}
    </svg>

    {#each r.items as item (item.id)}
      {@const written = !!item.highlight.note?.trim()}
      {@const inset = GUTTER + item.lane * LANE - 6}
      {@const prompt = r.prompts.get(item.id)}
      {@const level = prompt === item.ink.top - 2}
      <!-- Unwritten, the hit area reaches past the bracket over the ghost
           "add a note" beside it, so the invitation holds as the pointer drifts to
           it. One that had to move waits for the pointer instead. -->
      <button
        class="bracket-hit"
        class:written
        class:lit={prompted === item.id}
        style:top={`${item.ink.top - (written ? 4 : 8)}px`}
        style:height={`${item.ink.bottom - item.ink.top + (written ? 8 : 16)}px`}
        style:left={mirrored ? undefined : `${inset}px`}
        style:right={mirrored ? `${inset}px` : undefined}
        style:width={level ? `${NOTE_INSET - inset + GHOST_WIDTH}px` : undefined}
        tabindex={written ? -1 : 0}
        aria-label={written ? 'Edit note' : 'Add a note'}
        onclick={() => highlights.openNote(item.id)}
        onmouseenter={() => {
          point(item.id);
          highlights.setActive(item.id);
        }}
        onmouseleave={() => {
          unpoint(item.id, prompt !== undefined && !level);
          highlights.setActive(null);
        }}
        onfocus={() => (focused = item.id)}
        onblur={() => (focused = null)}
      >
        {#if prompt !== undefined}
          <span
            class="ghost"
            style:top={`${prompt - item.ink.top + 8}px`}
            style:left={mirrored ? undefined : `${NOTE_INSET - inset}px`}
            style:right={mirrored ? `${NOTE_INSET - inset}px` : undefined}
            aria-hidden="true">add a note</span
          >
        {/if}
      </button>
    {/each}

    {#each r.written as item (item.id)}
      <div
        class="rail-slot"
        data-note={item.id}
        style:transform={`translateY(${r.y.get(item.id) ?? item.top}px)`}
        bind:offsetHeight={heights[item.id]}
      >
        <MarginNote variant="margin" {...noteProps(item.highlight)} />
      </div>
    {/each}
  </aside>
{/snippet}

{#snippet communityRailView(
  side: Side,
  items: Inked<CommunityItem>[],
  written: Inked<CommunityItem>[],
  y: Map<string, number>,
  width: number
)}
  {@const right = side === 'right'}
  <aside
    class="rail"
    class:rail-left={!right}
    class:rail-right={right}
    aria-label={right ? "Other readers' notes" : "Other readers' highlights"}
    style:--rail={`${width}px`}
  >
    <svg class="rail-ink" width={width + NOTE_INSET} height={rootHeight} aria-hidden="true">
      {#each items as item (item.id)}
        {@const x = GUTTER + item.lane * LANE}
        {@const h = item.ink.bottom - item.ink.top + 4}
        <g
          class="bracket pencil"
          transform={right
            ? `translate(${x} ${item.ink.top - 2})`
            : `translate(${width + NOTE_INSET - x} ${item.ink.top - 2}) scale(-1 1)`}
        >
          <path d={bracketPath(`c:${item.id}`, h)} />
          {#if right}{@render leader(item, y.get(item.id))}{/if}
        </g>
      {/each}
    </svg>
    {#each items as item (item.id)}
      {@const inset = `${GUTTER + item.lane * LANE - 6}px`}
      <button
        class="bracket-hit pencil"
        style:top={`${item.ink.top - 4}px`}
        style:height={`${item.ink.bottom - item.ink.top + 8}px`}
        style:left={right ? inset : undefined}
        style:right={right ? undefined : inset}
        aria-label="Highlighted by {names(item.group)}"
        onclick={(e) => community.open(item.id, e.currentTarget)}
        onmouseenter={() => community.setActive(item.id)}
        onmouseleave={() => community.setActive(null)}
      ></button>
    {/each}
    {#each written as item (item.id)}
      {@const person = firstNote(item.group)}
      <div
        class="rail-slot"
        style:transform={`translateY(${y.get(item.id) ?? item.top}px)`}
        bind:offsetHeight={heights[item.id]}
      >
        <button
          class="community-note"
          onclick={(e) => community.open(item.id, e.currentTarget)}
          onmouseenter={() => community.setActive(item.id)}
          onmouseleave={() => community.setActive(null)}
        >
          <span class="community-text">{person?.note}</span>
          <span class="community-by">{names(item.group)}</span>
        </button>
      </div>
    {/each}
  </aside>
{/snippet}

<div
  class="marginalia"
  class:on-ground={!!ground}
  style:--note-inset={`${NOTE_INSET}px`}
  bind:this={rootEl}
  bind:clientHeight={rootHeight}
>
  {#if layout === 'margin' && rightRail >= MIN_RAIL - 40}
    {@render ownRailView(rightOwn, rightRail)}
  {/if}
  {#if layout === 'margin' && leftOwn.items.length > 0 && leftRail >= MIN_RAIL - 40}
    {@render ownRailView(leftOwn, leftRail)}
  {/if}
  {#if layout === 'margin' && rightRail >= MIN_RAIL - 40}
    {#if leftComm.length > 0}
      {@render communityRailView('left', leftComm, writtenComm, commY, Math.max(leftRail, 0))}
    {/if}
    {#if rightComm.length > 0}
      {@render communityRailView('right', rightComm, rightComm, rightOwn.y, rightRail)}
    {/if}
  {/if}
</div>

{#if layout === 'gloss' && glossHost && glossHighlight}
  {#key glossHost}
    <div class="gloss-slot" use:portal={glossHost}>
      <MarginNote
        variant="gloss"
        {...noteProps(glossHighlight)}
        onClose={() => {
          highlights.closeNote();
          // Closing an editor that ended empty folds the gloss away too; there
          // is nothing left to show under the paragraph.
          if (!glossHighlight?.note?.trim()) highlights.toggleGloss(glossHighlight.id);
        }}
        onFold={() => highlights.toggleGloss(glossHighlight.id)}
      />
    </div>
  {/key}
{/if}

<style>
  /* Covers the article column exactly; the rails hang off its sides. */
  .marginalia {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .on-ground {
    --color-text-secondary: var(--ground-dim);
  }

  .rail {
    position: absolute;
    top: 0;
    bottom: 0;
    width: calc(var(--rail) + var(--note-inset));
  }

  .rail-right {
    left: 100%;
  }

  .rail-left {
    right: 100%;
  }

  .rail-ink {
    position: absolute;
    top: 0;
    left: 0;
    overflow: visible;
    pointer-events: none;
  }

  .rail-right .rail-ink {
    left: 0;
  }

  .rail-left .rail-ink {
    left: auto;
    right: 0;
  }

  /* Hand-drawn brackets. A highlight with a note gets ink; a bare one gets a
     fainter stroke of the same pen. */
  .bracket path {
    fill: none;
    stroke: var(--ink-note-soft);
    stroke-width: 1.35;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.75;
    transition:
      opacity 0.18s ease,
      stroke 0.18s ease;
  }

  .bracket.written path {
    stroke: var(--ink-note);
    opacity: 0.6;
  }

  .bracket.active path {
    stroke: var(--ink-note);
    opacity: 1;
  }

  .bracket path.leader {
    stroke-width: 1;
    stroke-dasharray: 1 3.2;
    opacity: 0.8;
  }

  .bracket.pencil path {
    stroke: var(--ink-pencil-soft);
    opacity: 1;
  }

  /* An invisible strip over each bracket: click it to write. */
  .bracket-hit {
    position: absolute;
    width: 22px;
    padding: 0;
    border: none;
    border-radius: 3px;
    background: none;
    cursor: pointer;
    pointer-events: auto;
  }

  .bracket-hit:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 1px;
  }

  .ghost {
    position: absolute;
    font-family: var(--font-hand);
    font-size: calc(var(--article-font-size, 1.125rem) * 0.86);
    line-height: 1.3;
    color: var(--ink-note-soft);
    opacity: 0;
    transform: translateX(-3px);
    transition:
      opacity 0.18s ease,
      transform 0.18s ease;
    pointer-events: none;
    white-space: nowrap;
  }

  .bracket-hit.lit .ghost {
    z-index: 1;
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }

  /* Placed by translateY, not top: notes re-settle whenever a neighbour grows
     or a highlight lands, and animating top re-ran layout every frame. */
  .rail-slot {
    position: absolute;
    top: 0;
    width: var(--rail);
    pointer-events: auto;
    transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .rail-right .rail-slot {
    left: var(--note-inset);
  }

  .rail-left .rail-slot {
    right: var(--note-inset);
    text-align: right;
  }

  /* A note in the left margin is set flush against the text it's about. */
  .rail-left .rail-slot :global(.note-read) {
    text-align: right;
  }

  /* Another reader's note: the same kind of mark in someone else's pencil,
     signed in small type the way a borrowed book's margins are. */
  .community-note {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.2rem;
    width: 100%;
    padding: 0;
    border: none;
    background: none;
    text-align: right;
    color: var(--ink-pencil);
    cursor: pointer;
    opacity: 0.85;
    transition: opacity 0.18s ease;
  }

  .rail-right .community-note {
    align-items: flex-start;
    text-align: left;
  }

  .community-note:hover,
  .community-note:focus-visible {
    opacity: 1;
  }

  .community-note:focus-visible {
    outline: 2px solid var(--color-primary);
    outline-offset: 3px;
    border-radius: 2px;
  }

  .community-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    overflow: hidden;
    font-family: var(--font-hand);
    font-size: calc(var(--article-font-size, 1.125rem) * 0.84);
    line-height: 1.3;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .community-by {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-sans-serif);
    font-size: var(--text-2xs);
    letter-spacing: 0.01em;
    color: var(--color-text-secondary);
  }

  .gloss-slot {
    display: block;
  }

  @media (prefers-reduced-motion: reduce) {
    .bracket path,
    .ghost,
    .rail-slot,
    .community-note {
      transition: none;
    }
  }
</style>
