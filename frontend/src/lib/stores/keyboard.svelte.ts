import { browser } from '$app/environment';

export interface Shortcut {
  key: string;
  shift?: boolean;
  /** Pressed after `g` (the new design's way to a place). */
  afterG?: boolean;
  description: string;
  category: string;
  action: () => void;
  condition?: () => boolean;
  /** Acts on the list (moves, filters or swaps it), so it stands down while a
   *  full-screen reader covers the list. */
  listOnly?: boolean;
  /** Held down, it's still pressed once. */
  once?: boolean;
}

interface KeyboardState {
  isHelpOpen: boolean;
  /** `g` was just pressed, and the next key says where to go. */
  awaitingPlace: boolean;
  shortcuts: Map<string, Shortcut>;
}

/** How long `g` waits for its letter. */
const PLACE_WAIT_MS = 2000;

/**
 * True when the user is typing into an editable element, so global keyboard
 * shortcuts (single letters like `h`, arrow keys, etc.) must not fire.
 * Shared by the central store and component-local window handlers.
 */
export function isInputFocused(): boolean {
  if (!browser) return false;
  const activeElement = document.activeElement;
  return (
    activeElement instanceof HTMLInputElement ||
    activeElement instanceof HTMLTextAreaElement ||
    activeElement?.getAttribute('contenteditable') === 'true'
  );
}

function createKeyboardStore() {
  let state = $state<KeyboardState>({
    isHelpOpen: false,
    awaitingPlace: false,
    shortcuts: new Map(),
  });
  // Surfaces that sit over the page (the search overlay) hold this while
  // they're up, so the page's own shortcuts (j/k, s, …) don't act on a list
  // nobody can see.
  let suspensions = 0;
  // Held by the full-screen reader while it's up: list-only shortcuts would
  // otherwise move a list nobody can see. The rest (font size, ?, views) still work.
  let listCovers = 0;

  /** Stand the registered shortcuts down; call the returned function to release. */
  function suspend(): () => void {
    suspensions++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      suspensions--;
    };
  }

  /** Mark the list as covered; call the returned function to uncover it. */
  function coverList(): () => void {
    listCovers++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      listCovers--;
    };
  }

  function getShortcutKey(key: string, shift?: boolean, afterG?: boolean): string {
    return `${afterG ? 'g ' : ''}${shift ? 'Shift+' : ''}${key}`;
  }

  function register(shortcut: Shortcut) {
    const key = getShortcutKey(shortcut.key, shortcut.shift, shortcut.afterG);
    state.shortcuts.set(key, shortcut);
  }

  function unregister(key: string, shift?: boolean, afterG?: boolean) {
    const shortcutKey = getShortcutKey(key, shift, afterG);
    state.shortcuts.delete(shortcutKey);
  }

  let placeTimer: ReturnType<typeof setTimeout> | undefined;

  function stopAwaitingPlace() {
    clearTimeout(placeTimer);
    state.awaitingPlace = false;
  }

  /** The next key is a place's letter (`afterG`), for a moment. */
  function awaitPlace() {
    clearTimeout(placeTimer);
    state.awaitingPlace = true;
    placeTimer = setTimeout(stopAwaitingPlace, PLACE_WAIT_MS);
  }

  /** The key after `g`. Heard before anything else on the page, the reader's own
   *  keys included: `g` `s` is the Shelf, not Save. A letter with no place does nothing. */
  function handlePlaceKey(e: KeyboardEvent) {
    if (!state.awaitingPlace || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    // Held a little long, it's still the same `g`.
    if (e.repeat) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    stopAwaitingPlace();
    // Tab, the arrows and the like still do what they do.
    if (e.key.length > 1 && e.key !== 'Escape') return;
    if (isInputFocused() || suspensions > 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const shortcut = state.shortcuts.get(getShortcutKey(e.key, e.shiftKey, true));
    if (shortcut && (!shortcut.condition || shortcut.condition())) shortcut.action();
  }

  function handleKeydown(e: KeyboardEvent) {
    // Always allow Escape
    if (e.key === 'Escape') {
      if (state.isHelpOpen) {
        state.isHelpOpen = false;
        e.preventDefault();
        return;
      }
      // Let escape propagate to close other modals
      return;
    }

    // Ignore if typing in an input (except for help toggle)
    if (isInputFocused()) return;

    if (suspensions > 0) return;

    // Ignore if Cmd/Ctrl/Alt are held (browser shortcuts like Cmd+1 to switch tabs)
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    // Toggle help modal with ?
    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      state.isHelpOpen = !state.isHelpOpen;
      e.preventDefault();
      return;
    }

    // Don't process shortcuts when help modal is open
    if (state.isHelpOpen) return;

    // Find matching shortcut
    const shortcutKey = getShortcutKey(e.key, e.shiftKey);
    const shortcut = state.shortcuts.get(shortcutKey);

    // Also try without shift if not found (for keys that are naturally shifted like ?)
    const fallbackShortcut = e.shiftKey ? state.shortcuts.get(e.key) : undefined;
    const matchedShortcut = shortcut || fallbackShortcut;

    if (matchedShortcut) {
      if (matchedShortcut.listOnly && listCovers > 0) return;
      // Check condition if present
      if (matchedShortcut.condition && !matchedShortcut.condition()) {
        return;
      }
      e.preventDefault();
      if (e.repeat && matchedShortcut.once) return;
      matchedShortcut.action();
    }
  }

  function toggleHelp() {
    state.isHelpOpen = !state.isHelpOpen;
  }

  function closeHelp() {
    state.isHelpOpen = false;
  }

  function getShortcutsByCategory(): Map<string, Shortcut[]> {
    const categories = new Map<string, Shortcut[]>();

    for (const shortcut of state.shortcuts.values()) {
      const list = categories.get(shortcut.category) || [];
      list.push(shortcut);
      categories.set(shortcut.category, list);
    }

    return categories;
  }

  function getAllShortcuts(): Shortcut[] {
    return Array.from(state.shortcuts.values());
  }

  return {
    get isHelpOpen() {
      return state.isHelpOpen;
    },
    get awaitingPlace() {
      return state.awaitingPlace;
    },
    /** A full-screen reader is over the page. */
    get isListCovered() {
      return listCovers > 0;
    },
    awaitPlace,
    handlePlaceKey,
    register,
    unregister,
    suspend,
    coverList,
    handleKeydown,
    toggleHelp,
    closeHelp,
    getShortcutsByCategory,
    getAllShortcuts,
  };
}

export const keyboardStore = createKeyboardStore();
