/// <reference types="vite-plugin-pwa/svelte" />

// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
  namespace App {
    // interface Error {}
    // interface Locals {}
    // interface PageData {}
    interface PageState {
      // Reader-stack depth (every surface that opens the fullscreen reader): each
      // open pushes a history entry; Back regresses the depth, popping the stack
      // to match. The entry's URL carries the open item's key as `?read=`, so a
      // cold load (where no state exists) can restore the same reader from the URL
      // alone. See `useReaderStack` for the full contract.
      readerDepth?: number;
      // The full-text search overlay is up (see `searchStore.open`). A shallow
      // entry over the current page, so Back closes it. While it's set, the
      // page's own reader stack stands down: the overlay hosts its own.
      searchOpen?: boolean;
      // Set by a Desk switch (`switchKeyInReader`): the entry's `?read=` was just
      // swapped for another piece at the same depth. A counter, so each switch
      // reads as new to the stack that swaps its top level to match.
      readerSwap?: number;
      // How the entry's piece stands with the one beneath it, for the two pages of
      // the new desktop design: opened from a link in it, so beside it; or, on a
      // Desk switch, `keep` the one that was open and let the older one go.
      readerPair?: 'link' | 'keep';
    }
    // interface Platform {}
  }
}

export {};
