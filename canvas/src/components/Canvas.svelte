<script lang="ts">
  import AttachedNotes from './AttachedNotes.svelte';
  import ArticleComments from './ArticleComments.svelte';
  import CardMenu from './CardMenu.svelte';
  import InsertMenu from './InsertMenu.svelte';
  import PdfSpace from './PdfSpace.svelte';
  import { closedAt, enterPdf, exitPdf, pdfGrids, pdfSpace } from '../lib/pdf/pdf.svelte';
  import PresetPicker from './PresetPicker.svelte';
  import ColorPicker from './ColorPicker.svelte';
  import KindMenu from './KindMenu.svelte';
  import { kindMenu, toggleKindMenu } from '../lib/canvas/cardKinds.svelte';
  import { presetKind } from '../lib/canvas/presets.svelte';
  import Icon from './Icon.svelte';
  import ConnectionTypePicker from './ConnectionTypePicker.svelte';
  import NoteEditor from './NoteEditor.svelte';
  import { fromMarkdown, renderBlocks } from '../lib/sources/articleBody';
  import NodeBody from './NodeBody.svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import Backlinks, { BACKLINK_DRAG, SEMBLE_DRAG } from './Backlinks.svelte';
  import { nodeUrl, pageConnections, placeConnection } from '../lib/canvas/sembleLinks.svelte';
  import { knownBacklinks, nodeSubjects, placeBacklink, yourSaves } from '../lib/canvas/backlinks.svelte';
  import type { Backlink } from '../lib/sources/backlinks';
  import type { PageConnection } from '../lib/sources/sembleConnections';
  import { CANVAS_REF, GROUP, GROUP_HEADER, isRef, note, NOTE, type CanvasNode } from '../lib/canvas/model';
  import { canvasTitle, enterCanvas, renameNested } from '../lib/canvas/nested.svelte';
  import { peekResolved, resolved } from '../lib/canvas/resolve.svelte';
  import { revealInPlace } from '../lib/canvas/reveal.svelte';
  import {
    addEdge,
    addNode,
    applyLayout,
    board,
    bringToFront,
    dragGroup,
    dropInto,
    dropTargets,
    frameAtPoint,
    moveNodes,
    removeEdge,
    removeNodes,
    sendToBack,
    updateEdge,
    updateNode,
  } from '../lib/canvas/store.svelte';
  import { fitTo, stopFlight, toWorld, view, wheelZoomFactor, zoomAt, arrival, flyTo, reducedMotion, startDive, endDives } from '../lib/canvas/view.svelte';
  import { addLink, canTidy, makeCanvas, makeGroup, newNoteAt, tidySelection, ui } from '../lib/ui.svelte';
  import { isLinkLike } from '../lib/atproto/fromUrl';
  import { coarsePointer, pinch } from '../lib/pinch';
  import { EMBED_DRAG, type EmbedDrag } from '../lib/canvas/embeds.svelte';
  import { DRAG_TYPE, insertPayload, isFrame, type Payload } from '../lib/canvas/insert';
  import { CONNECTION_TYPES, edgeColor, edgeText, isDirected } from '../lib/canvas/connectionTypes';
  import { BEND_MAX, EDGE_NOTE_MAX, type CanvasEdge } from '../lib/canvas/model';
  import { align, landingFrame, SNAP_PX, type Guide } from '../lib/canvas/align';
  import { tapTarget } from '../lib/canvas/connectTarget';
  import { bendTo, endToward, inside, route } from '../lib/canvas/route';
  import { ensureProfiles, people } from '../lib/notes/people.svelte';
  import { askToEdit, resumePendingShare, sembleEnds, shareEdge, shareState, syncEdge, unshareEdge, wordsLocked } from '../lib/canvas/share.svelte';
  import { auth } from '../lib/atproto/auth.svelte';

  /** Text being written. A note shown read-only is contenteditable="false", which doesn't count. */
  const EDITABLE = '[contenteditable]:not([contenteditable="false"])';
  let viewport: HTMLDivElement;
  let selectedEdge = $state<string | null>(null);
  let editingEdge = $state<string | null>(null);
  /** Writing in the selected connection's note, and where the press that started it landed. */
  let edgeNoteEditing = $state(false);
  let edgeNoteCaret: { x: number; y: number } | null = null;
  let edgeNoteEscaped = false;
  /** The publish / make-private question on the selected connection's lock, while it shows. */
  let confirmVis = $state<{ id: string; publish: boolean } | null>(null);
  // Gone with a new selection, and with a pan or drag (which hides the box).
  $effect(() => {
    void selectedEdge;
    void gesture;
    confirmVis = null;
  });
  $effect(() => {
    void selectedEdge;
    edgeNoteEditing = false;
  });
  let dropHover = $state(false);
  /** Space held: drag anywhere to pan, as in most canvas apps. */
  let spaceDown = $state(false);
  /** The last press was a right-button press that started a pan, so its menu stays shut. */
  let rightPan = false;
  /** The card a right-button press began on, whose menu opens if the press turns out to be a click. */
  let rightCard: string | null = null;
  /** The right-button press began on a connection, so it opens no insert menu. */
  let rightEdge = false;
  /** The card menu, open at this point in the viewport. It acts on the selection. */
  let menu = $state<{ x: number; y: number } | null>(null);
  /** Where it last opened, for what's chosen from it: by then it has closed. */
  let menuAt = { x: 0, y: 0 };
  /** The quick insert menu, open for this empty spot (canvas coordinates) after a click there. */
  let insertAt = $state<{ x: number; y: number } | null>(null);
  /** The card whose backlinks (Semble connections and records that point at it) are showing beside it. */
  let linksFor = $state<string | null>(null);
  /** Cards whose backlinks were asked for this session (by their subjects' key), so their count can show. */
  const linksAsked = new SvelteSet<string>();
  /** The frames dragged nodes would join if let go now. */
  let dropTargetIds = $state<Set<string>>(new Set());

  /** What a finger came down on: a card, a connection, or, while connecting by tap, whatever is there to connect to. */
  type Tap = { node: string; onKind: boolean } | { edge: string } | { connectFrom: string; pressed?: string };
  type Gesture =
    | {
        kind: 'pan';
        startX: number;
        startY: number;
        viewX: number;
        viewY: number;
        moved: boolean;
        button: number;
        /** A tap here (rather than a drag) opens the insert menu. */
        insert?: boolean;
        /** A finger's: it moves nothing until it's clearly more than a tap. */
        touch?: boolean;
        /** The finger came down on this card or connection, which a tap selects. */
        tap?: Tap;
      }
    | {
        kind: 'move';
        ids: string[];
        startX: number;
        startY: number;
        lastX: number;
        lastY: number;
        /** How far the cards now sit from where the pointer alone would put them, having snapped into line. */
        snapX: number;
        snapY: number;
        guides: Guide[];
        /** The cards the guides lead to. */
        near: string[];
        moved: boolean;
        /** The node grabbed, or null when the selection box was. */
        clickedId: string | null;
        additive: boolean;
        /** Picking cards, and this one was picked already: a click takes it out. */
        unpick?: boolean;
        /** The press was on the card's kind label: a click opens its menu. */
        onKind?: boolean;
        /** The press was on the text of the one selected note: a click (no drag) starts writing there. */
        textAt?: { x: number; y: number };
      }
    | { kind: 'resize'; id: string; startX: number; startY: number; w: number; h: number }
    | {
        kind: 'bend';
        id: string;
        /** Where the press began, in client coordinates. */
        startX: number;
        startY: number;
        /** The middle of the line when the press began, in canvas units. */
        from: { x: number; y: number };
        moved: boolean;
      }
    | {
        kind: 'connect';
        from: string;
        /** The pointer, in screen coordinates, so it stays put while the view scrolls or zooms. */
        x: number;
        y: number;
        /** Where the press began, in screen coordinates, to tell a click from a drag. */
        startX: number;
        startY: number;
        moved: boolean;
        /** Set by a click on the dot: the line follows the pointer until the next click. */
        sticky: boolean;
        /** By tapping: there's no pointer for a line to follow between taps. */
        touch?: boolean;
      }
    | {
        kind: 'marquee';
        x0: number;
        y0: number;
        x1: number;
        y1: number;
        /** A click here (rather than a drag) opens the insert menu. */
        insert: boolean;
      };
  let gesture = $state<Gesture | null>(null);
  /** Puts back what the gesture under way has changed so far, for when it turns out to be a pinch. */
  let revert: (() => void) | null = null;
  /** How far a press may wander and still be a click. A finger is less steady than a mouse. */
  const slop = (e: PointerEvent) => (e.pointerType === 'touch' ? 8 : 3);

  /**
   * Picking several cards by touch, which has no Shift key or selection box:
   * each tap adds a card to the selection or takes it out.
   */
  let picking = $state(false);
  $effect(() => {
    if (!board.selected.length) picking = false;
  });

  /** A finger held still on a card opens its menu, as a right-click does. */
  const HOLD_MS = 500;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  /** The press under way is a finger's on the canvas or a card, so the browser's own long-press menu stays shut. */
  let touchPress = false;
  /** The menu just opened under a held finger: lifting it mustn't click there. */
  let heldOpen = false;
  function holdForMenu(e: PointerEvent, id: string) {
    clearTimeout(holdTimer);
    const at = local(e);
    holdTimer = setTimeout(() => {
      const g = gesture;
      if (!g || (g.kind !== 'pan' && g.kind !== 'move') || g.moved) return;
      gesture = null;
      heldOpen = true;
      openMenu(id, at);
    }, HOLD_MS);
  }
  $effect(() => () => clearTimeout(holdTimer));

  /** A pinch is under way, until every finger has lifted. */
  let pinching = false;
  /** A second finger came down: whatever the first had begun was the start of a pinch, so it's put back. */
  function startPinch() {
    pinching = true;
    clearTimeout(holdTimer);
    const g = gesture;
    // Zooming out to find the card to connect to doesn't end connecting.
    if (g?.kind === 'pan' && g.tap && 'connectFrom' in g.tap) keepConnecting(g.tap.connectFrom, { x: g.startX, y: g.startY });
    else if (!(g?.kind === 'connect' && g.sticky)) gesture = null;
    dropTargetIds = new Set();
    revert?.();
    revert = null;
    stopFlight();
    menu = null;
    insertAt = null;
    kindMenu.current = null;
  }
  const followPinch = pinch({
    // Not from the toolbars and panels over the canvas, nor inside a PDF, which has its own.
    within: (t) => !pdfSpace.current && (t === viewport || world.contains(t)),
    start: startPinch,
    move: (s) => {
      const p = local({ clientX: s.x, clientY: s.y });
      zoomAt(p.x, p.y, s.factor);
      view.x += s.dx;
      view.y += s.dy;
    },
  });

  const nodes = $derived(board.canvas?.nodes ?? []);
  // Frames (collections) always sit behind everything else.
  const ordered = $derived([...nodes.filter((n) => isFrame(n)), ...nodes.filter((n) => !isFrame(n))]);
  const byId = $derived(new Map(nodes.map((n) => [n.id, n])));
  const selected = $derived(new Set(board.selected));
  /** The card a connection being made would land on. */
  const connectEnd = $derived(gesture?.kind === 'connect' ? toWorld(gesture.x, gesture.y) : null);
  /** The card being connected from by click or tap. A finger may pan or pinch meanwhile, which is a gesture of its own. */
  const connectingFrom = $derived(
    gesture?.kind === 'connect' && gesture.sticky ? gesture.from : gesture?.kind === 'pan' && gesture.tap && 'connectFrom' in gesture.tap ? gesture.tap.connectFrom : null,
  );
  const connectTarget = $derived(gesture?.kind === 'connect' && !gesture.touch && connectEnd ? nodeAt(connectEnd, gesture.from, true)?.id : undefined);

  // Fit the camera to a canvas each time a different one is opened.
  // Keep fitting and centring clear of the library and outline panels when they're open on a wide screen.
  function syncInset() {
    view.insetLeft = ui.libraryOpen && view.width > 720 ? 352 : 0;
    view.insetRight = ui.outlineOpen && board.canvas && view.width > 720 ? 344 : 0;
  }
  $effect(syncInset);

  let fittedFor: string | null = null;
  let world: HTMLDivElement;
  $effect(() => {
    const rkey = board.rkey;
    if (rkey && rkey !== fittedFor && viewport) {
      fittedFor = rkey;
      // The resize observer may not have reported yet on first open.
      const r = viewport.getBoundingClientRect();
      view.width = r.width;
      view.height = r.height;
      syncInset();
      const a = arrival.next;
      arrival.next = null;
      if (a?.rkey === rkey) {
        // Going into or out of a canvas card: carry on from the picture the card showed.
        // A pan begun during the dive was in the outer canvas's terms.
        gesture = null;
        stopFlight();
        Object.assign(view, a.from);
        void flyTo(a.to, 420).then(startDive());
        if (!reducedMotion()) world?.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      } else {
        endDives();
        fitTo($state.snapshot(board.canvas?.nodes ?? []) as CanvasNode[]);
      }
    }
  });

  /** The canvas card whose name is being edited above it. */
  let renaming = $state<string | null>(null);
  /**
   * A press on a card's name selects and drags the card like a press on the
   * card; a second one soon after renames it. (The canvas holds the pointer
   * during a press, so the name never sees a dblclick of its own.)
   */
  let titleDown: { id: string; at: number } | null = null;
  /** When a double press on a name started a rename, so the dblclick that follows does nothing else. */
  let renamedAt = 0;
  const DOUBLE_PRESS_MS = 500;
  /** Focus a field shown by a press once the press is over, so the press doesn't take focus back. */
  function focusAfterPress(el: HTMLInputElement) {
    const id = requestAnimationFrame(() => {
      el.focus();
      el.select();
    });
    return () => cancelAnimationFrame(id);
  }
  function onTitleDown(e: PointerEvent, n: CanvasNode) {
    const now = performance.now();
    const again = titleDown?.id === n.id && now - titleDown.at < DOUBLE_PRESS_MS;
    titleDown = { id: n.id, at: now };
    if (e.button !== 0 || !again) return;
    titleDown = null;
    renamedAt = now;
    e.stopPropagation();
    // Keep the press from moving focus off the name field that's about to appear.
    e.preventDefault();
    renaming = n.id;
  }
  async function commitRename(rkey: string, name: string) {
    renaming = null;
    try {
      await renameNested(rkey, name);
    } catch (err) {
      ui.canvasError = `Couldn’t rename it: ${err instanceof Error ? err.message : err}`;
    }
  }

  $effect(() => {
    const ro = new ResizeObserver(() => {
      const r = viewport.getBoundingClientRect();
      view.width = r.width;
      view.height = r.height;
    });
    ro.observe(viewport);
    // Wheel must be non-passive to stop the page from scrolling or zooming.
    // When the canvas last panned: a pan (and its momentum) keeps going even
    // as a card with scrolling text slides under the pointer.
    let lastPan = 0;
    const onWheel = (e: WheelEvent) => {
      // A plain vertical scroll over a card's scrolling text scrolls the text, while it can.
      if (!e.ctrlKey && !e.metaKey && e.timeStamp - lastPan > 150 && scrollsWithin(e)) return;
      e.preventDefault();
      // The pinch that left a PDF keeps sending events for a moment; let the flight back out finish.
      if ((e.ctrlKey || e.metaKey) && performance.now() - closedAt < 400) return;
      stopFlight();
      menu = null;
      insertAt = null;
      if (kindMenu.current) {
        kindMenu.current = null;
        viewport.focus({ preventScroll: true });
      }
      const r = viewport.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(e.clientX - r.left, e.clientY - r.top, wheelZoomFactor(e));
      } else {
        view.x -= e.deltaX;
        view.y -= e.deltaY;
        lastPan = e.timeStamp;
      }
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      viewport.removeEventListener('wheel', onWheel);
    };
  });

  function scrollsWithin(e: WheelEvent): boolean {
    const el = (e.target as Element | null)?.closest?.('[data-scrollable]');
    if (!(el instanceof HTMLElement) || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return false;
    if (e.deltaY < 0) return el.scrollTop > 0;
    if (e.deltaY > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    return false;
  }

  function local(e: { clientX: number; clientY: number }) {
    const r = viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The topmost node at a point. With `frameTitlesOnly`, a frame counts only on its title strip. */
  function nodeAt(world: { x: number; y: number }, except?: string, frameTitlesOnly = false): CanvasNode | undefined {
    for (let i = ordered.length - 1; i >= 0; i--) {
      const n = ordered[i];
      if (n.id === except) continue;
      const bottom = frameTitlesOnly && isFrame(n) ? n.y + Math.min(n.h, GROUP_HEADER) : n.y + n.h;
      if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= bottom) return n;
    }
  }

  /**
   * Dragging empty space draws a selection box. Shift-drag, Space-drag, the
   * middle or right button and touch pan instead (a finger has no Shift key).
   * The right button pans from cards too, since cards ignore it.
   */
  function onBackgroundDown(e: PointerEvent) {
    if (e.button === 2) {
      // Fields and links keep their own menu (spelling, open in new tab).
      if (keepsContextMenu(e.target)) return;
      // A right-click in the gaps of a selection's box is a right-click on the selection.
      if (!rightCard && board.selected.length && inSelectionBox(e)) rightCard = board.selected[0];
      // On empty canvas it offers things to add, unless it's only letting go of a menu, a note
      // being written or a connection (which has no menu of its own yet).
      const insert = !rightCard && !rightEdge && !ui.editing && !ui.editingNote && e.timeStamp !== ui.dismissedPress;
      viewport.focus();
      stopFlight();
      const p = local(e);
      gesture = { kind: 'pan', startX: p.x, startY: p.y, viewX: view.x, viewY: view.y, moved: false, button: 2, insert };
      rightPan = true;
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0 && e.button !== 1) return;
    // A click on empty canvas offers things to add there, unless it's just letting go of a selection or menu.
    const insert =
      e.button === 0 &&
      !board.selected.length &&
      !selectedEdge &&
      !ui.editing &&
      !ui.editingNote &&
      e.timeStamp !== ui.dismissedPress &&
      !!board.canvas &&
      !pdfSpace.current;
    viewport.focus();
    stopFlight();
    selectedEdge = null;
    editingEdge = null;
    const p = local(e);
    const w = toWorld(p.x, p.y);
    const box = selectionBox;
    if (e.shiftKey || spaceDown || e.button === 1 || e.pointerType === 'touch') {
      // Shift and Space say "move around"; a finger can only tap to add.
      gesture = { kind: 'pan', startX: p.x, startY: p.y, viewX: view.x, viewY: view.y, moved: false, button: e.button, touch: e.pointerType === 'touch', insert: insert && e.pointerType === 'touch' && !e.shiftKey && !spaceDown };
    } else if (box && w.x >= box.x && w.x <= box.x + box.w && w.y >= box.y && w.y <= box.y + box.h) {
      // Inside the selection box: drag the selection.
      gesture = { kind: 'move', ids: dragGroup(board.selected), startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, snapX: 0, snapY: 0, guides: [], near: [], moved: false, clickedId: null, additive: true };
    } else {
      gesture = { kind: 'marquee', x0: w.x, y0: w.y, x1: w.x, y1: w.y, insert };
    }
    viewport.setPointerCapture(e.pointerId);
  }

  /**
   * A card's insides (links, text, buttons, article text) answer presses only
   * when it is the one card selected. Anywhere else on a card, a press selects
   * and drags it, so a drag that starts on a link title moves the card instead
   * of dragging the link's address out.
   */
  function isLive(id: string) {
    return board.selected.length === 1 && board.selected[0] === id;
  }
  /** The current press began inside a card that isn't live, so its mousedown and click stop at the card. */
  let inertPress = false;

  /** Whether a press landed on its target's scrollbar rather than its content. A scrollbar press targets the scroller itself. */
  function onScrollbar(e: PointerEvent, el: Element) {
    if (!(el instanceof HTMLElement) || !el.offsetWidth || !el.offsetHeight) return false;
    if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return false;
    // The rect is in screen pixels (after zoom); client sizes are layout pixels.
    const r = el.getBoundingClientRect();
    const x = ((e.clientX - r.left) * el.offsetWidth) / r.width;
    const y = ((e.clientY - r.top) * el.offsetHeight) / r.height;
    return x > el.clientLeft + el.clientWidth || y > el.clientTop + el.clientHeight;
  }

  function onBodyDownCapture(e: PointerEvent, n: CanvasNode) {
    if (e.button !== 0 || spaceDown || isLive(n.id)) return;
    const t = e.target as Element;
    // A frame's open space under a finger, with Shift, or inside a selection's box is canvas (see onNodeDown).
    if (isFrame(n) && (e.pointerType === 'touch' || e.shiftKey || inSelectionBox(e)) && !t.closest('.group-title')) return;
    if (t.closest(`textarea, input:not([type=checkbox]), select, ${EDITABLE}`) || onScrollbar(e, t)) return;
    inertPress = true;
    e.stopPropagation();
    onNodeDown(e, n, true);
  }

  /** Whether a press is inside the box around a multi-card selection, which drags the selection (see onBackgroundDown). */
  function inSelectionBox(e: PointerEvent) {
    const box = selectionBox;
    if (!box) return false;
    const p = local(e);
    const w = toWorld(p.x, p.y);
    return w.x >= box.x && w.x <= box.x + box.w && w.y >= box.y && w.y <= box.y + box.h;
  }

  function onNodeDown(e: PointerEvent, n: CanvasNode, whole = false) {
    // A frame is held anywhere, like a card, until it's the one selected; then its open space
    // (below the title) is canvas again, for drawing a selection box over what's in it.
    const onTitle = !!(e.target as HTMLElement).closest('.group-title');
    const openSpace = isFrame(n) && !onTitle && (isLive(n.id) || e.pointerType === 'touch' || e.shiftKey || inSelectionBox(e));
    // The right button pans from here as from anywhere (see onBackgroundDown); a click opens the card's menu.
    if (e.button === 2) {
      rightCard = openSpace ? null : n.id;
      return;
    }
    if (e.button !== 0) return;
    // The kind label is a button the card can also be dragged by: a click on it opens its menu (onUp).
    const onKind = !!(e.target as HTMLElement).closest('.kind-swap');
    if (!whole && !onKind && (e.target as HTMLElement).closest('a, button, textarea, input')) return;
    e.stopPropagation();
    if (spaceDown || openSpace) {
      onBackgroundDown(e);
      return;
    }
    if (e.pointerType === 'touch') {
      touchPress = true;
      if (!picking) holdForMenu(e, n.id);
      // A finger moves around the canvas wherever it lands, or a small screen full of cards
      // couldn't be moved around at all. A tap selects a card; then it can be dragged.
      if (!selected.has(n.id)) {
        touchPan(e, { node: n.id, onKind });
        return;
      }
    }
    viewport.focus();
    selectedEdge = null;
    const additive = e.shiftKey || e.metaKey || e.ctrlKey || picking;
    const onText = !whole && !additive && isLive(n.id) && n.content.$type === NOTE && (e.target as Element).closest('.note-editor > *');
    const unpick = picking && selected.has(n.id);
    if (!selected.has(n.id)) board.selected = additive ? [...board.selected, n.id] : [n.id];
    const p = local(e);
    gesture = {
      kind: 'move',
      ids: dragGroup(board.selected),
      startX: p.x,
      startY: p.y,
      lastX: p.x,
      lastY: p.y,
      snapX: 0,
      snapY: 0,
      guides: [],
      near: [],
      moved: false,
      clickedId: n.id,
      additive,
      unpick,
      onKind,
      textAt: onText ? { x: e.clientX, y: e.clientY } : undefined,
    };
    viewport.setPointerCapture(e.pointerId);
  }

  /** Pan with a finger that came down on a card or connection, or select that if it turns out to be a tap. */
  function touchPan(e: PointerEvent, tap: Tap) {
    viewport.focus();
    stopFlight();
    const p = local(e);
    gesture = { kind: 'pan', startX: p.x, startY: p.y, viewX: view.x, viewY: view.y, moved: false, button: 0, touch: true, tap };
    viewport.setPointerCapture(e.pointerId);
  }

  /** A click (not a drag) on a highlight card scrolls its save's text, if that's on the canvas, to the passage. */
  function clickedHighlight(id: string) {
    const n = byId.get(id);
    if (!n || !isRef(n.content)) return;
    const r = resolved(n.content.uri);
    if (r.state === 'ok' && r.view.type === 'highlight') revealInPlace(r.view.note);
  }

  function onResizeDown(e: PointerEvent, n: CanvasNode) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = local(e);
    gesture = { kind: 'resize', id: n.id, startX: p.x, startY: p.y, w: n.w, h: n.h };
    const { id, w, h } = n;
    revert = () => updateNode(id, { w, h });
    viewport.setPointerCapture(e.pointerId);
  }

  function onConnectDown(e: PointerEvent, n: CanvasNode) {
    if (e.button !== 0) return;
    e.stopPropagation();
    viewport.focus();
    const p = local(e);
    gesture = { kind: 'connect', from: n.id, x: p.x, y: p.y, startX: p.x, startY: p.y, moved: false, sticky: false };
    viewport.setPointerCapture(e.pointerId);
  }

  /** Connect from `from` to whatever card is at the point, and select the new connection. */
  function finishConnect(from: string, at: { x: number; y: number }) {
    const target = nodeAt(at, from, true);
    if (target) connectCards(from, target);
  }

  function connectCards(from: string, target: CanvasNode) {
    // Joined already: that connection, rather than nothing seeming to happen.
    const edge = addEdge(from, target.id) ?? board.canvas?.edges.find((x) => x.from === from && x.to === target.id);
    // Select it, so its box (type and note) shows right away.
    if (edge) {
      selectedEdge = edge.id;
      board.selected = [];
    }
  }

  let swallowClick = false;
  /** When click-to-connect last ended, so the double-click it may be part of doesn't add a note. */
  let connectEndedAt = 0;
  /** When it was last started from the toolbar or the card's menu. */
  let connectBeganAt = 0;
  /** When a card's kind label was last clicked: a double-click on it is just two of those. */
  let kindClickedAt = 0;

  // Inside a PDF whose card goes (deleted, undone, another canvas opened): out, without flying anywhere.
  $effect(() => {
    if (pdfSpace.current && !byId.has(pdfSpace.current.nodeId)) void exitPdf(false);
  });

  // Connecting ends if its card goes: deleted, another canvas opened, or a PDF opened over it.
  $effect(() => {
    if (gesture?.kind === 'connect' && (!byId.has(gesture.from) || pdfSpace.current)) gesture = null;
  });

  // So does the menu of a card's kinds, handing the keys back.
  $effect(() => {
    if (!kindMenu.current || byId.has(kindMenu.current.id)) return;
    kindMenu.current = null;
    viewport?.focus({ preventScroll: true });
  });

  /**
   * While connecting by click, the next press anywhere ends it: on a card it
   * connects, elsewhere it cancels. (A tap that misses doesn't: there's a Cancel button.) It goes no further, so it doesn't also
   * select, drag or follow a link.
   */
  function onDownCapture(e: PointerEvent) {
    if (e.isPrimary) pinching = false;
    // Another finger, while the first is doing something: a pinch (see startPinch), not a press of its own.
    // So is one put back, or a third, once it has begun.
    if (e.pointerType === 'touch' && !e.isPrimary && (gesture || pinching)) {
      e.stopPropagation();
      return;
    }
    clearTimeout(holdTimer);
    revert = null;
    heldOpen = false;
    touchPress = false;
    // Stop a tidy-up's slide, so a drag follows the pointer at once.
    ui.tidying = false;
    swallowClick = false;
    inertPress = false;
    rightPan = false;
    rightCard = null;
    rightEdge = false;
    const g = gesture;
    if (g?.kind !== 'connect' || !g.sticky || (e.target as Element).closest('.connect-hint')) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.pointerType === 'touch') {
      // A finger may be moving around to find the card, so it's the tap that connects (onUp).
      touchPress = true;
      // The second of two quick taps on Connect, now that the toolbar has gone from under it.
      if (performance.now() - connectBeganAt < 300) swallowClick = true;
      else touchPan(e, { connectFrom: g.from, pressed: pressedNode(e) });
      return;
    }
    if (g.touch) {
      // A pencil or mouse, with the bar and its Cancel showing: it goes by the same rules as a tap.
      if (e.button !== 0) return;
      swallowClick = true;
      const p = local(e);
      const target = tapTarget(ordered, g.from, toWorld(p.x, p.y), pressedNode(e));
      if (!target) return;
      gesture = null;
      connectEndedAt = performance.now();
      connectCards(g.from, target);
      return;
    }
    gesture = null;
    connectEndedAt = performance.now();
    // Only the main button is followed by a click to swallow.
    if (e.button !== 0) return;
    swallowClick = true;
    const p = local(e);
    finishConnect(g.from, toWorld(p.x, p.y));
  }

  function keepsContextMenu(target: EventTarget | null) {
    return target instanceof Element && !!target.closest(`a, textarea, input, ${EDITABLE}`);
  }

  /**
   * A right press that pans keeps the browser's menu shut, wherever the
   * pointer is let go. (On a Mac the menu opens as the button goes down,
   * before we know it's a drag; on Windows it opens on release.) Elsewhere,
   * such as selected article text, the menu opens as usual.
   */
  function onContextMenu(e: MouseEvent) {
    if (rightPan || touchPress) e.preventDefault();
    rightPan = false;
  }

  function onClickCapture(e: MouseEvent) {
    // A keyboard click (detail 0) isn't part of the press.
    if (!swallowClick || e.detail === 0) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  }

  /**
   * Where a dragged card lands, for joining a frame: under the pointer. A frame
   * can be grabbed anywhere, so it lands by the middle of its title strip,
   * wherever it was held.
   */
  function dropPoint(clickedId: string | null, p: { x: number; y: number }) {
    if (!clickedId) return null;
    const n = byId.get(clickedId);
    if (n && isFrame(n)) return { x: n.x + n.w / 2, y: n.y + Math.min(n.h, GROUP_HEADER) / 2 };
    return toWorld(p.x, p.y);
  }

  /** Room left between a guide and the cards it joins, clear of their rings and round corners; less in a small gap. */
  const GUIDE_INSET = 16;
  const NO_SNAP: { dx: number; dy: number; guides: Guide[]; near: string[] } = { dx: 0, dy: 0, guides: [], near: [] };

  /**
   * Line the dragged cards up with the ones around where the pointer alone
   * would put them: cards on screen in the group they'd land in, or on the
   * open canvas. `dx`, `dy` is how far they are from there now.
   */
  function snapDrag(g: { ids: string[]; clickedId: string | null }, p: { x: number; y: number }, dx: number, dy: number) {
    const moving = new Set(g.ids);
    // Cards carried by a dragged group go along; only what leads the drag lines up.
    const lead = nodes.filter((n) => moving.has(n.id) && !(n.parent && moving.has(n.parent)));
    if (!lead.length) return NO_SNAP;
    const x = Math.min(...lead.map((n) => n.x));
    const y = Math.min(...lead.map((n) => n.y));
    const box = {
      x: x + dx,
      y: y + dy,
      w: Math.max(...lead.map((n) => n.x + n.w)) - x,
      h: Math.max(...lead.map((n) => n.y + n.h)) - y,
    };
    const held = g.clickedId ? byId.get(g.clickedId) : undefined;
    const home = landingFrame(lead, held, toWorld(p.x, p.y), { x: dx, y: dy }, nodes, moving);
    const from = toWorld(view.insetLeft, 0);
    const to = toWorld(view.width - view.insetRight, view.height);
    const around = nodes.filter(
      (n) => !moving.has(n.id) && n.parent === home && n.x < to.x && n.x + n.w > from.x && n.y < to.y && n.y + n.h > from.y,
    );
    const { near, ...snap } = align(box, around, SNAP_PX / view.zoom);
    return { ...snap, near: near.map((i) => around[i].id) };
  }

  function onMove(e: PointerEvent) {
    const g = gesture;
    if (!g) return;
    const p = local(e);
    // A menu that opened anyway can swallow the release; don't keep following the mouse.
    if (g.kind === 'pan' && g.button === 2 && !(e.buttons & 2)) {
      onUp(e);
      return;
    }
    if (g.kind === 'pan') {
      if (Math.abs(p.x - g.startX) + Math.abs(p.y - g.startY) > slop(e)) g.moved = true;
      if (g.touch && !g.moved) return;
      view.x = g.viewX + (p.x - g.startX);
      view.y = g.viewY + (p.y - g.startY);
    } else if (g.kind === 'move') {
      // A click that wobbles a pixel or two isn't a drag.
      if (!g.moved && Math.abs(p.x - g.startX) + Math.abs(p.y - g.startY) <= slop(e)) return;
      if (!g.moved) {
        const from = new Map(nodes.filter((n) => g.ids.includes(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
        revert = () => applyLayout(from);
      }
      g.moved = true;
      // From where the cards are, lined up or not, to where the pointer alone would put them.
      const dx = (p.x - g.lastX) / view.zoom - g.snapX;
      const dy = (p.y - g.lastY) / view.zoom - g.snapY;
      // Holding Ctrl or ⌘ places them freely.
      const snap = e.ctrlKey || e.metaKey ? NO_SNAP : snapDrag(g, p, dx, dy);
      if (dx + snap.dx || dy + snap.dy) moveNodes(g.ids, dx + snap.dx, dy + snap.dy);
      g.snapX = snap.dx;
      g.snapY = snap.dy;
      g.guides = snap.guides;
      g.near = snap.near;
      g.lastX = p.x;
      g.lastY = p.y;
      const at = dropPoint(g.clickedId, p);
      dropTargetIds = new Set([...dropTargets(g.ids, at).values()].filter((f) => !!f).map((f) => f!.id));
    } else if (g.kind === 'resize') {
      updateNode(g.id, {
        w: Math.max(80, g.w + (p.x - g.startX) / view.zoom),
        h: Math.max(50, g.h + (p.y - g.startY) / view.zoom),
      });
    } else if (g.kind === 'bend') {
      if (!g.moved && Math.abs(e.clientX - g.startX) + Math.abs(e.clientY - g.startY) <= Math.max(4, slop(e))) return;
      if (!g.moved) {
        viewport.setPointerCapture(e.pointerId);
        const { bend, bendAlong } = board.canvas?.edges.find((x) => x.id === g.id) ?? {};
        revert = () => updateEdge(g.id, { bend, bendAlong });
      }
      g.moved = true;
      bendDrag(g, e);
    } else if (g.kind === 'connect') {
      g.x = p.x;
      g.y = p.y;
      if (Math.abs(p.x - g.startX) + Math.abs(p.y - g.startY) > 3) g.moved = true;
    } else if (g.kind === 'marquee') {
      const w = toWorld(p.x, p.y);
      g.x1 = w.x;
      g.y1 = w.y;
    }
  }

  function onUp(e: PointerEvent) {
    clearTimeout(holdTimer);
    const g = gesture;
    // Connecting by click lasts past the release; the next press ends it.
    if (g?.kind === 'connect' && g.sticky) return;
    // A click on the dot, rather than a drag from it, starts connecting by click.
    if (g?.kind === 'connect' && !g.moved && e.type === 'pointerup') {
      g.sticky = true;
      g.touch = e.pointerType === 'touch';
      return;
    }
    gesture = null;
    dropTargetIds = new Set();
    if (!g) return;
    // A plain click clears the selection. A right-click leaves it be: on a card it opens the card's
    // menu, on empty canvas the insert menu (a right-drag pans instead).
    if (g.kind === 'pan' && !g.moved && g.button === 2) {
      if (e.type !== 'pointerup') return;
      if (rightCard) openMenu(rightCard, local(e));
      else if (g.insert && board.canvas && !pdfSpace.current) {
        menu = null;
        insertAt = toWorld(g.startX, g.startY);
      }
    } else if (g.kind === 'pan' && g.tap && 'connectFrom' in g.tap) {
      const from = g.tap.connectFrom;
      if (g.moved || e.type !== 'pointerup') return keepConnecting(from, local(e));
      swallowClick = true;
      const target = tapTarget(ordered, from, toWorld(g.startX, g.startY), g.tap.pressed);
      if (!target) return keepConnecting(from, local(e));
      connectEndedAt = performance.now();
      connectCards(from, target);
    } else if (g.kind === 'pan' && !g.moved && g.tap) {
      if (e.type !== 'pointerup') return;
      // Its toolbar can appear right under the finger; the click this tap ends with isn't for that.
      swallowClick = true;
      if ('edge' in g.tap) {
        if (picking) return;
        selectedEdge = g.tap.edge;
        board.selected = [];
      } else if ('node' in g.tap) {
        selectedEdge = null;
        if (picking) board.selected = [...board.selected, g.tap.node];
        else clickedCard(g.tap.node, e, g.tap.onKind, undefined, true);
      }
    } else if (g.kind === 'pan' && !g.moved) {
      // While picking cards, a tap that misses one doesn't lose the rest.
      if (picking) return;
      board.selected = [];
      if (g.insert && e.type === 'pointerup') {
        insertAt = toWorld(g.startX, g.startY);
        swallowClick = true;
      }
    }
    else if (g.kind === 'move' && g.moved) dropInto(g.ids, dropPoint(g.clickedId, { x: g.lastX, y: g.lastY }));
    else if (g.kind === 'move' && g.clickedId && picking) {
      if (g.unpick && e.type === 'pointerup') board.selected = board.selected.filter((id) => id !== g.clickedId);
    } else if (g.kind === 'move' && g.clickedId && g.additive === false) clickedCard(g.clickedId, e, g.onKind, g.textAt);
    else if (g.kind === 'connect') finishConnect(g.from, toWorld(g.x, g.y));
    else if (g.kind === 'marquee' && g.insert && e.type === 'pointerup' && (Math.abs(g.x1 - g.x0) + Math.abs(g.y1 - g.y0)) * view.zoom <= 3) {
      board.selected = [];
      insertAt = { x: g.x0, y: g.y0 };
    } else if (g.kind === 'marquee') {
      const x = Math.min(g.x0, g.x1);
      const y = Math.min(g.y0, g.y1);
      const w = Math.abs(g.x1 - g.x0);
      const h = Math.abs(g.y1 - g.y0);
      board.selected = nodes.filter((n) => n.x >= x && n.y >= y && n.x + n.w <= x + w && n.y + n.h <= y + h).map((n) => n.id);
    }
  }

  /**
   * A click or tap on a card, rather than a drag: it's the one selected, and what was clicked on it does its thing.
   * `selecting`: a finger's first tap, which only selects a PDF, or there'd be no way to get hold of one.
   */
  function clickedCard(id: string, e: PointerEvent, onKind?: boolean, textAt?: { x: number; y: number }, selecting = false) {
    board.selected = [id];
    if (onKind) {
      kindClickedAt = performance.now();
      if (e.type === 'pointerup') toggleKindMenu(id);
      return;
    }
    // A click on a PDF's pages goes into it, as into a canvas card.
    if (!selecting && pdfGrids.has(id) && e.type === 'pointerup') void enterPdf(id);
    if (textAt && e.type === 'pointerup') {
      ui.caretAt = { id, ...textAt };
      ui.editing = id;
    }
    clickedHighlight(id);
  }

  function onDoubleClick(e: MouseEvent) {
    // Two quick taps while picking are a card in and out again.
    if (picking || connectingFrom) return;
    if (performance.now() - connectEndedAt < 500) return;
    if (performance.now() - kindClickedAt < 500) return;
    // The second click of one on a card's name, which renames it instead.
    if (performance.now() - renamedAt < DOUBLE_PRESS_MS) return;
    const p = local(e);
    const w = toWorld(p.x, p.y);
    const hit = nodeAt(w);
    if (hit && hit.content.$type === GROUP && w.y - hit.y < GROUP_HEADER) {
      board.selected = [hit.id];
      ui.editing = hit.id;
      return;
    }
    // Inside a frame, below its title, a double-click writes a note there like on open canvas.
    if (hit && (!isFrame(hit) || w.y - hit.y < GROUP_HEADER)) {
      if (hit.content.$type === NOTE) ui.editing = hit.id;
      else if (hit.content.$type === CANVAS_REF) void enterCanvas(hit.content.rkey, hit.id).catch(cantOpen);
      else if (pdfGrids.has(hit.id)) void enterPdf(hit.id);
      return;
    }
    newNoteAt(w);
  }

  /** Open the card menu at `at`, for the selection if the card is in it, otherwise for the card alone. */
  function openMenu(id: string, at: { x: number; y: number }) {
    if (gesture?.kind === 'connect') gesture = null;
    picking = false;
    menuAt = at;
    if (!selected.has(id)) board.selected = [id];
    selectedEdge = null;
    editingEdge = null;
    menu = at;
  }

  /** Connect from a card by click, as a click on its dot does, starting from `at`. */
  function connectFrom(id: string, at: { x: number; y: number }) {
    connectBeganAt = performance.now();
    // Out of any note being written, whose keyboard would cover what to connect to.
    viewport.focus({ preventScroll: true });
    gesture = { kind: 'connect', from: id, x: at.x, y: at.y, startX: at.x, startY: at.y, moved: true, sticky: true, touch: coarsePointer() };
  }

  /** Go on connecting by touch, after a pan, a pinch or a tap that missed. */
  function keepConnecting(from: string, at: { x: number; y: number }) {
    gesture = { kind: 'connect', from, x: at.x, y: at.y, startX: at.x, startY: at.y, moved: true, sticky: true, touch: true };
  }

  /** The card whose element a press landed on. */
  const pressedNode = (e: PointerEvent) => (e.target as Element).closest<HTMLElement>('.node')?.dataset.id;

  function cantOpen(err: unknown) {
    ui.canvasError = `Couldn’t open it: ${err instanceof Error ? err.message : err}`;
  }

  function onKey(e: KeyboardEvent) {
    // Inside a PDF the cards are out of sight, so their keys (Delete, G, Enter…) wait until you're back out.
    if (ui.editing || editingEdge || pdfSpace.current) return;
    if (e.key === ' ' && e.target === viewport) {
      spaceDown = true;
      e.preventDefault();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedEdge) {
        removeEdge(selectedEdge);
        selectedEdge = null;
      } else if (board.selected.length) removeNodes(board.selected);
      e.preventDefault();
    } else if (e.key === 'Escape' && gesture?.kind === 'connect') {
      gesture = null;
      e.preventDefault();
    } else if (e.key === 'Escape') {
      // With nothing to let go of, Esc is left for the app (it closes the library).
      if (!board.selected.length && !selectedEdge && !linksFor) return;
      board.selected = [];
      selectedEdge = null;
      linksFor = null;
      e.preventDefault();
    } else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && board.selected.length) {
      // The keyboard's way to the card menu: by the selection's top-left corner.
      const first = byId.get(board.selected[0]);
      const box = selectionBox ?? (first && { x: first.x, y: first.y });
      if (box) {
        const x = Math.max(view.insetLeft, Math.min(box.x * view.zoom + view.x, view.width - view.insetRight)) + 12;
        const y = Math.max(0, Math.min(box.y * view.zoom + view.y, view.height)) + 12;
        openMenu(board.selected[0], { x, y });
        // Some browsers follow the key with a contextmenu event of their own; keep that shut.
        rightPan = true;
      }
      e.preventDefault();
    } else if (e.key === 'Enter' && board.selected.length === 1) {
      const n = byId.get(board.selected[0]);
      if (n?.content.$type === NOTE || n?.content.$type === GROUP) {
        ui.editing = n.id;
        e.preventDefault();
      } else if (n?.content.$type === CANVAS_REF) {
        void enterCanvas(n.content.rkey, n.id).catch(cantOpen);
        e.preventDefault();
      } else if (n && pdfGrids.has(n.id)) {
        void enterPdf(n.id);
        e.preventDefault();
      }
    } else if ((e.key === 'g' || e.key === 'G') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && board.selected.length) {
      makeGroup();
      e.preventDefault();
    } else if ((e.key === 't' || e.key === 'T') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && tidyable) {
      tidySelection();
      e.preventDefault();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'a') {
      board.selected = nodes.map((n) => n.id);
      e.preventDefault();
    }
  }

  /**
   * Pasting a link or at:// address while nothing else takes the text puts it
   * on the canvas, as the record it is or as a link card.
   */
  function onPaste(e: ClipboardEvent) {
    const t = e.target as HTMLElement | null;
    if (!board.canvas || pdfSpace.current || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))) return;
    const text = e.clipboardData?.getData('text/plain')?.trim() ?? '';
    if (!isLinkLike(text)) return;
    e.preventDefault();
    addLink(text).catch(() => {});
  }

  /** A link dragged in from another tab or app: the first address in its uri-list, or link-like plain text. */
  function droppedLink(dt: DataTransfer): string | null {
    const list = dt.getData('text/uri-list').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (list && isLinkLike(list)) return list;
    const text = dt.getData('text/plain').trim();
    return isLinkLike(text) ? text : null;
  }

  /** A text field's own drop (a link dragged into a note) is left to the field. */
  const intoTextField = (e: Event) => !!(e.target as Element | null)?.closest?.(`textarea, input, ${EDITABLE}`);

  /**
   * Whether a drag carries something to drop here: a library item, or a link
   * from outside. A drag that started on the canvas (a card's title link)
   * isn't a new link, or dropping it back would copy the card.
   */
  function accepts(e: DragEvent): boolean {
    const types = e.dataTransfer?.types ?? [];
    if (types.includes(DRAG_TYPE) || types.includes(SEMBLE_DRAG) || types.includes(BACKLINK_DRAG) || types.includes(EMBED_DRAG)) return true;
    if (dragFromCanvas || intoTextField(e)) return false;
    return types.includes('text/uri-list') || types.includes('text/plain');
  }

  let dragFromCanvas = false;

  function onDragOver(e: DragEvent) {
    if (e.dataTransfer && !pdfSpace.current && accepts(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      dropHover = true;
    }
  }

  function onDrop(e: DragEvent) {
    dropHover = false;
    if (pdfSpace.current || !accepts(e)) return;
    // Accepted on dragover, so the browser's own drop (opening a dropped file: or data: link) must not run.
    e.preventDefault();
    const fromSemble = e.dataTransfer?.getData(SEMBLE_DRAG);
    if (fromSemble) {
      let dropped: { cardId?: string; connection?: PageConnection } | null = null;
      try {
        dropped = JSON.parse(fromSemble);
      } catch {
        return;
      }
      if (typeof dropped?.cardId !== 'string' || typeof dropped.connection?.other?.url !== 'string') return;
      const p = local(e);
      const w = toWorld(p.x, p.y);
      void placeConnection(dropped.cardId, dropped.connection, { x: w.x - 40, y: w.y - 20 });
      return;
    }
    const fromBacklinks = e.dataTransfer?.getData(BACKLINK_DRAG);
    if (fromBacklinks) {
      let dropped: { cardId?: string; backlink?: Backlink } | null = null;
      try {
        dropped = JSON.parse(fromBacklinks);
      } catch {
        return;
      }
      if (typeof dropped?.cardId !== 'string' || typeof dropped.backlink?.uri !== 'string') return;
      const p = local(e);
      const w = toWorld(p.x, p.y);
      placeBacklink(dropped.cardId, dropped.backlink, { x: w.x - 40, y: w.y - 20 });
      return;
    }
    const fromCard = e.dataTransfer?.getData(EMBED_DRAG);
    if (fromCard) {
      let dropped: EmbedDrag;
      try {
        dropped = JSON.parse(fromCard);
      } catch {
        return;
      }
      const card = byId.get(dropped.cardId);
      const p = local(e);
      const w = toWorld(p.x, p.y);
      // Let go over its own card: it never left.
      if (card && w.x >= card.x && w.x <= card.x + card.w && w.y >= card.y && w.y <= card.y + card.h) return;
      // From a canvas in another window, there's no card here to join it to.
      addLink(dropped.link, { x: w.x - 40, y: w.y - 20 }, { from: card?.id, fallback: dropped.fallback }).catch(() => {});
      return;
    }
    const raw = e.dataTransfer?.getData(DRAG_TYPE);
    if (!raw) {
      const link = e.dataTransfer && droppedLink(e.dataTransfer);
      if (!link) return;
      const p = local(e);
      const w = toWorld(p.x, p.y);
      addLink(link, { x: w.x - 40, y: w.y - 20 }).catch(() => {});
      return;
    }
    const p = local(e);
    const w = toWorld(p.x, p.y);
    const ids = insertPayload(JSON.parse(raw) as Payload, { x: w.x - 40, y: w.y - 20 }, { exact: true });
    // Dropped into a group: it joins.
    const host = ids.length ? frameAtPoint(w, new Set(ids)) : undefined;
    if (host) updateNode(ids[0], { parent: host.id });
    board.selected = ids.slice(0, 1);
  }

  // The selection box: around everything selected, kept after the drag that drew it.
  const selectionBox = $derived.by(() => {
    if (board.selected.length < 2) return null;
    const sel = board.selected.map((id) => byId.get(id)).filter((n): n is CanvasNode => !!n);
    if (sel.length < 2) return null;
    const pad = 12;
    const x = Math.min(...sel.map((n) => n.x)) - pad;
    const y = Math.min(...sel.map((n) => n.y)) - pad;
    return {
      x,
      y,
      w: Math.max(...sel.map((n) => n.x + n.w)) + pad - x,
      h: Math.max(...sel.map((n) => n.y + n.h)) + pad - y,
    };
  });

  /** Ungroup: the group goes, what was on it stays. */
  function ungroup(id: string) {
    removeNodes([id]);
  }

  // Suggested custom labels: the ones already used on this canvas.
  const labelChoices = $derived(
    [...new Set((board.canvas?.edges ?? []).map((e) => e.label?.trim()).filter((l): l is string => !!l))].slice(0, 10),
  );

  /** Keep the connection panel on screen and clear of the side panels, centred under the line's middle where it fits. */
  /** Where the selected connection's box goes: its line's middle, kept clear of panels and bars. */
  function inlineLeft(x: number) {
    const lo = view.insetLeft + 150;
    const hi = view.width - view.insetRight - 150;
    // Too narrow to fit: the middle of what's visible.
    if (lo > hi) return (view.insetLeft + view.width - view.insetRight) / 2;
    return Math.max(lo, Math.min(x, hi));
  }
  function inlineTop(y: number) {
    return Math.max(100, Math.min(y, view.height - 110));
  }

  /** Write a connection's own label, unless what it says is someone else's (or yours, but not to be written from here yet). */
  function editLabel(edge: CanvasEdge) {
    if (!wordsLocked(edge)) editingEdge = edge.id;
  }

  // Whose connection the selected one is, by name.
  $effect(() => {
    const by = board.canvas?.edges.find((x) => x.id === selectedEdge)?.sembleBy;
    if (by) ensureProfiles([by]);
  });

  function setType(id: string, value: string | undefined) {
    updateEdge(id, { connectionType: value });
    syncEdge(id, 'type');
  }

  // Back from being asked for permission to write to Semble: finish the share that started it.
  $effect(() => {
    if (auth.current.status === 'signedIn' && auth.current.semble && board.rkey) resumePendingShare();
  });

  function selectEdge(e: PointerEvent, id: string) {
    // Panning and other buttons go through to the canvas, as anywhere else.
    if (e.button === 2) rightEdge = true;
    if (spaceDown || e.button !== 0) return;
    e.stopPropagation();
    viewport.focus();
    selectedEdge = id;
    board.selected = [];
  }

  function edgePath(edge: CanvasEdge) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) return null;
    const bend = edge.bend || edge.bendAlong ? { across: edge.bend ?? 0, along: edge.bendAlong ?? 0 } : undefined;
    return route(a, b, { straight: edge.shape === 'straight', bend });
  }

  /**
   * A press on a line (or its label) selects it; dragging a curved one pulls
   * its middle along with the pointer. Selected or not, as the selected one's
   * box covers its middle.
   */
  function onEdgeDown(e: PointerEvent, edge: CanvasEdge) {
    // As on a card, a finger pans until a tap has selected the connection.
    if (e.pointerType === 'touch' && selectedEdge !== edge.id) {
      e.stopPropagation();
      touchPress = true;
      touchPan(e, { edge: edge.id });
      return;
    }
    selectEdge(e, edge.id);
    if (spaceDown || e.button !== 0) return;
    const r = edgePath(edge);
    if (!r?.curved) return;
    // The pointer is captured only once it drags (onMove), so a double press still reaches the line.
    gesture = { kind: 'bend', id: edge.id, startX: e.clientX, startY: e.clientY, from: r.mid, moved: false };
  }

  function bendDrag(g: { id: string; startX: number; startY: number; from: { x: number; y: number } }, e: PointerEvent) {
    const edge = board.canvas?.edges.find((x) => x.id === g.id);
    const a = edge && byId.get(edge.from);
    const b = edge && byId.get(edge.to);
    if (!edge || !a || !b) return;
    const to = { x: g.from.x + (e.clientX - g.startX) / view.zoom, y: g.from.y + (e.clientY - g.startY) / view.zoom };
    // Close to where an unbent line would be: snap back to it.
    const plain = route(a, b).mid;
    if (Math.hypot(to.x - plain.x, to.y - plain.y) < 8 / view.zoom) {
      updateEdge(g.id, { bend: undefined, bendAlong: undefined });
      return;
    }
    const clamp = (v: number) => Math.round(Math.max(-BEND_MAX, Math.min(v, BEND_MAX)));
    const bend = bendTo(a, b, to);
    updateEdge(g.id, { bend: clamp(bend.across), bendAlong: clamp(bend.along) });
  }

  const single = $derived(board.selected.length === 1 ? byId.get(board.selected[0]) : undefined);
  const tidyable = $derived(board.selected.length > 0 && canTidy());
  /** How many backlinks a card has, once its panel has been opened (selecting or hovering a card sends nothing out). */
  function linksCount(n: CanvasNode, subj: { key: string; self: string[] }): string | undefined {
    const key = subj.key;
    if (!linksAsked.has(key)) return undefined;
    const url = nodeUrl(n);
    const s = url ? pageConnections(url) : undefined;
    const b = knownBacklinks(key);
    const total = yourSaves(url, subj.self).length + (s?.state === 'ok' ? s.connections.length : 0) + (b?.state === 'ok' ? b.items.filter((x) => peekResolved(x.uri)?.state !== 'error').length : 0);
    if (!total) return undefined;
    const more = (s?.state === 'ok' && s.truncated) || (b?.state === 'ok' && b.more.length > 0);
    return `${total}${more ? '+' : ''}`;
  }
  const linksNode = $derived(linksFor ? byId.get(linksFor) : undefined);
  const linksSubjects = $derived(linksNode ? nodeSubjects(linksNode) : null);
  $effect(() => {
    if (linksSubjects) linksAsked.add(linksSubjects.key);
  });
  // Another canvas: the panel was about a card on the last one, and the insert menu about a spot on it.
  $effect(() => {
    void board.rkey;
    linksFor = null;
    insertAt = null;
    kindMenu.current = null;
  });
  // A canvas card's name sits above it, so its toolbar goes above that.
  const nameAbove = $derived(single?.content.$type === CANVAS_REF && !!canvasTitle(single.content.rkey));
  /** The size of the toolbar showing (the selected card's or the selection's), to keep it on screen. */
  let barW = $state(0);
  let barH = $state(40);
  /** Kept on screen while any of what it's for (from `from` to `to`) is, and off with it. */
  function barLeft(x: number, from: number, to: number) {
    const lo = view.insetLeft + 8;
    const hi = view.width - view.insetRight - 8;
    return to < lo || from > hi ? x : Math.max(lo, Math.min(x, hi - barW));
  }
  const toolbarPos = $derived(
    single ? { x: barLeft(single.x * view.zoom + view.x, single.x * view.zoom + view.x, (single.x + single.w) * view.zoom + view.x), y: single.y * view.zoom + view.y - barH - 14 - (nameAbove ? 26 * view.zoom : 0) } : null,
  );
  /**
   * What undoes the zoom, so handles and lines stay big enough for a finger
   * when zoomed out; only so far, or they'd cover the cards.
   */
  const unzoom = $derived(Math.min(3, 1 / view.zoom));
</script>

<svelte:window
  onpaste={onPaste}
  onblur={() => (spaceDown = false)}
  onkeyup={(e) => {
    if (e.key === ' ') spaceDown = false;
  }}
/>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="viewport"
  style:--inset="{view.insetLeft}px"
  class:panning={gesture?.kind === 'pan'}
  class:space={spaceDown}
  class:drop={dropHover}
  class:tidying={ui.tidying}
  bind:this={viewport}
  tabindex="0"
  role="application"
  aria-label="Canvas"
  class:connecting={gesture?.kind === 'connect'}
  class:diving={view.diving}
  {@attach followPinch}
  onpointerdowncapture={onDownCapture}
  onmousedown={(e) => {
    // The mouse events a tap ends with would take focus from the menu the tap just opened, closing it.
    if (insertAt && !(e.target as Element).closest('.insert-menu')) e.preventDefault();
  }}
  ontouchend={(e) => {
    if (heldOpen && e.cancelable) e.preventDefault();
    heldOpen = false;
  }}
  onclickcapture={onClickCapture}
  onpointerdown={onBackgroundDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  oncontextmenu={onContextMenu}
  ondblclick={onDoubleClick}
  onkeydown={onKey}
  onfocusout={(e) => {
    spaceDown = false;
    // Going off to the library, top bar or a note's text ends click-to-connect, so Esc is never needed from there.
    // Not by touch: a tap on a button can drop focus without it going anywhere, and there's a Cancel button.
    if (gesture?.kind === 'connect' && gesture.sticky && !gesture.touch && !viewport.contains(e.relatedTarget as Node | null)) gesture = null;
  }}
  ondragstart={() => (dragFromCanvas = true)}
  ondragend={() => (dragFromCanvas = false)}
  ondragover={onDragOver}
  ondragleave={() => (dropHover = false)}
  ondrop={onDrop}
>
  <div class="world" bind:this={world} style:transform="translate({view.x}px, {view.y}px) scale({view.zoom})">
    <svg class="edges" width="1" height="1" style:--unzoom={unzoom}>
      <defs>
        <!-- A small rounded arrowhead per colour (a marker can't take the colour of the line using it everywhere yet). Its tip runs 2 units past the line, into the end gap, so the line's square end hides inside it. -->
        {#each [['', 'var(--edge)'], ['-selected', 'var(--ink-soft)'], ...CONNECTION_TYPES.map((t) => [`-${t.value}`, t.color])] as [suffix, c] (suffix)}
          <marker id="arrow{suffix}" viewBox="0 0 8 8" refX="5" refY="4" markerUnits="userSpaceOnUse" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 1 1 L 7 4 L 1 7 z" style:fill={c} style:stroke={c} stroke-width="1.2" stroke-linejoin="round" />
          </marker>
        {/each}
      </defs>
      {#each board.canvas?.edges ?? [] as edge (edge.id)}
        {@const path = edgePath(edge)}
        {#if path}
          {@const bending = gesture?.kind === 'bend' && gesture.moved && gesture.id === edge.id}
          <g class="edge" class:selected={selectedEdge === edge.id} class:typed={!!edgeColor(edge)} class:bendable={path.curved} style:color={edgeColor(edge)}>
            <path
              class="hit"
              d={path.d}
              role="button"
              tabindex="-1"
              aria-label="Connection"
              onpointerdown={(e) => onEdgeDown(e, edge)}
              ondblclick={(e) => {
                e.stopPropagation();
                editLabel(edge);
              }}
            />
            <path class="line" d={path.d} marker-end={isDirected(edge) ? `url(#arrow${edgeColor(edge) ? `-${edge.connectionType}` : selectedEdge === edge.id ? '-selected' : ''})` : undefined} />
            {#if path.curved && (selectedEdge !== edge.id || bending)}
              <!-- A grip on the middle, shown on hover: drag it to bend the line. -->
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <circle class="grip" class:active={bending} cx={path.mid.x} cy={path.mid.y} r={5 / view.zoom} onpointerdown={(e) => onEdgeDown(e, edge)} />
            {/if}
          </g>
        {/if}
      {/each}
      {#if gesture?.kind === 'connect' && !gesture.touch}
        {@const from = byId.get(gesture.from)}
        {#if from}
          {@const end = toWorld(gesture.x, gesture.y)}
          {@const p1 = endToward(from, end)}
          <line class="pending" x1={p1.x} y1={p1.y} x2={end.x} y2={end.y} />
        {/if}
      {/if}
    </svg>

    <!-- What each connection says: its type or label, and its note. -->
    {#each board.canvas?.edges ?? [] as edge (edge.id)}
      {@const path = edgePath(edge)}
      {@const text = edgeText(edge)}
      {#if path && (text || edge.note) && editingEdge !== edge.id && !(selectedEdge === edge.id && !gesture)}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="edge-tag"
          class:selected={selectedEdge === edge.id}
          style:left="{path.mid.x}px"
          style:top="{path.mid.y}px"
          style:--c={edgeColor(edge) ?? 'var(--edge)'}
          onpointerdown={(e) => onEdgeDown(e, edge)}
          ondblclick={(e) => {
            e.stopPropagation();
            editLabel(edge);
          }}
        >
          {#if text}<span class="tag-name" title={text}><span class="dot"></span><span class="tag-text">{text}</span></span>{/if}
          {#if edge.note}
            <!-- Its Markdown, built as plain DOM, never parsed as HTML, as in note cards. -->
            <div class="tag-note md" {@attach (el) => el.replaceChildren(renderBlocks(fromMarkdown(edge.note ?? '', { note: true })))}></div>
          {/if}
        </div>
      {/if}
    {/each}

    {#if selectionBox}
      <div
        class="selection-box"
        class:moving={gesture?.kind === 'move'}
        style:left="{selectionBox.x}px"
        style:top="{selectionBox.y}px"
        style:width="{selectionBox.w}px"
        style:height="{selectionBox.h}px"
      ></div>
    {/if}

    {#each ordered as n (n.id)}
      {@const frame = isFrame(n)}
      <div
        class="node color-{n.color ?? 'none'}"
        data-id={n.id}
        class:frame
        class:note={n.content.$type === NOTE}
        class:selected={selected.has(n.id)}
        class:live={isLive(n.id)}
        class:aligned={gesture?.kind === 'move' && gesture.near.includes(n.id)}
        class:drop-target={dropTargetIds.has(n.id)}
        class:connect-target={connectTarget === n.id}
        class:connect-source={connectingFrom === n.id || (gesture?.kind === 'connect' && gesture.from === n.id)}
        style:left="{n.x}px"
        style:top="{n.y}px"
        style:width="{n.w}px"
        style:height="{n.h}px"
        style:--unzoom={selected.has(n.id) ? unzoom : undefined}
        role="group"
        onpointerdown={(e) => onNodeDown(e, n)}
      >
        <div
          class="body"
          role="presentation"
          onpointerdowncapture={(e) => onBodyDownCapture(e, n)}
          onmousedowncapture={(e) => inertPress && e.preventDefault()}
          onclickcapture={(e) => {
            // A keyboard click (detail 0) on a focused link isn't part of the press.
            if (!inertPress || e.detail === 0) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          ondragstartcapture={(e) => inertPress && e.preventDefault()}
        ><NodeBody node={n} bind:editing={() => ui.editing === n.id, (v) => (ui.editing = v ? n.id : null)} /></div>
        {#if n.content.$type === CANVAS_REF}
          {@const cardKey = n.content.rkey}
          {@const title = canvasTitle(cardKey)}
          {#if title && renaming === n.id}
            <input
              class="canvas-title editing"
              value={title}
              maxlength="64"
              aria-label="Canvas name"
              {@attach focusAfterPress}
              onpointerdown={(e) => e.stopPropagation()}
              ondblclick={(e) => e.stopPropagation()}
              onkeydown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') e.currentTarget.blur();
                else if (e.key === 'Escape') renaming = null;
              }}
              onblur={(e) => renaming === n.id && commitRename(cardKey, e.currentTarget.value)}
            />
          {:else if title}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="canvas-title" title="{title} (double-click to rename)" onpointerdown={(e) => onTitleDown(e, n)}>
              {title}
            </div>
          {/if}
        {/if}
        <div
          class="handle connect"
          title="Click or drag to connect"
          role="presentation"
          onpointerdown={(e) => onConnectDown(e, n)}
        ></div>
        <div class="handle resize" role="presentation" onpointerdown={(e) => onResizeDown(e, n)}></div>
        {#if !frame}
          {@const subj = nodeSubjects(n)}
          {#if subj}
            {@const count = linksCount(n, subj)}
            <button
              class="handle backlinks"
              class:on={linksFor === n.id}
              class:counted={!!count}
              title="Backlinks: what links here, by you and others"
              aria-label="Backlinks"
              aria-pressed={linksFor === n.id}
              onpointerdown={(e) => e.stopPropagation()}
              ondblclick={(e) => e.stopPropagation()}
              onclick={() => (linksFor = linksFor === n.id ? null : n.id)}><Icon name="backlinks" size={11} />{#if count}<span>{count}</span>{/if}</button
            >
          {/if}
        {/if}
        {#if !frame}<AttachedNotes node={n} /><ArticleComments node={n} />{/if}
      </div>
    {/each}

    {#if gesture?.kind === 'move'}
      {#each gesture.guides as l (`${l.axis} ${l.side} ${l.at}`)}
        {@const gap = l.to - l.from}
        {@const inset = Math.min(GUIDE_INSET, gap / 3)}
        <div
          class="guide {l.axis}"
          style:left="{l.axis === 'x' ? l.at : l.from + inset}px"
          style:top="{l.axis === 'x' ? l.from + inset : l.at}px"
          style:--length="{gap - inset * 2}px"
          style:--thick="{1.5 / view.zoom}px"
        ></div>
      {/each}
    {/if}

    {#if gesture?.kind === 'marquee'}
      <div
        class="marquee"
        style:left="{Math.min(gesture.x0, gesture.x1)}px"
        style:top="{Math.min(gesture.y0, gesture.y1)}px"
        style:width="{Math.abs(gesture.x1 - gesture.x0)}px"
        style:height="{Math.abs(gesture.y1 - gesture.y0)}px"
      ></div>
    {/if}
  </div>

  {#if connectingFrom && (gesture?.kind !== 'connect' || gesture.touch)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="connect-hint bar" onpointerdown={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>
      <span role="status">Tap the card to connect to</span>
      <button class="icon-btn small" onclick={() => (gesture = null)}>Cancel</button>
    </div>
  {:else if connectingFrom}
    <div class="connect-hint" role="status">Click a card to connect · Esc to cancel</div>
  {/if}
  {#if picking}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="connect-hint bar picking" onpointerdown={(e) => e.stopPropagation()}>
      <span role="status">Tap cards to select them</span>
      <button class="icon-btn small primary" onclick={() => (picking = false)}>Done</button>
    </div>
  {/if}

  {#if editingEdge}
    {@const edge = board.canvas?.edges.find((x) => x.id === editingEdge)}
    {@const path = edge ? edgePath(edge) : null}
    {#if edge && path}
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="edge-label"
        style:left="{inlineLeft(path.mid.x * view.zoom + view.x)}px"
        style:top="{inlineTop(path.mid.y * view.zoom + view.y)}px"
        value={edge.label ?? ''}
        placeholder="Label"
        maxlength="64"
        list="edge-labels"
        autofocus
        onpointerdown={(e) => e.stopPropagation()}
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' || e.key === 'Escape') editingEdge = null;
        }}
        oninput={(e) => updateEdge(edge.id, { label: e.currentTarget.value })}
        onblur={() => (editingEdge = null)}
      />
      <datalist id="edge-labels">
        {#each labelChoices as l}<option value={l}></option>{/each}
      </datalist>
    {/if}
  {/if}

  {#if selectedEdge && !editingEdge && !gesture}
    {@const edge = board.canvas?.edges.find((x) => x.id === selectedEdge)}
    {@const path = edge ? edgePath(edge) : null}
    {#if edge && path}
      {@const ends = sembleEnds(edge)}
      {@const share = shareState.get(edge.id)}
      {@const locked = wordsLocked(edge)}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="edge-inline"
        style:left="{inlineLeft(path.mid.x * view.zoom + view.x)}px"
        style:top="{inlineTop(path.mid.y * view.zoom + view.y)}px"
        role="toolbar"
        tabindex="-1"
        aria-label="Connection"
        onpointerdown={(e) => {
          e.stopPropagation();
          if (!(e.target as Element).closest('.vis-confirm, .corner.vis')) confirmVis = null;
        }}
        onkeydown={(e) => {
          // Backspace on the box's buttons mustn't delete the connection from under them; other shortcuts still work.
          if (e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Escape') e.stopPropagation();
          if (e.key === 'Escape') {
            if (confirmVis) confirmVis = null;
            else {
              selectedEdge = null;
              viewport.focus();
            }
          }
        }}
        ondblclick={(e) => {
          e.stopPropagation();
          // As on an unselected box: a double press on the type writes your own label.
          if ((e.target as Element).closest('.trigger')) editLabel(edge);
        }}
      >
        <div class="edge-box" style:--c={edgeColor(edge) ?? 'var(--edge)'}>
          {#key edge.id}
            <ConnectionTypePicker
              value={edge.connectionType}
              label={edge.label}
              onpick={(v) => setType(edge.id, v)}
              onlabel={() => (editingEdge = edge.id)}
              locked={!!locked}
            />
          {/key}
          {#if !locked || edge.note}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="box-note"
            class:locked={!!locked}
            onpointerdown={(e) => {
              if (locked || edgeNoteEditing || e.button !== 0 || (e.target as Element).closest('a[href], .mention')) return;
              edgeNoteCaret = { x: e.clientX, y: e.clientY };
              edgeNoteEditing = true;
            }}
          >
            {#key edge.id}
              <NoteEditor
                text={edge.note ?? ''}
                editing={edgeNoteEditing && !locked}
                placeholder="Add a note"
                label="Note: why are these connected?"
                maxLength={EDGE_NOTE_MAX}
                caretAt={() => {
                  const at = edgeNoteCaret;
                  edgeNoteCaret = null;
                  return at;
                }}
                onchange={(text) => {
                  updateEdge(edge.id, { note: text });
                  syncEdge(edge.id, 'note');
                }}
                onkeydown={(e) => {
                  if (e.key === 'Escape') edgeNoteEscaped = true;
                  return false;
                }}
                onblur={() => {
                  edgeNoteEditing = false;
                  // Finished with Escape: keys go back to the canvas (a second Escape deselects).
                  if (edgeNoteEscaped) viewport.focus();
                  edgeNoteEscaped = false;
                }}
              />
            {/key}
          </div>
          {/if}
          {#if edge.sembleBy}
            {@const by = people.profiles[edge.sembleBy]}
            <span class="box-by">{locked === 'theirs' ? (by ? `By @${by.handle}` : 'By someone else') : 'Yours'} on Semble</span>
          {/if}
          {#if locked}
            <span
              class="corner vis public marker"
              role="img"
              title={locked === 'theirs' ? 'Public on Semble. Only its author can change it.' : 'Public on Semble'}
              aria-label="Public on Semble"><Icon name="globe" size={13} /></span
            >
          {:else if edge.semble || edge.sembleBy}
            <button
              class="corner vis public"
              disabled={share?.state === 'busy'}
              title="Public on Semble. Click to make it private."
              aria-label="Public on Semble"
              onclick={() => (confirmVis = confirmVis ? null : { id: edge.id, publish: false })}><Icon name="globe" size={13} /></button
            >
          {:else}
            <button
              class="corner vis"
              disabled={!ends || share?.state === 'busy' || auth.current.status !== 'signedIn'}
              title={ends ? 'Private to this canvas. Click to publish it on Semble.' : 'Private. Semble can link web pages, Bluesky posts and Semble cards, not notes or highlights.'}
              aria-label="Private"
              onclick={() => (confirmVis = confirmVis ? null : { id: edge.id, publish: true })}><Icon name="lock" size={13} /></button
            >
          {/if}
          <button
            class="corner shape"
            onclick={() => updateEdge(edge.id, edge.shape === 'straight' ? { shape: undefined } : { shape: 'straight', bend: undefined, bendAlong: undefined })}
            title={edge.shape === 'straight' ? 'Straight line. Click to curve it.' : 'Curved line (drag it to bend). Click to straighten it.'}
            aria-label={edge.shape === 'straight' ? 'Make curved' : 'Make straight'}><Icon name={edge.shape === 'straight' ? 'straight' : 'curve'} size={13} /></button
          >
          <button
            class="corner trash"
            onclick={() => {
              removeEdge(edge.id);
              selectedEdge = null;
            }}
            title={edge.sembleBy ? 'Remove from this canvas (it stays on Semble)' : edge.semble ? 'Remove connection (also from Semble)' : 'Remove connection'}
            aria-label="Remove connection"><Icon name="trash" size={13} /></button
          >
          {#if confirmVis?.id === edge.id}
            <div class="vis-confirm" role="dialog" aria-label={confirmVis.publish ? 'Publish' : 'Make private'}>
              {#if !confirmVis.publish}
                <p>Take this connection off Semble? It stays on this canvas.</p>
                <div class="row">
                  <button class="icon-btn small" onclick={() => (confirmVis = null)}>Cancel</button>
                  <button class="icon-btn small primary" disabled={!(edge.semble || edge.sembleBy) || share?.state === 'busy'} onclick={() => { confirmVis = null; unshareEdge(edge.id); }}><Icon name="lock" size={13} /> Make private</button>
                </div>
              {:else}
                <p>Publish this connection on Semble? Anyone will be able to see it.</p>
                <div class="row">
                  <button class="icon-btn small" onclick={() => (confirmVis = null)}>Cancel</button>
                  <button class="icon-btn small primary" disabled={!!edge.semble || !ends || share?.state === 'busy' || auth.current.status !== 'signedIn'} onclick={() => { confirmVis = null; shareEdge(edge.id); }}><Icon name="globe" size={13} /> Publish</button>
                </div>
              {/if}
            </div>
          {/if}
        </div>
        {#if locked === 'grant'}
          <button class="inline-status ask" title="Asks for permission to change your Semble connections, then brings you back here" onclick={() => askToEdit(edge.id)}>Allow editing…</button>
        {/if}
        {#if share?.state === 'busy'}<span class="inline-status">Updating Semble…</span>{/if}
        {#if share?.state === 'error'}<span class="inline-status share-error" title={share.message}><Icon name="alert" size={13} /> {edge.sembleBy ? 'Not saved to Semble' : "Couldn't reach Semble"}</span>{/if}
      </div>
    {/if}
  {/if}

  {#if single && toolbarPos && !gesture && !menu && !picking}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div class="toolbar island" bind:offsetWidth={barW} bind:offsetHeight={barH} style:left="{toolbarPos.x}px" style:top="{Math.max(64, toolbarPos.y)}px" role="toolbar" tabindex="-1" onpointerdown={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>
      <ColorPicker value={single.color} onpick={(c) => updateNode(single.id, { color: c })} />
      <span class="sep"></span>
      {#if presetKind(single)}
        <PresetPicker cards={[single]} />
        <span class="sep"></span>
      {/if}
      {#if single.content.$type === GROUP}
        <button class="icon-btn" onclick={() => (ui.editing = single.id)} title="Rename (Enter)" aria-label="Rename group"><Icon name="note" size={16} /></button>
        {#if tidyable}
          <button class="icon-btn" onclick={tidySelection} title="Tidy up what's inside (T)" aria-label="Tidy up"><Icon name="tidy" size={16} /></button>
        {/if}
        <button class="icon-btn" onclick={() => ungroup(single.id)} title="Ungroup (keeps what's inside)" aria-label="Ungroup"><Icon name="ungroup" size={16} /></button>
        <button class="icon-btn" onclick={makeCanvas} title="Make this group a canvas of its own, with a card for it here" aria-label="Make into a canvas"><Icon name="canvas" size={16} /></button>
      {:else}
        <button class="icon-btn fine-only" onclick={makeGroup} title="Group (G)" aria-label="Group"><Icon name="group" size={16} /></button>
        {#if tidyable}
          <button class="icon-btn" onclick={tidySelection} title="Tidy up what's inside (T)" aria-label="Tidy up"><Icon name="tidy" size={16} /></button>
        {/if}
        <button class="icon-btn fine-only" onclick={() => bringToFront(single.id)} title="Bring to front" aria-label="Bring to front"><Icon name="front" size={16} /></button>
        <button class="icon-btn fine-only" onclick={() => sendToBack(single.id)} title="Send to back" aria-label="Send to back"><Icon name="back" size={16} /></button>
        <button class="icon-btn danger" onclick={() => removeNodes([single.id])} title="Remove from canvas" aria-label="Remove from canvas"><Icon name="trash" size={16} /></button>
      {/if}
      <button class="icon-btn touch-only" onclick={() => connectFrom(single.id, toolbarPos)} aria-label="Connect to another card"><Icon name="connect" size={18} /> Connect</button>
      <!-- What a right-click gives; a held finger does too, but nothing says so. -->
      <button class="icon-btn touch-only" onclick={() => openMenu(single.id, { x: toolbarPos.x, y: Math.max(64, toolbarPos.y) })} aria-label="More" aria-haspopup="menu"><Icon name="more" size={16} /></button>
    </div>
  {/if}

  {#if selectionBox && !gesture && !menu}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
      class="toolbar island selection-bar"
      bind:offsetWidth={barW}
      bind:offsetHeight={barH}
      style:left="{barLeft((selectionBox.x + selectionBox.w) * view.zoom + view.x - barW, selectionBox.x * view.zoom + view.x, (selectionBox.x + selectionBox.w) * view.zoom + view.x)}px"
      style:top="{Math.max(64, selectionBox.y * view.zoom + view.y - barH - 6)}px"
      role="toolbar"
      tabindex="-1"
      aria-label="Selection"
      onpointerdown={(e) => e.stopPropagation()}
      ondblclick={(e) => e.stopPropagation()}
    >
      <span class="count">{board.selected.length} selected</span>
      <button class="icon-btn" onclick={() => { picking = false; makeGroup(); }} title="Make a group of these (G)"><Icon name="group" size={16} /> Group</button>
      {#if tidyable}
        <button class="icon-btn" onclick={tidySelection} title="Line these up in rows (T)"><Icon name="tidy" size={16} /> Tidy up</button>
      {/if}
      <button class="icon-btn" onclick={() => { picking = false; makeCanvas(); }} title="Move these into a new canvas, with a card for it here"><Icon name="canvas" size={16} /> Canvas</button>
      <button class="icon-btn danger" onclick={() => removeNodes(board.selected)} title="Remove from canvas (Delete)" aria-label="Remove from canvas"><Icon name="trash" size={16} /></button>
    </div>
  {/if}

  {#if linksNode && linksSubjects}
    {#key linksFor}
      <Backlinks node={linksNode} url={nodeUrl(linksNode)} subjects={linksSubjects} onclose={() => (linksFor = null)} />
    {/key}
  {/if}

  {#if kindMenu.current && !(gesture?.kind === 'move' && gesture.moved)}
    {@const at = kindMenu.current}
    {@const n = byId.get(at.id)}
    {#if n}
      {#key at.id}<KindMenu node={n} {at} />{/key}
    {/if}
  {/if}

  {#if pdfSpace.current}
    {#key pdfSpace.current}<PdfSpace space={pdfSpace.current} />{/key}
  {/if}

  {#if insertAt && board.canvas && !pdfSpace.current}
    <InsertMenu
      at={insertAt}
      onclose={() => (insertAt = null)}
    />
  {/if}

  {#if menu}
    {@const at = menu}
    <CardMenu x={at.x} y={at.y} onclose={() => (menu = null)} onconnect={(id) => connectFrom(id, menuAt)} onbacklinks={(id) => (linksFor = id)} onpick={() => (picking = true)} oncantopen={cantOpen} />
  {/if}

</div>

<style>
  .viewport {
    position: relative;
    overflow: hidden;
    width: 100%;
    height: 100%;
    background-color: var(--canvas);
    cursor: default;
    outline: none;
    touch-action: none;
    user-select: none;
  }
  .viewport.space {
    cursor: grab;
  }
  .viewport.panning {
    cursor: grabbing;
  }
  .viewport.space :global(*) {
    cursor: inherit !important;
  }
  .selection-box {
    position: absolute;
    /* Clicks go through to what's under it; the canvas treats a press inside it as grabbing the selection. */
    pointer-events: none;
    z-index: 1;
    border: 1.5px solid var(--accent);
    border-radius: 14px;
    background: rgb(70 110 255 / 0.05);
  }
  .selection-box.moving {
    background: rgb(70 110 255 / 0.08);
  }
  .selection-bar .count {
    font-size: 12px;
    color: var(--muted);
    padding: 0 6px;
    white-space: nowrap;
  }
  .selection-bar .icon-btn {
    gap: 4px;
    font-size: 13px;
  }
  .node.frame.drop-target {
    border-color: var(--accent);
    border-style: solid;
    background: rgb(70 110 255 / 0.08);
  }
  .node.connect-source::before {
    border-style: dashed !important;
  }
  .node.connect-target {
    outline: 2px dashed var(--accent);
    outline-offset: 3px;
  }
  .viewport.connecting,
  .viewport.connecting :global(*) {
    cursor: crosshair !important;
  }
  .connect-hint {
    position: absolute;
    left: 50%;
    top: 12px;
    transform: translateX(-50%);
    z-index: 5;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--paper);
    box-shadow: var(--shadow-sm);
    font-size: 13px;
    color: var(--muted);
    pointer-events: none;
    white-space: nowrap;
  }
  .connect-hint.bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 5px 5px 5px 14px;
    top: 66px;
    z-index: 13;
    pointer-events: auto;
  }
  .connect-hint.bar .icon-btn {
    height: 36px;
    border-radius: 999px;
    padding: 0 12px;
  }
  /* Clear of the top bar, which runs the width of a small screen. */
  @media (max-width: 720px) {
    .connect-hint {
      top: 66px;
    }
  }
  .viewport.drop {
    box-shadow: inset 0 0 0 3px var(--accent-soft);
  }
  .world {
    position: absolute;
    left: 0;
    top: 0;
    transform-origin: 0 0;
  }
  .edges {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    color: var(--edge);
    /* Above frames, so connections inside a group stay clickable; below every other node. */
    z-index: 1;
  }
  .edges line,
  .edges .line,
  .edges .hit {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
  /* Presses on the drawn line go to the wider hit line under it. */
  .edges .line {
    pointer-events: none;
  }
  .edges .hit:focus {
    outline: none;
  }
  .edges .hit {
    stroke: transparent;
    stroke-width: 14;
    cursor: pointer;
    pointer-events: stroke;
  }
  .edges .grip {
    fill: var(--paper);
    stroke: currentColor;
    stroke-width: 1.5;
    vector-effect: non-scaling-stroke;
    cursor: move;
    opacity: 0;
    transition: opacity 0.12s;
  }
  .edge:hover .grip,
  .edges .grip.active {
    opacity: 1;
  }
  .edge.selected:not(.typed) {
    color: var(--ink-soft);
  }
  .edge.selected .line,
  .edge:hover .line {
    stroke-width: 3;
  }
  .edges .pending {
    stroke-dasharray: 6 4;
    color: var(--accent);
  }
  .node {
    position: absolute;
    z-index: 2;
    background: var(--paper);
    border: 1px solid rgb(20 24 40 / 0.08);
    border-radius: 12px;
    box-shadow: var(--shadow-sm), 0 4px 14px rgb(20 24 40 / 0.05);
    cursor: grab;
    transition: box-shadow 0.15s;
  }
  /* Cards slide into place after a tidy-up; edges jump straight there. */
  .viewport.tidying .node {
    transition:
      left 0.22s ease-out,
      top 0.22s ease-out,
      width 0.22s ease-out,
      height 0.22s ease-out,
      box-shadow 0.15s;
  }
  @media (prefers-reduced-motion: reduce) {
    .viewport.tidying .node {
      transition: box-shadow 0.15s;
    }
  }
  .node:hover {
    box-shadow: var(--shadow-sm), 0 8px 22px rgb(20 24 40 / 0.09);
  }
  .node .body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    border-radius: inherit;
    /* Painted over anything tucked behind the card, such as its notes tab. */
    background: inherit;
  }
  .node.note .body {
    overflow: auto;
  }
  /* Until a card is the one selected, all of it is a handle: no text cursor, link pointer or text selection. */
  .node:not(.live) .body :global(:is(.kind-swap, .kind-swap *)) {
    cursor: pointer;
  }
  .node:not(.live) .body :global(*:not(textarea, input)) {
    cursor: inherit;
    user-select: none;
    -webkit-user-select: none;
    /* Holding a link opens the card's menu, not the link's. */
    -webkit-touch-callout: none;
    /* A finger drags the card rather than scrolling its text. */
    touch-action: none;
  }
  .canvas-title {
    position: absolute;
    left: 2px;
    bottom: 100%;
    margin-bottom: 6px;
    max-width: 100%;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: grab;
  }
  input.canvas-title {
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink);
    width: 100%;
    box-sizing: border-box;
    padding: 0 0 1px;
    border: 0;
    border-bottom: 1.5px solid var(--accent);
    background: transparent;
    outline: none;
    cursor: text;
  }
  .node.frame {
    z-index: 0;
    background: rgb(255 255 255 / 0.35);
    border: 1.5px dashed var(--frame);
    border-radius: 18px;
    box-shadow: none;
  }
  /* The selection ring, drawn behind what's tucked under the card (its notes tab) rather than over it. */
  .node.selected::before {
    content: '';
    position: absolute;
    inset: -6px;
    z-index: -2;
    border: 2px solid var(--accent);
    border-radius: calc(12px + 6px);
    pointer-events: none;
  }
  /* The one selected frame's open space draws a selection box. */
  .node.frame.live {
    cursor: default;
  }
  /* What a dragged card lines up with: the selection ring, fainter. */
  .node.aligned::before {
    content: '';
    position: absolute;
    inset: -6px;
    z-index: -2;
    border: 2px solid color-mix(in srgb, var(--accent) 35%, transparent);
    border-radius: calc(12px + 6px);
    pointer-events: none;
    animation: guide-in 0.12s ease-out;
  }
  .node.frame.aligned::before,
  .node.frame.selected::before {
    border-radius: calc(18px + 6px);
  }
  .color-yellow {
    background: #fff4b8;
  }
  .color-blue {
    background: #d9ebff;
  }
  .color-green {
    background: #daf5dc;
  }
  .color-pink {
    background: #ffdcea;
  }
  .color-purple {
    background: #e9defd;
  }
  .node.frame.color-gray,
  .color-gray {
    background: #eef0f3;
  }
  .node.frame.color-gray {
    background: rgb(238 240 243 / 0.7);
  }
  .handle {
    position: absolute;
    opacity: 0;
    transition: opacity 0.1s;
  }
  .node:hover .handle,
  .node.selected .handle {
    opacity: 1;
  }
  .node.connect-source .handle.connect {
    opacity: 1;
  }
  /* Zooming into or out of a canvas card: no handles flashing past under the pointer. */
  .viewport.diving .handle {
    opacity: 0;
    transition: none;
  }
  .handle.resize {
    right: -5px;
    bottom: -5px;
    width: 12px;
    height: 12px;
    background: var(--paper);
    border: 2px solid var(--accent);
    border-radius: 3px;
    cursor: nwse-resize;
  }
  .handle.connect {
    right: -9px;
    top: calc(50% - 8px);
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--accent);
    border: 3px solid var(--paper);
    box-sizing: border-box;
    cursor: crosshair;
  }
  /* Under the connect dot: this card's backlinks. */
  .handle.backlinks {
    left: calc(100% - 11px);
    top: calc(50% + 13px);
    min-width: 22px;
    height: 22px;
    padding: 0 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    border: 1px solid var(--line-strong);
    border-radius: 11px;
    background: var(--paper);
    color: var(--ink-soft);
    box-shadow: var(--shadow-sm);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .handle.backlinks:hover,
  .handle.backlinks.on {
    border-color: var(--accent);
    color: var(--accent-ink);
    background: var(--accent-soft);
  }
  /* The open one stays out while its panel shows. */
  .handle.backlinks.on {
    opacity: 1;
  }
  /* The line a dragged card shares with a neighbour, in the gap between them: behind any card there, over a group. */
  .guide {
    position: absolute;
    z-index: 1;
    border-radius: 999px;
    background: var(--accent);
    opacity: 0.55;
    pointer-events: none;
    animation: guide-in 0.12s ease-out;
  }
  .guide.x {
    width: var(--thick);
    height: var(--length);
    margin-left: calc(var(--thick) / -2);
  }
  .guide.y {
    width: var(--length);
    height: var(--thick);
    margin-top: calc(var(--thick) / -2);
  }
  @keyframes guide-in {
    from {
      opacity: 0;
    }
  }
  .marquee {
    position: absolute;
    z-index: 3;
    border: 1px solid var(--accent);
    background: rgb(70 110 255 / 0.08);
  }
  .toolbar {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 6px;
    z-index: 12;
    width: max-content;
    max-width: calc(100% - 16px);
    flex-wrap: wrap;
  }
  .toolbar .icon-btn {
    min-width: 30px;
    height: 30px;
    padding: 0 6px;
  }
  .toolbar .danger:hover {
    color: var(--danger);
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 4px;
  }
  .edge-inline {
    position: absolute;
    z-index: 12;
    transform: translate(-50%, -50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }
  /* The connection's own box (as drawn on its line), editable while selected. */
  .edge-box {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: 236px;
    padding: 6px 12px 8px;
    border: 1px solid var(--c);
    border-radius: 12px;
    background: var(--paper);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 16%, transparent), var(--shadow);
  }
  .box-note {
    width: 100%;
    min-height: calc(1.4em + 4px);
    max-height: 160px;
    overflow-y: auto;
    padding: 2px 4px;
    font-size: 13px;
    line-height: 1.4;
    text-align: left;
    color: var(--ink-soft);
    cursor: text;
  }
  .box-note.locked {
    cursor: default;
  }
  .box-by {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 11.5px;
    color: var(--muted);
  }
  .box-note :global(.ProseMirror) {
    outline: none;
    min-height: 1.4em;
  }
  .corner {
    position: absolute;
    top: -9px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1px solid var(--line-strong);
    border-radius: 50%;
    background: var(--paper);
    color: var(--muted);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
  }
  .corner:hover:not(:disabled) {
    color: var(--ink);
    border-color: var(--ink-soft);
  }
  .corner:disabled {
    cursor: default;
    opacity: 0.55;
  }
  .corner.vis {
    left: -9px;
  }
  .corner.vis.public {
    color: var(--accent-ink);
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .corner.marker,
  .corner.marker:hover {
    border-color: var(--accent);
    color: var(--accent-ink);
    cursor: default;
  }
  .corner.trash {
    right: -9px;
  }
  .corner.shape {
    top: auto;
    right: -9px;
    bottom: -9px;
  }
  .corner.trash:hover {
    color: var(--danger);
    border-color: var(--danger);
  }
  .vis-confirm {
    position: absolute;
    z-index: 6;
    top: 18px;
    left: -12px;
    width: 236px;
    padding: 10px 12px;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 11px;
    box-shadow: var(--shadow-lg);
    font-size: 12.5px;
    color: var(--ink);
  }
  .vis-confirm p {
    margin: 0 0 8px;
    line-height: 1.4;
  }
  .vis-confirm .row {
    display: flex;
    justify-content: flex-end;
    gap: 4px;
  }
  .icon-btn.primary {
    background: var(--accent);
    color: white;
  }
  .icon-btn.primary:hover {
    background: var(--accent-ink);
    color: white;
  }
  .icon-btn.small {
    height: 28px;
    min-width: 28px;
    padding: 0 8px;
    font-size: 12.5px;
  }
  .icon-btn.danger:hover {
    color: var(--danger);
  }
  .inline-status {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 8px;
    background: var(--paper);
    box-shadow: var(--shadow-sm);
    font-size: 11.5px;
    color: var(--muted);
  }
  .inline-status.ask {
    border: 0;
    font-family: inherit;
    color: var(--accent-ink);
    cursor: pointer;
  }
  .inline-status.share-error {
    color: var(--danger);
  }
  .edge-tag {
    position: absolute;
    z-index: 1;
    transform: translate(-50%, -50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: max-content;
    max-width: 220px;
    padding: 3px 10px;
    border: 1px solid color-mix(in srgb, var(--c) 35%, white);
    border-radius: 10px;
    background: var(--paper);
    box-shadow: var(--shadow-sm);
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .edge-tag.selected {
    border-color: var(--c);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 18%, transparent), var(--shadow-sm);
  }
  .tag-name {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-weight: 600;
    color: color-mix(in srgb, var(--c) 82%, black);
    white-space: nowrap;
  }
  .tag-name {
    max-width: 100%;
    min-width: 0;
  }
  .tag-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag-name .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--c);
  }
  /* Links in an unselected box are only text: a press there selects the connection. */
  .tag-note :global(a) {
    pointer-events: none;
  }
  .tag-note {
    align-self: stretch;
    max-height: calc(4 * 1.35em);
    overflow: hidden;
    padding-bottom: 2px;
    color: var(--ink-soft);
    font-size: 11.5px;
    line-height: 1.35;
    text-align: left;
  }
  .edge-label {
    position: absolute;
    transform: translate(-50%, -50%);
    font: inherit;
    font-size: 13px;
    padding: 4px 8px;
    border: 1px solid var(--accent);
    border-radius: 7px;
    box-shadow: var(--shadow);
    z-index: 6;
  }
  /* Room for a finger. */
  @media (pointer: coarse) {
    .toolbar .icon-btn {
      min-width: 38px;
      height: 38px;
    }
    .edges .hit {
      stroke-width: max(14px, calc(28px * var(--unzoom)));
    }
    /* Unseen until the card is selected, so they mustn't catch a tap meant for the card or the canvas. */
    .node:not(.selected) .handle {
      pointer-events: none;
    }
    /* The toolbar's Connect button and the card's menu instead. */
    .handle.connect,
    .handle.backlinks {
      display: none;
    }
    .handle.resize {
      transform: scale(var(--unzoom, 1));
    }
    .handle.resize::after,
    .corner::after {
      content: '';
      position: absolute;
      inset: -12px;
    }
    /* Mostly outside the card, which is for dragging it. */
    .handle.resize::after {
      inset: -6px -20px -20px -6px;
    }
  }
</style>
