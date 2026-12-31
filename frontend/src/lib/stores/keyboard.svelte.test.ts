import { describe, expect, it, vi } from 'vitest';
import { keyboardStore } from './keyboard.svelte';

function press(key: string) {
  keyboardStore.handleKeydown(new KeyboardEvent('keydown', { key }));
}

describe('keyboardStore.coverList', () => {
  it('stands list-only shortcuts down while the list is covered, and only those', () => {
    const next = vi.fn();
    const bigger = vi.fn();
    keyboardStore.register({
      key: 'j',
      description: '',
      category: '',
      action: next,
      listOnly: true,
    });
    keyboardStore.register({ key: '=', description: '', category: '', action: bigger });

    try {
      const uncover = keyboardStore.coverList();
      press('j');
      press('=');
      expect(next).not.toHaveBeenCalled();
      expect(bigger).toHaveBeenCalledTimes(1);

      // Nested covers (a reader opened from search over a reader) count down.
      const uncoverInner = keyboardStore.coverList();
      uncoverInner();
      uncoverInner();
      press('j');
      expect(next).not.toHaveBeenCalled();

      uncover();
      press('j');
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      keyboardStore.unregister('j');
      keyboardStore.unregister('=');
    }
  });
});

describe('the key after g', () => {
  const down = (key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
    keyboardStore.handlePlaceKey(e);
    if (!e.defaultPrevented) keyboardStore.handleKeydown(e);
    return e;
  };

  it('goes to its place instead of what the letter does alone, once', () => {
    const save = vi.fn();
    const shelf = vi.fn();
    const base = { description: '', category: '' };
    keyboardStore.register({ ...base, key: 'g', action: keyboardStore.awaitPlace });
    keyboardStore.register({ ...base, key: 's', action: save });
    keyboardStore.register({ ...base, key: 's', afterG: true, action: shelf });
    try {
      down('g');
      expect(keyboardStore.awaitingPlace).toBe(true);
      down('Shift', { shiftKey: true });
      down('s');
      expect([shelf.mock.calls.length, save.mock.calls.length]).toEqual([1, 0]);
      down('s');
      expect([shelf.mock.calls.length, save.mock.calls.length]).toEqual([1, 1]);

      // A letter with no place is taken, and does nothing.
      down('g');
      expect(down('z').defaultPrevented).toBe(true);
      expect(keyboardStore.awaitingPlace).toBe(false);

      // Held a little long, `g` is still waiting. Tab is still Tab.
      down('g');
      down('g', { repeat: true });
      expect(keyboardStore.awaitingPlace).toBe(true);
      expect(down('Tab').defaultPrevented).toBe(false);
      expect(keyboardStore.awaitingPlace).toBe(false);

      // One held with Cmd is the browser's.
      down('g');
      expect(down('s', { metaKey: true }).defaultPrevented).toBe(false);
      expect(save).toHaveBeenCalledTimes(1);

      vi.useFakeTimers();
      down('g');
      vi.advanceTimersByTime(2000);
      down('s');
      expect([shelf.mock.calls.length, save.mock.calls.length]).toEqual([1, 2]);
    } finally {
      vi.useRealTimers();
      keyboardStore.unregister('g');
      keyboardStore.unregister('s');
      keyboardStore.unregister('s', false, true);
    }
  });
});
