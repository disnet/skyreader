/**
 * Calendar events and RSVPs in the shared community format
 * (community.lexicon.calendar.*), which Smoke Signal and other apps write.
 * Both are public records: events you made live in your repo, and an RSVP in
 * your repo points at an event in whoever's repo made it.
 */

import { getPublicRecord, listPublicRecords, resolveHandle, type PublicRecord } from '../atproto/identity';
import { atUri, parseAtUri } from '../atproto/uri';
import { CALENDAR_EVENT, CALENDAR_RSVP } from '../nsid';

export interface EventValue {
  name?: string;
  description?: string;
  createdAt?: string;
  startsAt?: string;
  endsAt?: string;
  mode?: string;
  status?: string;
  locations?: unknown[];
  uris?: { uri?: string; name?: string }[];
}

export interface RsvpValue {
  subject?: { uri?: string; cid?: string };
  status?: string;
  createdAt?: string;
}

export type EventMode = 'inperson' | 'virtual' | 'hybrid';
export type EventStatus = 'planned' | 'scheduled' | 'rescheduled' | 'cancelled' | 'postponed';
export type RsvpStatus = 'going' | 'interested' | 'notgoing';

export interface EventSummary {
  uri: string;
  cid: string;
  name: string;
  description?: string;
  startsAt?: string;
  endsAt?: string;
  mode?: EventMode;
  status?: EventStatus;
  /** Where it happens, as short readable lines. */
  places: string[];
  links: { uri: string; name?: string }[];
}

/** An event in your library: one you made, one you answered, or both. */
export interface EventItem {
  uri: string;
  cid: string;
  event: EventSummary;
  mine: boolean;
  rsvp?: RsvpStatus;
  /** When you made it or answered it, for the inbox. */
  at: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** `community.lexicon.calendar.event#virtual` → `virtual`. Older Smoke Signal records use their own prefix, same token. */
const token = (v: unknown) => {
  const s = str(v);
  return s ? s.slice(s.lastIndexOf('#') + 1).toLowerCase() : undefined;
};

const MODES: EventMode[] = ['inperson', 'virtual', 'hybrid'];
const STATUSES: EventStatus[] = ['planned', 'scheduled', 'rescheduled', 'cancelled', 'postponed'];
const RSVPS: RsvpStatus[] = ['going', 'interested', 'notgoing'];

function oneOf<T extends string>(v: unknown, known: T[]): T | undefined {
  const t = token(v);
  return known.includes(t as T) ? (t as T) : undefined;
}

export const rsvpStatus = (v: unknown) => oneOf(v, RSVPS);

function host(uri: string): string | undefined {
  try {
    return new URL(uri).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** A location entry (address, geo point, Foursquare place, H3 cell or link) as one line, or nothing. */
export function placeLabel(loc: unknown): string | undefined {
  if (!loc || typeof loc !== 'object') return undefined;
  const l = loc as Record<string, unknown>;
  const name = str(l.name);
  const type = str(l.$type) ?? '';
  if (type.endsWith('#uri') || (!type && str(l.uri))) return name ?? (str(l.uri) && host(str(l.uri)!)) ?? str(l.uri);
  if (type.endsWith('location.address') || str(l.locality) || str(l.street)) {
    const parts = [str(l.street), str(l.locality), str(l.region)].filter(Boolean);
    const addr = parts.length ? parts.join(', ') : str(l.country);
    return name && addr && !addr.startsWith(name) ? `${name}, ${addr}` : (name ?? addr);
  }
  if (name) return name;
  const lat = Number(l.latitude);
  const lon = Number(l.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon) && str(l.latitude) && str(l.longitude)) return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  return undefined;
}

/** A date and time. A bare date ("2026-03-01") isn't one: it would read as UTC midnight, the evening before in the Americas. */
function validTime(v: unknown): string | undefined {
  const s = str(v);
  return s && s.includes('T') && !Number.isNaN(Date.parse(s)) ? s : undefined;
}

const ms = (iso: string) => (iso ? Date.parse(iso) : -Infinity);

export function summarizeEvent(rec: PublicRecord<EventValue>): EventSummary {
  const v = rec.value ?? {};
  const places = (Array.isArray(v.locations) ? v.locations : []).map(placeLabel).filter((p): p is string => !!p);
  const links: EventSummary['links'] = [];
  for (const u of Array.isArray(v.uris) ? v.uris : []) {
    const uri = str(u?.uri);
    if (uri && /^https?:\/\//i.test(uri) && !links.some((l) => l.uri === uri)) links.push({ uri, name: str(u.name) });
  }
  return {
    uri: rec.uri,
    cid: rec.cid,
    name: str(v.name) ?? 'Untitled event',
    description: str(v.description),
    startsAt: validTime(v.startsAt),
    endsAt: validTime(v.endsAt),
    mode: oneOf(v.mode, MODES),
    status: oneOf(v.status, STATUSES),
    places: [...new Set(places)],
    links,
  };
}

const TID_CHARS = '234567abcdefghijklmnopqrstuvwxyz';

/** The time a TID record key was made (its top 53 bits are microseconds since 1970), or undefined. */
export function tidTime(rkey: string): string | undefined {
  if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey)) return undefined;
  let n = 0n;
  for (const c of rkey) n = n * 32n + BigInt(TID_CHARS.indexOf(c));
  const ms = Number(n >> 10n) / 1000;
  return ms > 0 ? new Date(ms).toISOString() : undefined;
}

function recordTime(uri: string, createdAt?: string): string {
  return validTime(createdAt) ?? tidTime(parseAtUri(uri)?.rkey ?? '') ?? '';
}

/** Run `fn` over `items`, at most `limit` at a time. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: 'fulfilled', value: await fn(items[i]) };
      } catch (reason) {
        out[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Most RSVPs looked up per load; each is a read from the event owner's PDS. */
const MAX_RSVPS = 200;

/**
 * Your events and the events you answered, each once. An RSVP's event is read
 * from its owner's repo; ones that can't be read (deleted, PDS down) are left out.
 * The latest RSVP to an event wins.
 */
export async function loadEventLibrary(did: string): Promise<{ events: EventItem[]; missing: number }> {
  const [eventRecs, rsvpRecs] = await Promise.all([
    listPublicRecords<EventValue>(did, CALENDAR_EVENT),
    listPublicRecords<RsvpValue>(did, CALENDAR_RSVP),
  ]);
  const byUri = new Map<string, EventItem>();
  for (const rec of eventRecs) {
    byUri.set(rec.uri, { uri: rec.uri, cid: rec.cid, event: summarizeEvent(rec), mine: true, at: recordTime(rec.uri, rec.value.createdAt) });
  }
  // Newest answer per event, keyed by the event's DID address so it matches the card's.
  const answers = new Map<string, { status?: RsvpStatus; at: string }>();
  for (const r of rsvpRecs) {
    const p = parseAtUri(str(r.value.subject?.uri) ?? '');
    // Only events in this format; epsilon can't draw other collections as events.
    if (!p || p.collection !== CALENDAR_EVENT) continue;
    const repo = p.repo.startsWith('did:') ? p.repo : await resolveHandle(p.repo).catch(() => null);
    if (!repo) continue;
    const subject = atUri(repo, p.collection, p.rkey);
    const at = recordTime(r.uri, r.value.createdAt);
    const prev = answers.get(subject);
    if (!prev || ms(at) > ms(prev.at)) answers.set(subject, { status: rsvpStatus(r.value.status) ?? 'going', at });
  }
  // The most recently answered first, so the cap drops the oldest.
  const toFetch = [...answers]
    .filter(([u]) => !byUri.has(u))
    .sort((a, b) => ms(b[1].at) - ms(a[1].at))
    .slice(0, MAX_RSVPS)
    .map(([u]) => u);
  const fetched = await pool(toFetch, 6, (uri) => getPublicRecord<EventValue>(uri));
  let missing = 0;
  fetched.forEach((res, i) => {
    if (res.status !== 'fulfilled') {
      missing++;
      return;
    }
    const rec = res.value;
    // Keyed by the address the RSVP used, so a card placed from here matches it.
    const uri = toFetch[i];
    byUri.set(uri, { uri, cid: rec.cid, event: { ...summarizeEvent(rec), uri }, mine: false, at: '' });
  });
  for (const [uri, a] of answers) {
    const item = byUri.get(uri);
    if (!item) continue;
    item.rsvp = a.status;
    if (ms(a.at) > ms(item.at)) item.at = a.at;
  }
  return { events: sortEvents([...byUri.values()]), missing };
}

const startOf = (e: EventSummary) => (e.startsAt ? Date.parse(e.startsAt) : NaN);

/** When it's over: its end, or with none, the end of the day it starts (in the reader's time zone). */
function endOf(e: EventSummary): number {
  if (e.endsAt && Date.parse(e.endsAt) > startOf(e)) return Date.parse(e.endsAt);
  const start = startOf(e);
  return Number.isNaN(start) ? NaN : new Date(start).setHours(23, 59, 59, 999);
}

/** Whether an event is over. Undated events never are. */
export function isPast(e: EventSummary, now = Date.now()): boolean {
  const end = endOf(e);
  return !Number.isNaN(end) && end < now;
}

/** Upcoming first, soonest first; then undated; then past, most recent first. */
export function sortEvents(items: EventItem[], now = Date.now()): EventItem[] {
  const rank = (i: EventItem) => (Number.isNaN(startOf(i.event)) ? 1 : isPast(i.event, now) ? 2 : 0);
  return [...items].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return startOf(a.event) - startOf(b.event);
    if (ra === 2) return startOf(b.event) - startOf(a.event);
    return ms(b.at) - ms(a.at);
  });
}

export const RSVP_LABEL: Record<RsvpStatus, string> = { going: 'Going', interested: 'Interested', notgoing: 'Not going' };
export const STATUS_LABEL: Record<EventStatus, string> = {
  planned: 'Planned',
  scheduled: 'Scheduled',
  rescheduled: 'Rescheduled',
  cancelled: 'Cancelled',
  postponed: 'Postponed',
};
export const MODE_LABEL: Record<EventMode, string> = { inperson: 'In person', virtual: 'Online', hybrid: 'In person and online' };

/**
 * When an event happens, in the reader's time zone: "Sat, Jan 10 · 7:00 – 9:00 PM",
 * or just the dates when it spans days. The year shows only when it isn't this year.
 */
export function eventWhen(e: Pick<EventSummary, 'startsAt' | 'endsAt'>, now = new Date(), timeZone?: string): string {
  if (!e.startsAt) return 'No date set';
  const start = new Date(e.startsAt);
  const end = e.endsAt ? new Date(e.endsAt) : null;
  const tz = timeZone ? { timeZone } : {};
  const yearOf = (d: Date) => Number(new Intl.DateTimeFormat('en-US', { year: 'numeric', ...tz }).format(d));
  const showYear = yearOf(start) !== yearOf(now) || (end && yearOf(end) !== yearOf(now));
  const day = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(showYear ? { year: 'numeric' } : {}),
    ...tz,
  });
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', ...tz });
  const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', ...tz }).format(d);
  if (!end || end <= start) return `${day.format(start)} · ${time.format(start)}`;
  if (dayKey(start) === dayKey(end)) return `${day.format(start)} · ${time.formatRange(start, end)}`;
  // Spanning days: just the dates, "Mar 26 – 28, 2027".
  const days = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', ...(showYear ? { year: 'numeric' } : {}), ...tz });
  return days.formatRange(start, end);
}

/** Month and day for the date tile on a card, in the reader's time zone. */
export function dateTile(iso: string | undefined, timeZone?: string): { month: string; day: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  const tz = timeZone ? { timeZone } : {};
  return {
    month: new Intl.DateTimeFormat(undefined, { month: 'short', ...tz }).format(d),
    day: new Intl.DateTimeFormat(undefined, { day: 'numeric', ...tz }).format(d),
  };
}

/** One line on where it is: the first place, or how it's held. */
export function eventWhere(e: EventSummary): string {
  const place = e.places[0];
  const more = e.places.length > 1 ? ` +${e.places.length - 1}` : '';
  if (place) return `${place}${more}${e.mode === 'hybrid' ? ' and online' : ''}`;
  return e.mode ? MODE_LABEL[e.mode] : '';
}
