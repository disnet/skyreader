/**
 * Svelte action that relocates a page's control bar into the app shell's
 * toolbar strip, at the top of the scroller and as wide as it.
 *
 * A control bar rendered by the page sits inside the page's own column, so it
 * has to escape into the strip the shell keeps above it.
 * Moving the node (rather than duplicating markup or threading a snippet
 * through a store) keeps every page owning its own controls, keeps Svelte's
 * scoped classes and event handlers attached, and lands in the same commit as
 * mount, so nothing flashes in the wrong place first.
 *
 * Below the shell breakpoint the strip is `display: none` and the mobile bottom
 * bar takes over, which is what the page bars already do on their own — so the
 * move is unconditional and the breakpoint stays in CSS.
 */
export const SHELL_TOOLBAR_ID = 'shell-toolbar';

export function shellToolbar(node: HTMLElement) {
  const target = document.getElementById(SHELL_TOOLBAR_ID);
  // No strip means no app shell (the /dev harness escapes the root layout).
  // Leave the bar where the page put it.
  if (!target) return {};

  target.appendChild(node);

  return {
    destroy() {
      node.remove();
    },
  };
}
