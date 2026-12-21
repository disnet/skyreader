/**
 * One short message at the foot of the canvas, about something just done away
 * from it (a change to a Semble collection), with at most one thing to do
 * about it, such as Undo. A new one replaces the last; each goes by itself.
 */

export type NoticeAction = { label: string; run: () => void };

export const notice = $state<{ current: { id: number; text: string; action?: NoticeAction } | null }>({ current: null });

let timer: ReturnType<typeof setTimeout> | undefined;
let next = 0;

/** How long a message stays: long enough to reach for its action. */
const SHOWN_MS = 8000;

export function notify(text: string, action?: NoticeAction) {
  clearTimeout(timer);
  const id = ++next;
  notice.current = { id, text, action };
  timer = setTimeout(() => {
    if (notice.current?.id === id) notice.current = null;
  }, SHOWN_MS);
}

export function dismissNotice() {
  clearTimeout(timer);
  notice.current = null;
}
