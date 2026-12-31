<script lang="ts">
  // The open page or, in the new desktop design, two side by side: a link's page
  // beside the one it's in, and on a wide window the last two opened. Each is a
  // whole reader (`SavedReader`). What there's one of however many are open is
  // here: the ground they lie on, a place standing beside them as a list, the
  // rest of the Desk as spines, and which page the keys act on.
  import { onDestroy, onMount, tick, untrack, type Snippet } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { page as appPage } from '$app/state';
  import Icon from '$lib/components/Icon.svelte';
  import BesideList from '$lib/components/beside/BesideList.svelte';
  import type { ReaderLevel, useReaderStack } from '$lib/hooks/useReaderStack.svelte';
  import { besideStore } from '$lib/stores/beside.svelte';
  import { deskEntryFor, deskEntryForSave, deskStore } from '$lib/stores/desk.svelte';
  import type { FeedDisplayItem } from '$lib/stores/feedView.svelte';
  import { keyboardStore } from '$lib/stores/keyboard.svelte';
  import { newDesign } from '$lib/stores/newDesign.svelte';
  import { preferences } from '$lib/stores/preferences.svelte';
  import { savesStore } from '$lib/stores/saves.svelte';
  import type { SavedItem } from '$lib/types';
  import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
  import { pieceKeys, samePiece, type DeskEntry } from '$lib/utils/desk';
  import { openKeyInReader, provideOpenPages, switchKeyInReader } from '$lib/utils/openInReader';
  import {
    keepRow,
    moveInRow,
    shareSlots,
    slotFor,
    spinesAround,
    type Drawn,
  } from '$lib/utils/pieceRow';
  import {
    LIST,
    PAGE_EDGE,
    foldedLayout,
    fullLayout,
    keepsTwo,
    listFits,
    pageLayout,
    pairFits,
    spineWidth,
    withSpinesBefore,
  } from '$lib/utils/readerPage';
  import { moveRow, rowBefore, stopRow, type RowBefore, type RowPage } from '$lib/utils/rowMotion';
  import type { OpenPage, PageHandle } from './openPage';
  import DeskFind from './DeskFind.svelte';
  import DeskRest from './DeskRest.svelte';
  import DeskTile from './DeskTile.svelte';
  import ReaderPage from './ReaderPage.svelte';
  import ReaderSpines from './ReaderSpines.svelte';

  interface Props {
    reader: ReturnType<typeof useReaderStack>;
    /** The highlight the first piece was opened at, by the piece's key. */
    headedTo?: { key: string; highlight: string } | null;
    /** The reader for a piece, with what its host lets it do. */
    children: Snippet<[FeedDisplayItem]>;
  }

  let { reader, headedTo = null, children }: Props = $props();

  let windowWidth = $state(window.innerWidth);
  const handles = new SvelteMap<number, PageHandle>();

  let top = $derived(reader.levels.at(-1));
  let older = $derived(reader.levels.at(-2));
  // Full screen: the page the reader is in, and its notes, with nothing around them.
  let full = $state(false);
  let list = $derived(!full && listFits(windowWidth) ? besideStore.place : null);
  // The one page open can be closed to its spine: the reader is up with only the Desk in it.
  let foldedAt = $state.raw<{ id: number; key: string } | null>(null);
  const isFolded = (l?: ReaderLevel) =>
    !!l && newDesign.active && l.id === foldedAt?.id && l.item.key === foldedAt.key;
  // Without room for both, or with pages turned one by one, it's the one the
  // reader is in.
  let open = $derived.by((): ReaderLevel[] => {
    if (!top) return [];
    const closed = [older, top].find((l) => l?.id === reader.currentId && isFolded(l));
    if (closed) return [closed];
    // One reader for every level, in the old design and on phones.
    if (!older || older.id === top.id) return [top];
    const both =
      newDesign.active &&
      preferences.readerViewMode !== 'paged' &&
      older.item.key !== top.item.key &&
      (top.linked || keepsTwo(windowWidth)) &&
      pairFits(windowWidth, list !== null);
    return both ? [older, top] : [older.id === reader.currentId ? older : top];
  });

  // A page off the ground (a book, a PDF as printed) has the window to itself
  // while the reader is in it.
  let current = $derived(open.find((l) => l.id === reader.currentId) ?? top);
  const lies = (level?: ReaderLevel) => !!level && !!handles.get(level.id)?.grounded;
  let grounded = $derived(lies(current));
  let pair = $derived(!full && open.length === 2 && open.every(lies));
  let folded = $derived(grounded && isFolded(current));
  // Gone on from, it's open when the reader comes back to it.
  $effect(() => {
    if (foldedAt && !isFolded(reader.levels.find((l) => l.id === reader.currentId))) {
      foldedAt = null;
    }
  });
  let shown = $derived(
    (folded ? [] : pair ? open : [current]).flatMap((l) => (l && handles.get(l.id)) || [])
  );

  // The row they stand in. It outlives what's in it at any one moment.
  let kept: DeskEntry[] = [];
  let from: DeskEntry | undefined;
  let moves = $state(0);
  let row = $derived.by(() => {
    void moves;
    const pages = shown.map((page) => page.entry);
    kept = keepRow(kept, deskStore.entries, pages, top?.linked ? from : undefined);
    from = (current && handles.get(current.id)?.entry) ?? from;
    const here = new Set([...pages, ...deskStore.entries].flatMap(pieceKeys));
    return kept.filter((e) => pieceKeys(e).some((k) => here.has(k)));
  });
  // One taken off has no place to come back to. Not at once: a page left is put on the
  // Desk a moment after.
  $effect(() => {
    const here = row;
    const settled = setTimeout(() => (kept = here));
    return () => clearTimeout(settled);
  });
  // The Desk lies in the same order, so opening the reader again finds it as it was.
  $effect(() => {
    void row;
    const forget = deskStore.setRow(newDesign.active ? kept : []);
    // Once the pages closing with the reader are on the Desk (`SavedReader`'s `putDown`).
    return () => void setTimeout(forget);
  });
  // Which spines are drawn, where there isn't room for all, stays as it was when one is
  // moved along: another coming into sight would shift the row under the pointer.
  let inSight = $state.raw<{ pieces: DeskEntry[]; beside: string } | null>(null);
  // For as long as the same pages are open.
  let openNow = $derived(shown.map((page) => page.entry.key).join('\n'));
  // The ones there's no room for are in one past the last, and the Desk's empty
  // place stands after them all: what's picked there takes its place.
  let hasEmpty = $derived(!full && savesStore.articles.length > 0);
  let around = $derived.by(() => {
    const pages = shown.map((page) => page.entry);
    const others = full ? [] : row.filter((e) => !pages.some((page) => samePiece(e, page)));
    const bare = full
      ? fullLayout(windowWidth)
      : (folded ? foldedLayout : pageLayout)(
          windowWidth,
          others.length + (hasEmpty ? 1 : 0),
          list !== null,
          pair
        );
    const { empty, pieces: most, rest } = shareSlots(bare.spines, others.length, hasEmpty);
    const same = (list: DeskEntry[], e: DeskEntry) => list.some((o) => samePiece(o, e));
    const stay = inSight?.beside === openNow ? inSight.pieces : [];
    const still = stay.length === most && stay.every((e) => same(others, e));
    let seen = still ? row.filter((e) => same(pages, e) || same(stay, e)) : row;
    // The one just closed to its spine has one, wherever it stands.
    const at = folded && current ? handles.get(current.id)?.entry : undefined;
    const place = at ? seen.findIndex((e) => samePiece(e, at)) : -1;
    if (place >= most && most > 0) seen = seen.toSpliced(most - 1, place - most + 1);
    const drawn = spinesAround(seen, pages, most);
    const all = [...drawn.before, ...drawn.between, ...drawn.after];
    return { bare, empty, ...drawn, rest: rest ? others.filter((e) => !same(all, e)) : [] };
  });
  // Where each stands, whatever is being dragged.
  let layout = $derived(withSpinesBefore(around.bare, around.before.length, around.between.length));
  // Two pages stand as their pieces do in the row, whichever was opened last.
  let rightId = $derived.by(() => {
    if (!pair) return null;
    const [a, b] = shown.map((page) => row.findIndex((e) => samePiece(e, page.entry)));
    return (b < a ? open[0] : open[1]).id;
  });
  let spines = $derived([
    ...around.before.map((piece, n) => ({ piece, left: around.bare.left + n * layout.pitch })),
    ...around.between.map((piece, n) => ({
      piece,
      left: layout.left + layout.width + 12 + n * layout.pitch,
    })),
    ...around.after.map((piece, n) => ({ piece, left: layout.notesEnd + 12 + n * layout.pitch })),
  ]);

  let spineAt = $derived(spineWidth(layout.pitch));
  let restLeft = $derived(layout.notesEnd + 12 + around.after.length * layout.pitch);
  let emptyLeft = $derived(restLeft + (around.rest.length > 0 ? layout.pitch : 0));
  /** A panel opened at `left` is held inside the window. */
  const PANEL = 320;
  const shiftFor = (left: number) => Math.min(0, windowWidth - PANEL - 16 - left);
  // The row doesn't slide as the window is resized, so neither do its ends.
  let resizing = $state(false);
  let resized: ReturnType<typeof setTimeout> | undefined;
  function onresize() {
    resizing = true;
    clearTimeout(resized);
    resized = setTimeout(() => (resizing = false), 150);
  }

  // --- The ground ---------------------------------------------------------------

  function barBottom() {
    return document.querySelector('.shell-places')?.getBoundingClientRect().bottom ?? 0;
  }
  let barEnds = $state(barBottom());
  let groundTop = $derived(full ? PAGE_EDGE : barEnds);
  $effect(() => {
    if (!grounded) return;
    document.body.classList.add('reader-on-ground');
    // Banners over the bar come and go, so the ground starts where the bar ends.
    const bar = document.querySelector('.shell-places');
    const measure = () => (barEnds = barBottom());
    measure();
    const watch = new ResizeObserver(measure);
    if (bar?.parentElement) watch.observe(bar.parentElement);
    return () => {
      watch.disconnect();
      document.body.classList.remove('reader-on-ground');
    };
  });
  let groundVars = $derived(`--ground-top:${groundTop}px`);

  let besideFits = $derived(grounded && listFits(windowWidth));
  $effect(() => {
    besideStore.offer(besideFits && !full, besideFits && full ? () => (full = false) : null);
    return () => besideStore.offer(false);
  });
  onDestroy(() => besideStore.close());

  // A phone's width, or the old design, has no such thing.
  $effect(() => {
    if (newDesign.active) return;
    full = false;
    foldedAt = null;
  });
  $effect(() => {
    if (!full) return;
    document.body.classList.add('reader-full');
    return () => document.body.classList.remove('reader-full');
  });

  // The page behind the reader keeps still, and leaves the keys alone.
  let releaseListKeys: (() => void) | undefined;
  onMount(() => {
    document.body.style.overflow = 'hidden';
    // The overlay covers the sidebar, so anything that normally centers on the
    // content column (the share composer) has to center on the viewport while
    // it's up. This class is that signal.
    document.body.classList.add('reader-open');
    releaseListKeys = keyboardStore.coverList();
  });
  onDestroy(() => {
    document.body.style.overflow = '';
    document.body.classList.remove('reader-open');
    releaseListKeys?.();
  });

  // --- The row moving -------------------------------------------------------------

  let room = $state<HTMLElement>();
  const pagesNow = (): RowPage[] =>
    shown.flatMap((page) =>
      page.grounded && page.parts ? [{ entry: page.entry, ...page.parts }] : []
    );
  const spinesNow = (pieces: DeskEntry[]) =>
    [...(room?.querySelectorAll<HTMLElement>('[data-spine]') ?? [])].flatMap((el) => {
      const entry = pieces.find((e) => e.key === el.dataset.spine);
      return entry ? [{ entry, el }] : [];
    });
  // What's drawn, until the next change is.
  let drawn: { standing?: string; folded: boolean; pages: RowPage[]; spines: DeskEntry[] } = {
    folded: false,
    pages: [],
    spines: [],
  };
  let onGround = false;
  let moving: RowBefore | null = null;
  // Everything the row's places come from but the window's width: resizing doesn't move it.
  let standing = $derived(
    [
      grounded,
      folded,
      list !== null,
      ...open.map((l) => `${l.id} ${l.item.key}`),
      ...shown.map((page) => page.entry.key),
      ...spines.map((s) => s.piece.key),
      around.before.length,
      around.between.length,
      rightId,
    ].join('\n')
  );
  $effect.pre(() => {
    void standing;
    // One change to what's open comes as a few to the row (the page left is put on
    // the Desk after): it moves once, from before the first.
    if (!grounded) {
      onGround = false;
      stopRow();
      return;
    }
    if (moving) return;
    // The first page grows by itself (`growPage`), and the spines come to stand by it.
    const from = onGround ? drawn : { pages: [], spines: [] };
    if (onGround && drawn.standing === standing) return;
    onGround = true;
    untrack(() => {
      const pages = shown.map((page) => page.entry);
      moving = rowBefore(
        from.pages,
        spinesNow(from.spines),
        (e) => !pages.some((page) => samePiece(page, e))
      );
      if (moving) void tick().then(tick).then(settle);
    });
  });
  function settle() {
    const before = moving;
    moving = null;
    if (before && grounded && room?.isConnected) {
      // One being dragged is where the pointer has it.
      moveRow(
        before,
        pagesNow().filter((p) => !isHeld(p.entry)),
        spinesNow(spines.map((s) => s.piece).filter((e) => !isHeld(e)))
      );
    }
  }
  $effect(() => {
    void standing;
    untrack(() => {
      drawn = {
        standing,
        folded,
        pages: grounded ? pagesNow() : [],
        spines: spines.map((s) => s.piece),
      };
    });
  });

  // --- Dragging one along -----------------------------------------------------------

  // The piece held, once it has moved enough to be a drag. The others make way as it
  // passes them, and it settles in the place left when it's let go.
  const LIFT_PX = 5;
  let grabbed: { piece: DeskEntry; id: number; startX: number } | null = null;
  let held = $state.raw<{ piece: DeskEntry; by: number; x: number; was: DeskEntry[] } | null>(null);
  const isHeld = (e: DeskEntry) => !!held && samePiece(held.piece, e);
  let said = $state('');

  /** The pieces drawn, where they stand. */
  function standingNow(): Drawn[] {
    const pages = shown.flatMap((page) => {
      const level = open.find((l) => handles.get(l.id) === page);
      const left = level && level.id === rightId ? layout.second! : layout.left;
      return level ? [{ entry: page.entry, left, width: layout.width }] : [];
    });
    return [
      ...spines.map((s) => ({ entry: s.piece, left: s.left, width: spineAt })),
      ...pages,
    ].sort((a, b) => a.left - b.left);
  }

  /** Put a piece at a place among the others drawn. */
  function putAt(piece: DeskEntry, others: Drawn[], slot: number) {
    inSight = { pieces: spines.map((s) => s.piece), beside: openNow };
    kept = moveInRow(
      kept,
      piece,
      others.map((o) => o.entry),
      slot
    );
    moves += 1;
  }

  function grab(e: PointerEvent, piece: DeskEntry) {
    if (e.button !== 0 || !e.isPrimary || held || full || standingNow().length < 2) return;
    grabbed = { piece, id: e.pointerId, startX: e.clientX };
  }

  function drag(e: PointerEvent) {
    if (!grabbed || e.pointerId !== grabbed.id) return;
    // Let go somewhere it wasn't heard.
    if (!(e.buttons & 1)) return drop();
    const { piece, startX } = grabbed;
    if (!held) {
      if (Math.abs(e.clientX - startX) < LIFT_PX) return;
      const at = standingNow().find((o) => samePiece(o.entry, piece));
      if (!at) return drop();
      stopRow();
      held = { piece, by: startX - at.left, x: at.left, was: kept };
      // Over a video in the page too.
      room?.setPointerCapture(e.pointerId);
    }
    e.preventDefault();
    held = { ...held, x: e.clientX - held.by };
    const all = standingNow();
    const at = all.findIndex((o) => isHeld(o.entry));
    if (at < 0) return drop();
    const others = all.toSpliced(at, 1);
    const slot = slotFor({ ...all[at], left: held.x }, others, at);
    if (slot !== at) putAt(piece, others, slot);
  }

  /** Let go: it settles where it stands now, or goes back to where it was. */
  function drop(back = false, e?: PointerEvent) {
    // Another finger's.
    if (e && e.pointerId !== grabbed?.id) return;
    grabbed = null;
    if (!held) return;
    const moved = held.was === kept ? null : held.piece;
    // The release may land as a click, which would open it.
    const swallow = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
    settleFrom(() => {
      if (back) kept = held!.was;
      moves += 1;
      held = null;
    });
    if (back || !moved) return;
    deskStore.arrange(kept);
    // An open page may be one that can't lie on the Desk, or was taken off it.
    if (deskStore.holds(moved)) deskStore.keep(moved);
  }

  /** Make a change to where things stand, and have them go there from where they are. */
  function settleFrom(change: () => void) {
    if (!moving) moving = rowBefore(pagesNow(), spinesNow(spines.map((s) => s.piece)), () => false);
    const started = moving;
    change();
    if (started) void tick().then(() => moving === started && settle());
  }

  function step(piece: DeskEntry, by: 1 | -1) {
    const all = standingNow();
    const at = all.findIndex((o) => samePiece(o.entry, piece));
    const others = all.toSpliced(at, 1);
    if (at < 0 || at + by < 0 || at + by > others.length) return;
    putAt(piece, others, at + by);
    deskStore.arrange(kept);
    deskStore.keep(piece);
    said = `“${piece.title}” is ${row.findIndex((e) => samePiece(e, piece)) + 1} of ${row.length}`;
    // Moving it in the page takes the focus off it.
    void tick().then(() =>
      room?.querySelector<HTMLElement>(`[data-spine="${CSS.escape(piece.key)}"] .open`)?.focus()
    );
  }

  // --- Going from piece to piece --------------------------------------------------

  let headed = untrack(() => headedTo);

  function enter(level: ReaderLevel) {
    if (level.id !== reader.currentId) reader.choose(level.id);
  }

  function goTo(level: ReaderLevel) {
    enter(level);
    const page = handles.get(level.id);
    // Taken off while it was closed to its spine, and opened again.
    if (folded && page && !deskStore.holds(page.entry)) deskStore.keep(page.entry);
    foldedAt = null;
    page?.focus();
  }

  /** Close the page to its spine. The one beside it, if there is one, stays open. */
  function fold() {
    if (!current) return;
    ignoreSecondClick();
    full = false;
    if (pair) return reader.closeItem(current.item);
    const at = handles.get(current.id)?.entry;
    foldedAt = { id: current.id, key: current.item.key };
    void tick().then(() => focusSpine(at));
  }

  /** The row closes up under the pointer: a double-click would land on another piece's ×. */
  function ignoreSecondClick() {
    const ignore = (e: MouseEvent) => {
      if (e.detail < 2) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const presses = ['mousedown', 'click'] as const;
    for (const press of presses) window.addEventListener(press, ignore, { capture: true });
    setTimeout(() => {
      for (const press of presses) window.removeEventListener(press, ignore, { capture: true });
    }, 600);
  }

  function focusSpine(piece?: DeskEntry) {
    const spine = spines.find((s) => piece && samePiece(s.piece, piece))?.piece.key;
    (
      room?.querySelector<HTMLElement>(`[data-spine="${CSS.escape(spine ?? '')}"] .open`) ??
      room?.querySelector<HTMLElement>('.open, .end button')
    )?.focus();
  }

  // The last piece taken off: there's nothing left to stand here.
  let bare = $derived(folded && row.length === 0);
  $effect(() => {
    if (bare) untrack(() => reader.leaveReader());
  });
  // Out of sight, a page can't take the focus: it does once one is open again.
  let wasFolded = false;
  $effect(() => {
    if (wasFolded && !folded && current) handles.get(current.id)?.focus();
    wasFolded = folded;
  });

  /** The page `key` is open in, if it is. */
  const pageOf = (key: string) => open.find((l) => handles.get(l.id)?.keys.includes(key));

  /** Going on from a page keeps it, but not to look through a list. */
  function go(key: string, keeps = true) {
    const at = pageOf(key);
    if (at) {
      goTo(at);
      return;
    }
    // Open too, out of sight behind the one closed to its spine.
    const behind = folded && [older, top].find((l) => l && l !== current && l.item.key === key);
    if (behind) {
      enter(behind);
      return;
    }
    const here = current && handles.get(current.id)?.entry;
    if (keeps && here) deskStore.goOn(here, key);
    // What was pressed may go with the page: the keys stay with the reader.
    if (top) handles.get(top.id)?.flush();
    if (current) handles.get(current.id)?.focus();
    // Closed to its spine, it isn't one to stand beside: it stays closed until the other is here.
    if (!grounded || folded || !keepsTwo(windowWidth) || appPage.state.searchOpen)
      switchKeyInReader(key);
    else if (reader.levels.length > 1) switchKeyInReader(key, 'keep');
    else openKeyInReader(key, false);
  }

  /** Chosen for the empty place: it takes it, and opens there. */
  function pick(save: SavedItem) {
    const there = deskStore.entryForSave(save);
    if (there) return go(there.key);
    const key = savedItemDisplayKey(save);
    deskStore.lend({ type: 'saved', item: save, key });
    if (!pageOf(key)) deskStore.place(deskEntryForSave(save), deskStore.entries.length);
    go(key);
  }

  function takeOff(key: string) {
    const at = spines.findIndex((s) => s.piece.key === key);
    deskStore.remove(key);
    if (!folded) return regain();
    void tick().then(() => focusSpine((spines[at] ?? spines.at(-1))?.piece));
  }

  /** What had the focus is gone. */
  function regain() {
    if (folded) focusSpine();
    else if (current) handles.get(current.id)?.focus();
  }

  // A link to one of the two goes to it; one in the older opens in the other's place.
  $effect(() =>
    provideOpenPages({
      inOlder: () => pair && current?.id === open[0].id,
      goTo(key) {
        const at = pair ? pageOf(key) : undefined;
        if (at) goTo(at);
        return !!at;
      },
    })
  );

  /** Chosen in the list beside the page, at a highlight if that's what was chosen. */
  function openBeside(item: FeedDisplayItem, highlight?: string) {
    const at = pageOf(item.key);
    if (at) {
      goTo(at);
      if (highlight) handles.get(at.id)?.show(highlight);
      return;
    }
    headed = highlight ? { key: item.key, highlight } : null;
    deskStore.lend(item);
    go(item.key, false);
  }

  // A page opened beside another takes the focus, and so does the one left when
  // the other closes.
  let were = untrack(() => open.map((l) => l.id));
  $effect(() => {
    const ids = open.map((l) => l.id);
    const opened = ids.at(-1) !== were.at(-1);
    const changed = ids.join() !== were.join();
    were = ids;
    if (!changed) return;
    void tick().then(() => {
      if (opened || document.activeElement === document.body) {
        if (current) handles.get(current.id)?.focus();
      }
    });
  });

  let pressed: { e: KeyboardEvent; on: number | undefined } | null = null;

  function pageFor(level: ReaderLevel): OpenPage {
    const { id } = level;
    return {
      get place() {
        const right = rightId === id;
        const entry = handles.get(id)?.entry;
        const stands = right ? layout.second! : layout.left;
        // Dragged along, its text goes with it over the other one.
        const dragged = held && entry && isHeld(entry) ? held.x - stands : null;
        const edge = layout.second === null || dragged !== null ? 0 : layout.second - 8;
        return {
          left: stands + (dragged ?? 0),
          width: layout.width,
          pad: layout.pad,
          notesStart: list || around.before.length > 0 ? stands + (dragged ?? 0) : 0,
          notesEnd: pair ? null : layout.notesEnd + (dragged ?? 0),
          from: right ? edge : 0,
          to: pair && !right && dragged === null ? windowWidth - edge : 0,
          top: groundTop,
        };
      },
      get current() {
        return current?.id === id;
      },
      get hidden() {
        return folded || (!pair && current?.id !== id);
      },
      takes(e) {
        // Both pages hear it, and the first may act on it by going to the other.
        if (pressed?.e !== e) pressed = { e, on: current?.id };
        return pressed.on === id;
      },
      enter: () => enter(level),
      get full() {
        return full;
      },
      setFull: (on) => (full = on),
      fold,
      get folded() {
        return folded;
      },
      leave: () => reader.leaveReader(),
      leaves: () => reader.closing,
      source: () =>
        top?.linked && top.id === id && older ? deskEntryFor(older.item, '') : undefined,
      first: () => drawn.pages.length === 0 && !drawn.folded,
      headedFor(keys) {
        const to = headed;
        headed = null;
        return to && keys.includes(to.key) ? to.highlight : null;
      },
      go,
      goAcross() {
        const other = open.length === 2 ? open.find((l) => l.id !== id) : undefined;
        if (other) goTo(other);
        return !!other;
      },
      along(by) {
        const entry = handles.get(id)?.entry;
        const at = entry ? row.findIndex((e) => samePiece(e, entry)) : -1;
        return at < 0 ? undefined : row[at + by]?.key;
      },
      get movable() {
        return pair || spines.length > 0;
      },
      grab(e) {
        const entry = handles.get(id)?.entry;
        // A finger on it scrolls the page.
        if (entry && e.pointerType !== 'touch') grab(e, entry);
      },
      register(handle) {
        handles.set(id, handle);
        return () => handles.delete(id);
      },
    };
  }
</script>

<svelte:window
  bind:innerWidth={windowWidth}
  {onresize}
  onpointermove={drag}
  onpointerup={(e) => drop(false, e)}
  onpointercancel={(e) => drop(true, e)}
  onkeydowncapture={(e) => {
    if (!held) return;
    // It has the keys until it's let go.
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.key === 'Escape') drop(true);
  }}
/>

{#if grounded}
  <div class="ground" class:full style={groundVars}></div>
{/if}

{#each open as level (level.id)}
  <ReaderPage page={pageFor(level)}>
    {@render children(level.item)}
  </ReaderPage>
{/each}

{#if grounded}
  <div class="room" style={groundVars} bind:this={room}>
    {#if list && current}
      <BesideList
        place={list}
        left={layout.listLeft}
        width={LIST}
        openKey={top?.item.key ?? ''}
        openKeys={new Set(folded ? [] : handles.get(current.id)?.keys)}
        onopen={openBeside}
      />
    {/if}
    {#if spines.length > 0}
      <ReaderSpines
        spines={spines.map((s) => (held && isHeld(s.piece) ? { ...s, left: held.x } : s))}
        width={spineAt}
        held={held?.piece}
        onopen={go}
        onremove={takeOff}
        ongrab={grab}
        onstep={step}
      />
    {/if}
    {#if around.rest.length > 0}
      <div class="end" class:resizing style:left={`${restLeft}px`} style:width={`${spineAt}px`}>
        <DeskTile
          label={`${around.rest.length} more on your Desk`}
          dialog="More on your Desk"
          shift={shiftFor(restLeft)}
        >
          <span class="count">{around.rest.length} more</span>
          {#snippet panel(close)}
            <DeskRest
              pieces={around.rest}
              ongone={regain}
              onopen={(key) => {
                close(false);
                go(key);
              }}
            />
          {/snippet}
        </DeskTile>
      </div>
    {/if}
    {#if around.empty}
      {@const left = emptyLeft}
      <div class="end" class:resizing style:left={`${left}px`} style:width={`${spineAt}px`}>
        <DeskTile
          label="Find something to read"
          dialog="Find something to read"
          shift={shiftFor(left)}
          dashed
        >
          <Icon name="plus" size={18} />
          {#snippet panel(close)}
            <DeskFind
              openKeys={new Set(shown.flatMap((page) => page.keys))}
              onchoose={(save) => {
                close(false);
                pick(save);
              }}
              onclose={close}
            />
          {/snippet}
        </DeskTile>
      </div>
    {/if}
    <p class="said" aria-live="polite">{said}</p>
  </div>
{/if}

<style>
  /* Over the shell's own bars (60) and under the places bar, which AppShell
     lifts to 65, and the dialogs either can open (100). */
  .ground {
    position: fixed;
    /* From the top of the bar: the page behind would show beside it. */
    inset: calc(var(--ground-top) - var(--places-bar-height)) 0 0;
    z-index: 62;
    background: var(--ground);
    animation: ground-in 0.25s ease;
  }

  .ground.full {
    top: 0;
  }

  @keyframes ground-in {
    from {
      opacity: 0;
    }
  }

  .end {
    position: fixed;
    /* A panel opens over the spines. */
    z-index: 63;
    top: var(--ground-top);
    bottom: 16px;
    /* Along with the row (`rowMotion`). */
    transition: left 0.56s cubic-bezier(0.22, 1, 0.36, 1);
  }

  /* Its panel over the other end, too. */
  .end:has(:global([aria-expanded='true'])) {
    z-index: 64;
  }

  .end.resizing {
    transition: none;
  }

  .count {
    font-size: var(--text-md);
    font-weight: var(--weight-semibold);
    white-space: nowrap;
    writing-mode: vertical-rl;
  }

  .said {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }

  /* And these over the page the reader is in, which is over the other one. */
  .room {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 64;
  }

  @media (prefers-reduced-motion: reduce) {
    .ground {
      animation: none;
    }

    .end {
      transition: none;
    }
  }
</style>
