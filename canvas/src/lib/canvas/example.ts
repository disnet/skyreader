/**
 * The canvas a new account starts on: a few cards and connections that show
 * what a canvas is for and how to use it, in place of an empty board. Made
 * once, when your space has no canvases yet; after that it's an ordinary
 * canvas to change or delete.
 */

import { link, newId, note, type CanvasEdge, type CanvasNode, type CanvasRecord } from './model';

export const EXAMPLE_NAME = 'Getting started';

/** `touch` words it for a finger: taps, and no keys to press. */
export function exampleCanvas(touch = false): Pick<CanvasRecord, 'nodes' | 'edges'> {
  const welcome: CanvasNode = {
    id: newId(),
    x: 0,
    y: 0,
    w: 260,
    h: 170,
    color: 'yellow',
    content: note(
      '**Welcome to Canvas**\n\nLay out what you read and draw how it fits together. This canvas is an example: move it around, change it, or delete it and start fresh.',
    ),
  };
  const library: CanvasNode = {
    id: newId(),
    x: 360,
    y: 0,
    w: 240,
    h: 170,
    color: 'blue',
    content: note(
      touch
        ? '**Bring in what you read**\n\nTap the books at the top for your library: Skyreader saves and highlights, Bluesky posts, Semble cards. Tap **+** to add one.'
        : '**Bring in what you read**\n\nPress **L** for your library: Skyreader saves and highlights, Bluesky posts, Semble cards. Drag one onto the canvas.',
    ),
  };
  const add: CanvasNode = {
    id: newId(),
    x: 0,
    y: 265,
    w: 260,
    h: 170,
    color: 'green',
    content: note(
      touch
        ? '**Add your own**\n\nTap an empty spot to add a note, link, group or canvas there. Tap a card to select it, then drag it to move it.'
        : '**Add your own**\n\nClick an empty spot to add a note, link, group or canvas there. Paste a link to make a card of it.',
    ),
  };
  const connect: CanvasNode = {
    id: newId(),
    x: 360,
    y: 250,
    w: 240,
    h: 200,
    color: 'pink',
    content: note(
      touch
        ? '**Connect cards**\n\nSelect a card, then drag the dot on its right edge onto another. Tap a connection to say how they relate.\n\nDrag to move around, and pinch to zoom.'
        : '**Connect cards**\n\nDrag the dot on a card’s right edge onto another card. Click a connection to say how they relate.\n\nScroll or Space-drag to move around; press **Shift+1** to see everything.',
    ),
  };
  const docs: CanvasNode = { id: newId(), x: 360, y: 530, w: 280, h: 120, content: link('https://docs.skyreader.app/') };

  const edge = (from: CanvasNode, to: CanvasNode, rest: Partial<CanvasEdge> = {}): CanvasEdge => ({ id: newId(), from: from.id, to: to.id, ...rest });
  return {
    nodes: [welcome, library, add, connect, docs],
    edges: [
      edge(welcome, library, { connectionType: 'LEADS_TO' }),
      edge(welcome, add, { connectionType: 'LEADS_TO' }),
      edge(library, connect, { connectionType: 'LEADS_TO' }),
      edge(add, connect, { connectionType: 'LEADS_TO' }),
      edge(connect, docs, { connectionType: 'EXPLAINER' }),
    ],
  };
}
