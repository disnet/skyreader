import { onMount, tick } from 'svelte';
import { deskItem } from '$lib/services/deskPageText';
import { toggleDone } from '$lib/services/finish';
import { deskEntryFor, deskEntryForSave, deskStore } from '$lib/stores/desk.svelte';
import { itemUrl, saveBehind, type FeedDisplayItem } from '$lib/stores/feedView.svelte';
import { keyboardStore } from '$lib/stores/keyboard.svelte';
import { newDesign } from '$lib/stores/newDesign.svelte';
import { savesStore } from '$lib/stores/saves.svelte';
import { toastStore } from '$lib/stores/toast.svelte';
import { savedItemDisplayKey } from '$lib/utils/dailyMagazine';
import { safeHref } from '$lib/utils/sanitize';

interface PieceKeys {
  /** What the page shows now: another collection starts from its own top. */
  page?: () => unknown;
  /** Whether `e`, `p` and `o` act on the focused piece. */
  acts?: () => boolean;
  /** `e` here, for a piece that `data-step` names. By default, done with its save. */
  finish?: (key: string) => void;
  /** Where a post comes from, for its place on the Desk. */
  sourceOf?: (key: string) => string;
}

const STEP = '[data-step]';

/**
 * `j` and `k` through a page of cards in the new design, as in a list: the focus goes
 * from one `data-step` to the next, in the page's order, and Enter is the button's or
 * link's own. A piece's `data-step` is its reader key, for `e`, `p` and `o`; empty on
 * what isn't a piece.
 */
export function usePieceKeys({
  page,
  acts = () => true,
  finish,
  sourceOf = () => '',
}: PieceKeys = {}) {
  // Where the keys are: still so after the reader, or once that card is gone.
  let last: { el: HTMLElement; index: number } | null = null;

  $effect(() => {
    page?.();
    last = null;
  });

  const steps = () =>
    [...document.querySelectorAll<HTMLElement>(STEP)].filter((el) => el.getClientRects().length);

  /** The step that `el` is on: a card is one, whichever part of it was pressed. */
  const stepOf = (el: Element | null) =>
    el?.closest<HTMLElement>(STEP) ??
    el?.closest('[data-lies]')?.querySelector<HTMLElement>(STEP) ??
    null;

  function go(el: HTMLElement | undefined) {
    if (!el) return;
    el.focus({ preventScroll: true });
    // All of its card, where the button is only the title.
    (el.closest('[data-lies]') ?? el).scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** The step that `el` is, or the one before it on the page. */
  function indexOf(all: HTMLElement[], el: Element): number {
    return all.findLastIndex(
      (step) => step === el || step.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING
    );
  }

  const inView = (el: Element) => {
    const { top, bottom } = el.getBoundingClientRect();
    return bottom > 0 && top < innerHeight;
  };

  function move(by: 1 | -1) {
    const all = steps();
    if (all.length === 0) return;
    const active = document.activeElement;
    const on = stepOf(active);
    let to: number;
    if (on) {
      to = indexOf(all, on) + by;
    } else if (active?.closest('#app-scroll') && active.id !== 'app-scroll' && inView(active)) {
      // A heading or a button between them.
      to = indexOf(all, active) + Math.max(by, 0);
    } else if (last) {
      // Where a card was that has gone, the next one is now.
      to = last.el.isConnected ? indexOf(all, last.el) + by : last.index + Math.min(by, 0);
    } else {
      // From what's on the screen.
      to = all.findIndex((el) => el.getBoundingClientRect().top >= 0);
      if (to < 0) to = all.length - 1;
    }
    go(all[Math.max(0, Math.min(all.length - 1, to))]);
  }

  function keepPlace(e: Event) {
    // The row of an open page has spines of its own.
    if (keyboardStore.isListCovered) return;
    const el = stepOf(e.target as Element);
    const index = el ? steps().indexOf(el) : -1;
    if (el && index >= 0) last = { el, index };
  }

  const key = () => (acts() && stepOf(document.activeElement)?.dataset.step) || null;

  /** The piece a key names: a save under any of its keys, or a post. */
  function itemOf(key: string): FeedDisplayItem | null {
    const item = deskItem(key);
    if (item) return item;
    const save = savesStore.find(key);
    return save ? { type: 'saved', item: save, key: savedItemDisplayKey(save) } : null;
  }

  /** Do something to the focused piece. If its card goes, or moves away, the next one has the keys. */
  async function act(does: (key: string) => void) {
    const it = key();
    const el = stepOf(document.activeElement);
    if (!it || !el) return;
    const before = steps();
    const at = before.indexOf(el);
    does(it);
    await tick();
    const active = document.activeElement;
    if (active !== document.body && stepOf(active) !== el) return;
    const still = before.filter((step) => step.isConnected);
    const now = steps().filter((step) => still.includes(step));
    if (now.includes(el) && now.indexOf(el) === still.indexOf(el)) return;
    const others = [...before.slice(at + 1), ...before.slice(0, at).reverse()];
    go(others.find((step) => now.includes(step)));
  }

  function done(key: string) {
    if (finish) return finish(key);
    const item = itemOf(key);
    if (item && saveBehind(item)) toggleDone(item);
  }

  function pin(key: string) {
    const item = itemOf(key);
    if (!item) return;
    const save = saveBehind(item);
    // Only what can be opened from there again (as in the reader).
    if (item.type === 'saved' && !save?.rkey) return;
    // One that's done is off the Desk already, though its row may still be there.
    deskStore.tidy('');
    const entry =
      (save && deskStore.entryForSave(save)) ??
      deskStore.entries.find((e) => e.key === key) ??
      (save ? deskEntryForSave(save) : deskEntryFor(item, sourceOf(key)));
    const pinned = deskStore.holds(entry) && !deskStore.isLoose(entry);
    if (pinned) deskStore.loosen(entry, true);
    else deskStore.keep(entry);
    toastStore.update(
      toastStore.add('', 'home'),
      'success',
      pinned ? 'Unpinned from your Desk' : 'Pinned to your Desk'
    );
  }

  function openOriginal(key: string) {
    const item = itemOf(key);
    const url = safeHref((item && itemUrl(item)) || key);
    if (url) window.open(url, '_blank', 'noopener');
  }

  onMount(() => {
    // Not behind a dialog or a menu.
    const on = () =>
      newDesign.on &&
      !document.querySelector('[aria-modal="true"], [role="menu"]') &&
      !document.activeElement?.closest('[role="dialog"]');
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
      once: true,
      action: () => void act(done),
      condition: onPiece,
    });
    keyboardStore.register({
      ...base,
      key: 'p',
      description: 'Pin to the Desk, or unpin',
      once: true,
      action: () => void act(pin),
      condition: onPiece,
    });
    keyboardStore.register({
      ...base,
      key: 'o',
      description: 'Open the original',
      once: true,
      action: () => void act(openOriginal),
      condition: onPiece,
    });
    document.addEventListener('focusin', keepPlace);
    // Safari doesn't give a pressed button the focus.
    document.addEventListener('click', keepPlace, true);
    return () => {
      document.removeEventListener('focusin', keepPlace);
      document.removeEventListener('click', keepPlace, true);
      for (const key of ['j', 'k', 'e', 'p', 'o']) keyboardStore.unregister(key);
    };
  });
}
