import type { Place } from '$lib/utils/newDesign';

type ToastState = 'pending' | 'success' | 'error';

/**
 * One next step: a link out, for a result the reader may want to go look at,
 * or (`run`) an in-place action such as granting a missing permission.
 */
export interface ToastAction {
  label: string;
  href?: string;
  run?: () => void;
  /** One more in-place action, shown before this one. */
  also?: { label: string; run: () => void };
}

interface Toast {
  id: number;
  message: string;
  state: ToastState;
  action?: ToastAction;
  /** The place it's about, which it hangs from in the new design. */
  place?: Place;
}

let nextId = 0;
let toasts = $state<Toast[]>([]);
let hangsFrom = $state<Place>();

function add(message: string, place?: Place): number {
  const id = nextId++;
  toasts.push({ id, message, state: 'pending', place });
  return id;
}

function update(
  id: number,
  state: ToastState,
  message?: string,
  action?: ToastAction,
  /** How long a finished toast stays, for one with more than a glance to read. */
  lingerMs?: number
) {
  const t = toasts.find((t) => t.id === id);
  if (!t) return;
  t.state = state;
  if (message) t.message = message;
  if (action?.href || action?.run) t.action = { ...action };
  if (state === 'success' || state === 'error') {
    // A toast carrying somewhere to go has to outlive the glance that notices it.
    const linger = lingerMs ?? (t.action ? 6000 : state === 'success' ? 2000 : 4000);
    setTimeout(() => remove(id), linger);
  }
}

function remove(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
}

export const toastStore = {
  get toasts() {
    return toasts;
  },
  /** The place the newest one points at just now, lit in the bar. Toast.svelte says. */
  get hangsFrom() {
    return hangsFrom;
  },
  set hangsFrom(place: Place | undefined) {
    hangsFrom = place;
  },
  add,
  update,
  remove,
};
