import { describe, expect, it, vi } from 'vitest';
import { eventWhen, eventWhere, isPast, placeLabel, sortEvents, summarizeEvent, tidTime, type EventItem } from './events';

const rec = (value: Record<string, unknown>, uri = 'at://did:plc:a/community.lexicon.calendar.event/3l') => ({ uri, cid: 'c', value });

describe('summarizeEvent', () => {
  it('reads the community lexicon fields and drops the token prefixes', () => {
    const e = summarizeEvent(
      rec({
        name: ' ATmosphere meetup ',
        createdAt: '2026-01-01T00:00:00Z',
        startsAt: '2026-03-14T19:00:00Z',
        endsAt: '2026-03-14T21:00:00Z',
        mode: 'community.lexicon.calendar.event#hybrid',
        status: 'community.lexicon.calendar.event#cancelled',
        locations: [
          { $type: 'community.lexicon.location.address', name: 'The Hall', street: '1 Main St', locality: 'Portland', country: 'US' },
          { $type: 'community.lexicon.location.geo', latitude: '45.5', longitude: '-122.6' },
          { $type: 'community.lexicon.calendar.event#uri', uri: 'https://meet.example.com/x' },
          { $type: 'community.lexicon.location.hthree', value: '8a2a1072b59ffff' },
        ],
        uris: [{ uri: 'https://example.com/tickets', name: 'Tickets' }, { uri: ' https://example.com/tickets' }, { uri: 'javascript:alert(1)' }],
      }),
    );
    expect(e).toMatchObject({
      name: 'ATmosphere meetup',
      mode: 'hybrid',
      status: 'cancelled',
      places: ['The Hall, 1 Main St, Portland', '45.5000, -122.6000', 'meet.example.com'],
      links: [{ uri: 'https://example.com/tickets', name: 'Tickets' }],
    });
  });

  it('survives a bare record', () => {
    const e = summarizeEvent(rec({ startsAt: 'soon', endsAt: '2026-03-01', mode: 'weird', uris: [null, 3] }));
    expect(e).toMatchObject({ name: 'Untitled event', startsAt: undefined, mode: undefined, places: [], links: [] });
  });
});

describe('placeLabel', () => {
  it('uses the country alone when that is all there is', () => {
    expect(placeLabel({ $type: 'community.lexicon.location.address', country: 'NZ' })).toBe('NZ');
    expect(placeLabel(null)).toBeUndefined();
    expect(placeLabel({ $type: 'community.lexicon.location.fsq', fsq_place_id: 'x', name: 'Café' })).toBe('Café');
  });
});

describe('eventWhen', () => {
  const now = new Date('2026-02-01T00:00:00Z');
  it('shows one day with a time range', () => {
    expect(eventWhen({ startsAt: '2026-03-14T19:00:00Z', endsAt: '2026-03-14T21:00:00Z' }, now, 'UTC')).toMatch(/Mar 14 · 7:00\s?–\s?9:00\sPM/);
  });
  it('shows both days, and the year when it is not this one', () => {
    const s = eventWhen({ startsAt: '2027-03-14T19:00:00Z', endsAt: '2027-03-16T15:00:00Z' }, now, 'UTC');
    expect(s).toMatch(/^Mar 14\s?–\s?16, 2027$/);
  });
  it('says when there is no date', () => {
    expect(eventWhen({}, now)).toBe('No date set');
  });
});

describe('eventWhere', () => {
  it('falls back to the mode', () => {
    expect(eventWhere(summarizeEvent(rec({ mode: 'community.lexicon.calendar.event#virtual' })))).toBe('Online');
    expect(eventWhere(summarizeEvent(rec({ mode: 'community.lexicon.calendar.event#hybrid', locations: [{ name: 'Hall', $type: 'community.lexicon.location.fsq' }] })))).toBe(
      'Hall and online',
    );
  });
});

describe('sortEvents', () => {
  const now = Date.parse('2026-06-01T00:00:00Z');
  const item = (uri: string, startsAt?: string, endsAt?: string): EventItem => ({
    uri,
    cid: 'c',
    mine: true,
    at: '',
    event: summarizeEvent(rec({ name: uri, startsAt, endsAt }, uri)),
  });
  it('puts upcoming soonest first, then undated, then past newest first', () => {
    const sorted = sortEvents(
      [
        item('old', '2025-01-01T00:00:00Z'),
        item('later', '2026-09-01T00:00:00Z'),
        item('undated'),
        item('recent', '2026-05-01T00:00:00Z'),
        item('soon', '2026-06-02T00:00:00Z'),
        // Started before now but still running: upcoming, not past.
        item('ongoing', '2026-05-31T00:00:00Z', '2026-06-03T00:00:00Z'),
      ],
      now,
    );
    expect(sorted.map((i) => i.uri)).toEqual(['ongoing', 'soon', 'later', 'undated', 'recent', 'old']);
    expect(isPast(sorted[4].event, now)).toBe(true);
  });
  it('keeps an event with no end on until the end of its day', () => {
    const e = item('x', '2026-06-01T10:00:00').event;
    expect(isPast(e, Date.parse('2026-06-01T11:00:00'))).toBe(false);
    expect(isPast(e, Date.parse('2026-06-02T00:30:00'))).toBe(true);
  });
});

describe('tidTime', () => {
  it('reads the time out of a record key', () => {
    // 2024-01-01T00:00:00Z in microseconds, shifted past the 10 clock-id bits.
    const micros = BigInt(Date.parse('2024-01-01T00:00:00Z')) * 1000n;
    let n = micros << 10n;
    let s = '';
    for (let i = 0; i < 13; i++) {
      s = '234567abcdefghijklmnopqrstuvwxyz'[Number(n & 31n)] + s;
      n >>= 5n;
    }
    expect(tidTime(s)).toBe('2024-01-01T00:00:00.000Z');
    expect(tidTime('self')).toBeUndefined();
  });
});

vi.mock('../atproto/identity', () => {
  const me = 'did:plc:me';
  const records: Record<string, { uri: string; cid: string; value: Record<string, unknown> }[]> = {
    'community.lexicon.calendar.event': [
      { uri: `at://${me}/community.lexicon.calendar.event/3aaaaaaaaaaa2`, cid: 'm', value: { name: 'Mine', createdAt: '2026-01-01T00:00:00Z' } },
    ],
    'community.lexicon.calendar.rsvp': [
      { uri: `at://${me}/community.lexicon.calendar.rsvp/1`, cid: 'r1', value: { subject: { uri: 'at://did:plc:o/community.lexicon.calendar.event/e1' }, status: 'community.lexicon.calendar.rsvp#interested', createdAt: '2026-02-01T00:00:00Z' } },
      // Later than r1 by the clock, though earlier as a string; and by handle.
      { uri: `at://${me}/community.lexicon.calendar.rsvp/2`, cid: 'r2', value: { subject: { uri: 'at://o.test/community.lexicon.calendar.event/e1' }, status: 'community.lexicon.calendar.rsvp#going', createdAt: '2026-03-01T00:00:00Z' } },
      { uri: `at://${me}/community.lexicon.calendar.rsvp/5`, cid: 'r5', value: { subject: { uri: 'at://did:plc:o/community.lexicon.calendar.event/e1' }, status: 'community.lexicon.calendar.rsvp#notgoing', createdAt: '2026-03-01T05:00:00+09:00' } },
      { uri: `at://${me}/community.lexicon.calendar.rsvp/6`, cid: 'r6', value: { subject: { uri: 'at://did:plc:o/events.smokesignal.calendar.event/old' } } },
      { uri: `at://${me}/community.lexicon.calendar.rsvp/3`, cid: 'r3', value: { subject: { uri: 'at://did:plc:o/community.lexicon.calendar.event/gone' }, createdAt: '2026-03-01T00:00:00Z' } },
      { uri: `at://${me}/community.lexicon.calendar.rsvp/4`, cid: 'r4', value: { subject: { uri: `at://${me}/community.lexicon.calendar.event/3aaaaaaaaaaa2` }, status: 'community.lexicon.calendar.rsvp#notgoing', createdAt: '2026-04-01T00:00:00Z' } },
    ],
  };
  return {
    resolveHandle: async (h: string) => (h === 'o.test' ? 'did:plc:o' : Promise.reject(new Error('no'))),
    listPublicRecords: async (_did: string, collection: string) => records[collection] ?? [],
    getPublicRecord: async (uri: string) => {
      if (uri.endsWith('/gone')) throw new Error('Record not found');
      return { uri, cid: 'o', value: { name: 'Theirs', startsAt: '2030-01-01T00:00:00Z' } };
    },
  };
});

describe('loadEventLibrary', () => {
  it('merges your events with the events you answered, latest answer winning', async () => {
    const { loadEventLibrary } = await import('./events');
    const { events, missing } = await loadEventLibrary('did:plc:me');
    expect(missing).toBe(1);
    expect(events.map((e) => [e.event.name, e.mine, e.rsvp, e.at])).toEqual([
      ['Theirs', false, 'going', '2026-03-01T00:00:00Z'],
      ['Mine', true, 'notgoing', '2026-04-01T00:00:00Z'],
    ]);
  });
});
