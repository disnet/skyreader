import { focusCanvas } from './ui.svelte';

/** The save open in the Read view: its text full-screen, a page at a time. */
export const readView = $state<{ current: { nodeId: string } | null }>({ current: null });

export function openRead(nodeId: string) {
  readView.current = { nodeId };
}

export function closeRead() {
  readView.current = null;
  // The canvas's keys again, once the view has gone.
  queueMicrotask(focusCanvas);
}
