// Where the phone reader's page is as it's pulled up, as plain numbers, kept
// apart from the gestures (`hooks/useReaderStage.svelte.ts`) so it's tested
// without a browser.
//
// One line runs through every state: 0 is reading, 1 is stepped back (the page
// small, with the actions under it), 2 is up in the corner (a list under it).
// `p` is how far along the first stretch the page is and `q` the second, so the
// page's place is always one expression of the two.

export type StageLevel = 0 | 1 | 2;

/** Where the small page's top edge rests: what `--stage-top` below stands for. */
export const STAGE_TOP = 'max(40px, calc(env(safe-area-inset-top, 0px) + 8px))';

/** The share of the screen's height a finger covers to go one state further. */
const REACH = 0.4;
/** How far past the first state a pull rests before it starts on the second. */
const REST_BAND = 0.12;

/** `v` (0–2) as its two stretches. */
export function stretches(v: number): { p: number; q: number } {
  return { p: Math.min(1, v), q: Math.max(0, v - 1) };
}

/** One long pull from reading: `up` px of travel on a screen `height` px tall. */
export function pullFromReading(up: number, height: number): number {
  const v = up / (height * REACH);
  if (v <= 1) return Math.max(0, v);
  return limit(1 + Math.max(0, v - 1 - REST_BAND) * 1.2);
}

/** A drag that starts at `level`, up positive. */
export function pullFromLevel(level: StageLevel, up: number, height: number): number {
  return limit(level + up / (height * REACH));
}

/** Past either end it gives a little rather than stopping dead. */
function limit(v: number): number {
  if (v > 2) return Math.min(2.06, 2 + (v - 2) * 0.06);
  return v < 0 ? Math.max(-0.05, v * 0.15) : v;
}

/** Where a pull from reading lands when let go at `v`; `speed` is px/ms, up positive. */
export function landFromReading(v: number, speed = 0): StageLevel {
  if (v > 1.35) return 2;
  return v > 0.4 || (v > 0 && speed > 0.4) ? 1 : 0;
}

/** Where a drag that began at `from` (1 or 2) lands. */
export function landFromLevel(from: 1 | 2, v: number, speed: number): StageLevel {
  if (from === 2) return v < 1.65 || speed < -0.35 ? 1 : 2;
  if (v > 1.3 || speed > 0.35) return 2;
  return v < 0.7 || speed < -0.35 ? 0 : 1;
}

/**
 * The page's own place, or a card's `at` places along the Desk from it.
 * Percentages are of the page itself, which fills the screen; `y` is extra
 * travel in px (the flick that archives it).
 */
export function pageTransform(p: number, q: number, y = 0, at = 0): string {
  const x = `calc(${round(-42.5 * q + at * 100 * (deskStep(p) + 0.3 * q))}% + ${round(20 * q)}px)`;
  const top = `calc(${round(-10.5 * p - 32 * q)}% + var(--stage-top) * ${round(q)} + ${round(y)}px)`;
  return `translate(${x}, ${top}) scale(${round(1 - 0.46 * p - 0.39 * q)})`;
}

/** From one piece on the Desk to the next, as a share of the screen's width. */
export function deskStep(p: number): number {
  return 1.08 - 0.49 * p;
}

/** Whether a swipe `at` of the way to the next piece, let go at `speed` px/ms, goes on to it. */
export function landAlong(at: number, speed: number): boolean {
  return Math.abs(at) > 0.4 || (Math.abs(at) > 0.04 && speed * Math.sign(at) > 0.35);
}

/** Its corner radius, before the scale above shrinks it. */
export function pageRadius(p: number, q: number): string {
  return `${round(28 * Math.min(1, Math.max(0, 3 * p)) + 26 * q)}px`;
}

function round(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}
