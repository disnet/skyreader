/**
 * Keeps the address bar on what's open (address.ts), and follows it: the open
 * canvas, and the selected card when one card is selected. Opening another
 * canvas is a step Back returns from; selecting a card only rewrites the
 * address, so Back doesn't walk through every click.
 */

import { untrack } from 'svelte';
import { parsePlace, placePath, type Place } from './address';
import { isCanvasCard, backTo, enterCanvas } from './nested.svelte';
import { sharedAuthority } from './storage';
import { board, findNode, loadCanvasList, openCanvas, openShared } from './store.svelte';
import { focusOn } from './view.svelte';
import { ui } from '../ui.svelte';

const APP_NAME = 'Skyreader Canvas';

/** The open canvas's place, or null while none is open (or a shared one's owner isn't known yet). */
function here(): Place | null {
  const rkey = board.rkey;
  if (!rkey || !board.canvas) return null;
  let authority: string | undefined;
  if (board.visibility === 'shared') {
    authority = sharedAuthority.get(rkey) ?? board.list.find((c) => c.rkey === rkey && c.visibility === 'shared')?.authority;
    if (!authority) return null;
  }
  const card = board.selected.length === 1 && findNode(board.selected[0]) ? board.selected[0] : undefined;
  return { rkey, ...(authority ? { authority } : {}), ...(card ? { card } : {}) };
}

/** The canvas last put in the address bar, so the first one (or the one after a deletion) replaces whatever was there. */
let shown: string | null = null;
/** Back or Forward being followed: the address is already where it's going, and is left alone until it gets there. */
let follows = 0;
let following = false;

/** Put what's open in the address bar (and its name in the tab). Call from an effect. */
export function syncAddress() {
  const place = here();
  document.title = board.canvas?.name ? `${board.canvas.name} · ${APP_NAME}` : APP_NAME;
  // Closed (deleted): what opens next takes its place rather than leaving a step back to it.
  if (!board.rkey) shown = null;
  if (place) untrack(() => writeAddress(place));
}

function writeAddress(place: Place) {
  if (following) return;
  const path = placePath(place);
  if (`${location.pathname}${location.search}` === path) {
    shown = place.rkey;
    return;
  }
  // Another canvas than the one the address named: a step to come back from.
  const step = shown !== null && shown !== place.rkey && parsePlace(location)?.rkey !== place.rkey;
  if (step) history.pushState(null, '', path);
  else history.replaceState(history.state, '', path);
  shown = place.rkey;
}

const frame = () => new Promise<void>((go) => requestAnimationFrame(() => go()));

/** Select a card on the open canvas and bring it into view, once the canvas has settled from opening. */
async function showCard(rkey: string, id: string) {
  // Let the canvas fit itself first (Canvas.svelte), then fly from there to the card.
  await frame();
  await frame();
  const node = board.rkey === rkey ? findNode(id) : undefined;
  if (!node) return;
  board.selected = [node.id];
  focusOn(node);
}

/**
 * Open the canvas a place names, and show its card. Throws, with something
 * to tell the reader, when it can't be opened.
 */
export async function openPlace(place: Place) {
  if (board.rkey !== place.rkey) {
    if (place.authority) await openShared(place.authority, place.rkey);
    else {
      const list = board.listLoaded ? board.list : await loadCanvasList();
      const entry = list.find((c) => c.rkey === place.rkey);
      if (!entry) throw new Error('it isn’t one of your canvases, or it was deleted');
      await openCanvas(entry.rkey, entry.visibility);
    }
  }
  if (board.rkey === place.rkey && place.card) await showCard(place.rkey, place.card);
}

/** Back or Forward: go to the canvas (and card) the address now names. */
export async function followAddress() {
  const place = parsePlace(location);
  if (!place || !board.canvas) return;
  const mine = ++follows;
  following = true;
  let failed = false;
  try {
    if (place.rkey !== board.rkey) {
      const up = board.trail.findIndex((c) => c.rkey === place.rkey);
      // Back out of a canvas card, or forward into one again, the way the canvas would.
      if (up >= 0) await backTo(up);
      else if (!place.authority && board.canvas.nodes.some((n) => isCanvasCard(n) && n.content.rkey === place.rkey)) await enterCanvas(place.rkey);
    }
    // Back or Forward pressed again meanwhile: that one wins.
    if (mine !== follows) return;
    await openPlace(place);
  } catch (err) {
    if (mine !== follows) return;
    failed = true;
    ui.canvasError = `Couldn’t open it: ${err instanceof Error ? err.message : err}`;
  } finally {
    if (mine === follows) {
      following = false;
      // Name what's open now: the card selected on arrival, or, if it couldn't be opened, what's still open.
      const now = here();
      if (failed && now) {
        history.replaceState(history.state, '', placePath(now));
        shown = now.rkey;
      } else if (now) writeAddress(now);
    }
  }
}
