/**
 * Where you were in each save, kept in this browser only: how far through its
 * text (0 to 1, shared by the card and the Read view) and, for a PDF, the page
 * you last read in its reader. Keyed by the save's address; the oldest are let
 * go past a few hundred.
 */

const KEY = 'canvas:places';
const MAX = 300;

export interface Place {
  /** How far through the text, 0 to 1. */
  at?: number;
  /** A PDF's page in its reader, from 1. */
  page?: number;
  /** When it was last set, for letting the oldest go. */
  t: number;
}

function load(): Record<string, Place> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Place>) : {};
  } catch {
    return {};
  }
}

let places: Record<string, Place> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function all(): Record<string, Place> {
  places ??= typeof localStorage === 'undefined' ? {} : load();
  return places;
}

/** Keep the newest `max` places. Exported for tests. */
export function trimPlaces(map: Record<string, Place>, max = MAX): Record<string, Place> {
  const entries = Object.entries(map);
  if (entries.length <= max) return map;
  return Object.fromEntries(entries.sort((a, b) => (b[1].t ?? 0) - (a[1].t ?? 0)).slice(0, max));
}

/** Two maps of places, the newer of each kept. Exported for tests. */
export function mergePlaces(a: Record<string, Place>, b: Record<string, Place>): Record<string, Place> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) if (!out[k] || (out[k].t ?? 0) <= (v.t ?? 0)) out[k] = v;
  return out;
}

function store() {
  clearTimeout(timer);
  // Scrolling sets the place many times a second; write once it settles.
  timer = setTimeout(() => {
    try {
      // Another tab may have kept places since this one loaded: the newer of each wins.
      places = trimPlaces(mergePlaces(load(), all()));
      localStorage.setItem(KEY, JSON.stringify(places));
    } catch {
      // Private mode or full storage: the place lasts this visit.
    }
  }, 400);
}

export function getPlace(uri: string): Place | undefined {
  return all()[uri];
}

export function setPlace(uri: string, patch: Omit<Place, 't'>) {
  const map = all();
  const next: Place = { ...map[uri], ...patch, t: Date.now() };
  if (next.at !== undefined) next.at = Math.max(0, Math.min(1, next.at));
  map[uri] = next;
  store();
}

/** Asked to show a save's text at its place again (the Read view closed on it): `n` changes each time. */
export const placeMoved = $state({ uri: '', n: 0 });

export function movedPlace(uri: string) {
  placeMoved.uri = uri;
  placeMoved.n++;
}
