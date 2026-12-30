import type { Page } from '@playwright/test';

// A small neighbourhood of shared collections. One is a public Semble collection,
// read through the backend, with who reads along from Constellation and profiles
// from the Bluesky appview. None of that is in the e2e stack, so every hop is
// answered here, for the tests and the docs' pictures.

const ROOMS_PDS = 'https://pds.docs-shots.example';
export const SEMBLE_DID = 'did:plc:4vjd3fe2cgzq5d24j4f3zvar';
export const CLUB_DID = 'did:plc:docsshotsclub';
export const CLUB = `at://${CLUB_DID}/network.cosmik.collection/3docsshotsclub`;

// Cover art as inline SVG so the shots are deterministic and need no network.
export const swatch = (bg: string, fg: string, glyph: string) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">` +
      `<rect width="120" height="120" fill="${bg}"/>` +
      `<text x="60" y="78" font-family="Georgia,serif" font-size="56" fill="${fg}" text-anchor="middle">${glyph}</text>` +
      `</svg>`
  );

const avatar = (bg: string, initial: string) =>
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">` +
      `<rect width="80" height="80" fill="${bg}"/>` +
      `<text x="40" y="52" font-family="system-ui,sans-serif" font-size="36" fill="#fff" text-anchor="middle">${initial}</text>` +
      `</svg>`
  );

// Collections by rkey: the four the app suggests (real rkeys, so FEATURED_ROOM_URIS
// resolves) plus the club.
const COLLECTIONS: Record<string, { name: string; description: string }> = {
  '3munguoqf5x25': {
    name: 'How We Read Now',
    description: 'Essays on attention, screens, and what reading is becoming.',
  },
  '3mungyyxm2w2p': {
    name: 'Tools for Thought',
    description: 'Notation, memory, and the machines that hold them.',
  },
  '3munh3tsvbf2l': {
    name: 'The Open Web',
    description: 'Feeds, protocols, and publishing without a landlord.',
  },
  '3munh5zxdih2t': {
    name: 'The Craft',
    description: 'Writing about writing, for people who do it.',
  },
  '3docsshotsclub': {
    name: 'Slow Reading Club',
    description: 'One long essay a week, read together. No hurry.',
  },
};

const PEOPLE: Record<string, { handle: string; displayName: string; avatar: string }> = {
  [SEMBLE_DID]: { handle: 'semble.so', displayName: 'Semble', avatar: avatar('#2c5282', 'S') },
  [CLUB_DID]: {
    handle: 'mpage.example.com',
    displayName: 'M. Page',
    avatar: avatar('#7b341e', 'M'),
  },
  'did:plc:docsshotsjl': {
    handle: 'jlector.example.com',
    displayName: 'J. Lector',
    avatar: avatar('#276749', 'J'),
  },
  'did:plc:docsshotses': {
    handle: 'estacks.example.com',
    displayName: 'E. Stacks',
    avatar: avatar('#1f2933', 'E'),
  },
  'did:plc:docsshotsrq': {
    handle: 'rquire.example.com',
    displayName: 'R. Quire',
    avatar: avatar('#553c9a', 'R'),
  },
};

// Who is reading along where. The seeded reader follows J. Lector and E. Stacks.
const READ_ALONGS: Record<string, string[]> = {
  [CLUB]: [CLUB_DID, 'did:plc:docsshotsjl', 'did:plc:docsshotses', 'did:plc:docsshotsrq'],
  [`at://${SEMBLE_DID}/network.cosmik.collection/3mungyyxm2w2p`]: ['did:plc:docsshotsrq'],
  [`at://${SEMBLE_DID}/network.cosmik.collection/3munguoqf5x25`]: ['did:plc:docsshotsjl'],
  [`at://${SEMBLE_DID}/network.cosmik.collection/3munh5zxdih2t`]: ['did:plc:docsshotsrq', CLUB_DID],
  [`at://${SEMBLE_DID}/network.cosmik.collection/3munh3tsvbf2l`]: ['did:plc:docsshotsrq'],
};

const CLUB_ITEMS = [
  {
    url: 'https://commonplace.example.com/annotation-thinking',
    title: 'Annotation is thinking',
    author: 'A. Reader',
    description:
      'Writing in the margins is not a record of reading. It is the reading, slowed down enough to notice itself.',
    image: swatch('#1f2933', '#f5f7fa', '¶'),
    readCount: 3,
    addedBy: CLUB_DID,
  },
  {
    url: 'https://slowweb.example.com/against-skimming',
    title: 'What we lose when we skim',
    author: 'J. Lector',
    description:
      'Skimming optimizes for coverage. Understanding optimizes for collisions between ideas, and collisions take time.',
    image: swatch('#7b341e', '#fff5f0', '§'),
    readCount: 2,
    addedBy: 'did:plc:docsshotsjl',
  },
  {
    url: 'https://commonplace.example.com/personal-libraries',
    title: 'A field guide to personal libraries',
    author: 'E. Stacks',
    description:
      'What a shelf arranged by memory can do that a database cannot, and where the database quietly wins.',
    image: swatch('#2c5282', '#ebf4ff', '†'),
    readCount: 1,
    addedBy: 'did:plc:docsshotses',
  },
  {
    url: 'https://slowweb.example.com/paper-and-glass',
    title: 'Reading on paper, reading on glass',
    author: 'M. Page',
    description:
      'The screen is winning on convenience. The interesting question is what paper still knows that software has not learned.',
    image: swatch('#276749', '#f0fff4', '‡'),
    readCount: 0,
    addedBy: CLUB_DID,
  },
];

export const TOOLS = `at://${SEMBLE_DID}/network.cosmik.collection/3mungyyxm2w2p`;

/** `along`: who's on each, as it stands. `read`, `added`: what the reader did. */
export async function stubSharedWorld(page: Page, selfDid: string) {
  const self = {
    handle: 'reader.example.com',
    displayName: 'A. Reader',
    avatar: avatar('#0066cc', 'A'),
  };
  const person = (did: string) => (did === selfDid ? self : PEOPLE[did]);
  const readAlongRecords = (did: string) =>
    Object.keys(along)
      .filter((subject) => along[subject].includes(did))
      .map((subject, i) => ({
        uri: `at://${did}/app.skyreader.reading.readAlong/3docsshots${i}`,
        value: { subject, createdAt: '2026-09-01T12:00:00.000Z' },
      }));
  // The seeded reader is on Tools for Thought already, and only looks at the club.
  const along = Object.fromEntries(Object.entries(READ_ALONGS).map(([k, v]) => [k, [...v]]));
  along[TOOLS].unshift(selfDid);

  // DID → PDS, for every account the page resolves.
  await page.route('https://plc.directory/**', (route) =>
    route.fulfill({
      json: {
        service: [
          { id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: ROOMS_PDS },
        ],
      },
    })
  );

  // Own readAlong records, read off a PDS (the seeded user's is bsky.social).
  await page.route('**/xrpc/com.atproto.repo.listRecords?*', (route) => {
    const url = new URL(route.request().url());
    const repo = url.searchParams.get('repo') ?? '';
    const collection = url.searchParams.get('collection');
    if (collection !== 'app.skyreader.reading.readAlong')
      return route.fulfill({ json: { records: [] } });
    return route.fulfill({ json: { records: readAlongRecords(repo) } });
  });

  // Collection records, for the index rows' names and descriptions.
  await page.route('**/xrpc/com.atproto.repo.getRecord?*', (route) => {
    const url = new URL(route.request().url());
    const rkey = url.searchParams.get('rkey') ?? '';
    const meta = COLLECTIONS[rkey];
    if (!meta) return route.fulfill({ status: 404, json: { error: 'RecordNotFound' } });
    return route.fulfill({ json: { uri: '', cid: '', value: meta } });
  });

  // Constellation: who is reading along.
  await page.route('https://constellation.microcosm.blue/links/distinct-dids?*', (route) => {
    const target = new URL(route.request().url()).searchParams.get('target') ?? '';
    return route.fulfill({ json: { linking_dids: along[target] ?? [] } });
  });

  // Bluesky appview: profiles and the follow graph.
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles?*', (route) => {
    const actors = new URL(route.request().url()).searchParams.getAll('actors');
    return route.fulfill({
      json: {
        profiles: actors.flatMap((did) => {
          const p = person(did);
          return p ? [{ did, ...p }] : [];
        }),
      },
    });
  });
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?*', (route) => {
    const did = new URL(route.request().url()).searchParams.get('actor') ?? '';
    const p = person(did);
    return p ? route.fulfill({ json: { did, ...p } }) : route.fulfill({ status: 404, json: {} });
  });
  await page.route('https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?*', (route) =>
    route.fulfill({
      json: {
        follows: ['did:plc:docsshotsjl', 'did:plc:docsshotses'].map((did) => ({
          did,
          ...PEOPLE[did],
        })),
      },
    })
  );

  // Favicons: the rows fall back to a letter mark without one, so give every
  // domain the same quiet glyph rather than asking Google.
  await page.route('https://www.google.com/s2/favicons?*', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#e2e8f0"/><circle cx="16" cy="16" r="6" fill="#4a5568"/></svg>`,
    })
  );

  // The backend's read of a collection, and joining and leaving one.
  const read = new Set<string>();
  const added: Record<string, unknown>[] = [];
  await page.route('**/api/rooms?uri=*', (route) => {
    const uri = new URL(route.request().url()).searchParams.get('uri') ?? '';
    const rkey = uri.split('/').pop()!;
    if (uri !== CLUB && uri !== TOOLS)
      return route.fulfill({ status: 404, json: { error: 'not found' } });
    const items = uri === CLUB ? CLUB_ITEMS : CLUB_ITEMS.slice(1, 3);
    return route.fulfill({
      json: {
        uri,
        provider: 'semble',
        ownerDid: uri === CLUB ? CLUB_DID : SEMBLE_DID,
        ...COLLECTIONS[rkey],
        canAdd: uri === CLUB,
        open: uri === CLUB,
        complete: true,
        items: [
          ...items.map((item, i) => ({
            ...item,
            readCount: item.readCount + (read.has(item.url) ? 1 : 0),
            urlNormalized: item.url,
            itemType: 'network.cosmik.card',
            addedAt: new Date(Date.UTC(2026, 7, 20 + i)).toISOString(),
            readByMe: read.has(item.url),
          })),
          ...(uri === CLUB ? added : []),
        ],
      },
    });
  });
  await page.route('**/api/rooms/join**', (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      const uri = new URL(request.url()).searchParams.get('uri') ?? '';
      return route.fulfill({ json: { joined: Boolean(along[uri]?.includes(selfDid)) } });
    }
    const { collectionUri: uri } = request.postDataJSON();
    along[uri] = (along[uri] ?? []).filter((did) => did !== selfDid);
    if (request.method() === 'POST') along[uri].unshift(selfDid);
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/rooms/read', (route) => {
    read.add(route.request().postDataJSON().url);
    return route.fulfill({ json: { success: true } });
  });
  await page.route('**/api/rooms/items', (route) => {
    const { url, title } = route.request().postDataJSON();
    const item = {
      url,
      urlNormalized: url,
      itemType: 'network.cosmik.card',
      title: title ?? url,
      addedAt: new Date().toISOString(),
      addedBy: selfDid,
      readCount: 0,
      readByMe: false,
    };
    added.push(item);
    return route.fulfill({ json: { item } });
  });
  return { along, read, added };
}
