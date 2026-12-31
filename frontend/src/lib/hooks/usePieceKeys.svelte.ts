import { onMount, tick } from 'svelte';
import { deskItem } from '$lib/services/deskPageText';
import { toggleDone } from '$lib/services/finish';
import { deskEntryFor, deskEntryForSave, deskStore } from '$lib/stores/desk.svelte';
import { itemUrl, saveBehind } from '$lib/stores/feedView.svelte';
import { keyboardStore } from '$lib/stores/keyboard.svelte';
import { newDesign } from '$lib/stores/newDesign.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { safeHref } from '$lib/utils/sanitize';

interface PieceKeys {
  /** What the page shows now: another collection starts from its own top. */
  page?: () => unknown;
  /** Whether `e`, `p` and `o` act on the focused piece. */
  acts?: () => boolean;
  /** `e` here, for a piece that `data-step` names. By default, done with its save. */
  finish?: (key: string) => void;
}

const STEP = '[data-step]';

/**
 * `j` and `k` through a page of cards in the new design, as in a list: the focus goes
 * from one `data-step` to the next, in the page's order, and Enter is the button's or
 * link's own. A piece's `data-step` is its reader key, for `e`, `p` and `o`; empty on
 * what isn't a piece.
 */
export function usePieceKeys({ page, acts = () => true, finish }: PieceKeys = {}) {
  // Where the keys are: still so after the reader, or once that card is gone.
  let last: { el: HTMLElement; index: number } | null = null;

  $effect(() => {
    page?.();
    last = null;
  });

  const steps = () =>
    [...document.querySelectorAll<HTMLElement>(STEP)].filter((el) => el.getClientRects().length);

  const focusedStep = () => document.activeElement?.closest<HTMLElement>(STEP) ?? null;

  function go(el: HTMLElement | undefined) {
    if (!el) return;
    el.focus({ preventScroll: true });
    // All of its card, where the button is only the title.
    (el.closest('[data-lies]') ?? el).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** The step that `el` is, or the one before it on the page (its menu, say). */
  function indexOf(all: HTMLElement[], el: Element): number {
    return all.findLastIndex(
      (step) => step === el || step.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
    );
  }

  function move(by: 1 | -1) {
    const all = steps();
    if (all.length === 0) return;
    const active = document.activeElement;
    let to: number;
    if (active?.closest('#app-scroll') && active.id !== 'app-scroll') {
      to = indexOf(all, active) + by;
    } else if (last) {
      // Where a card was that has gone, the next one is now.
      to = last.el.isConnected ? indexOf(all, last.el) + by : last.index + Math.min(by, 0);
    } else {
      // From what's on the screen.
      to = Math.max(
        0,
        all.findIndex((el) => el.getBoundingClientRect().top >= 0)
      );
    }
    go(all[Math.max(0, Math.min(all.length - 1, to))]);
  }

  function keepPlace(e: FocusEvent) {
    const el = (e.target as Element).closest<HTMLElement>(STEP);
    if (el) last = { el, index: steps().indexOf(el) };
  }

  const key = () => (acts() && focusedStep()?.dataset.step) || null;

  async function done() {
    const it = key();
    if (!it) return;
    const item = deskItem(it);
    if (finish) finish(it);
    else if (item && saveBehind(item)) toggleDone(item);
    await tick();
    if (last && !last.el.isConnected && document.activeElement === document.body) {
      const all = steps();
      go(all[Math.min(last.index, all.length - 1)]);
    }
  }

  function pin() {
    const it = key();
    const item = it && deskItem(it);
    if (!item) return;
    const save = saveBehind(item);
    // Only what can be opened from there again (as in the reader).
    if (item.type === 'saved' && !save?.rkey) return;
    const entry =
      (save && deskStore.entryForSave(save)) ??
      deskStore.entries.find((e) => e.key === it) ??
      (save ? deskEntryForSave(save) : deskEntryFor(item, ''));
    const pinned = deskStore.holds(entry) && !deskStore.isLoose(entry);
    if (pinned) deskStore.loosen(entry, true);
    else deskStore.keep(entry);
    toastStore.update(
      toastStore.add(''),
      'success',
      pinned ? 'Unpinned from your Desk' : 'Pinned to your Desk'
    );
  }

  function openOriginal() {
    const it = key();
    if (!it) return;
    const item = deskItem(it);
    const url = safeHref((item && itemUrl(item)) || it);
    if (url) window.open(url, '_blank', 'noopener');
  }

  onMount(() => {
    // Not behind a dialog, or in a menu.
    const on = () =>
      newDesign.on &&
      !document.querySelector('[aria-modal="true"]') &&
      !document.activeElement?.closest('[role="dialog"], [role="menu"]');
    const onPiece = () => on() && key() !== null;
    const base = { listOnly: true, category: 'Navigation' };
    keyboardStore.register({
      ...base,
      key: 'j',
      description: 'Next one',
      action: () => move(1),
      condition: on,
    });
    keyboardStore.register({
      ...base,
      key: 'k',
      description: 'The one before',
      action: () => move(-1),
      condition: on,
    });
    keyboardStore.register({
      ...base,
      key: 'e',
      description: 'Done with a save, or back in the Queue',
      action: () => void done(),
      condition: onPiece,
    });
    keyboardStore.register({
      ...base,
      key: 'p',
      description: 'Pin to the Desk, or unpin',
      action: pin,
      condition: onPiece,
    });
    keyboardStore.register({
      ...base,
      key: 'o',
      description: 'Open the original',
      action: openOriginal,
      condition: onPiece,
    });
    document.addEventListener('focusin', keepPlace);
    return () => {
      document.removeEventListener('focusin', keepPlace);
      for (const key of ['j', 'k', 'e', 'p', 'o']) keyboardStore.unregister(key);
    };
  });
}
