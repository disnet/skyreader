// @vitest-environment happy-dom
/**
 * Shared canvases end to end against a fake of the Spaces API: sharing a
 * canvas, opening it from a link as another member, and picking up each
 * other's changes by polling. Each account has its own repo on its own "PDS";
 * other members' layers are only readable with a signed space credential.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyCanvas, note, type CanvasRecord } from './model';
import { CANVAS_COLLECTION, SHARED_SPACE } from '../nsid';

const TIM = 'did:plc:tim';
const ALEX = 'did:plc:alex';
const SAM = 'did:plc:sam';

// --- the fake network ---------------------------------------------------------------

interface Space {
  authority: string;
  members: Set<string>;
  /** Each writer's layer and repo revision. */
  layers: Map<string, { value: unknown; rev: number }>;
}
const world = {
  spaces: new Map<string, Space>(),
  /** Records outside spaces, by `${did}|${collection}|${rkey}`, and personal spaces' records. */
  repo: new Map<string, unknown>(),
  rev: 0,
  /** Credentials handed out: token → space and key. */
  credentials: new Map<string, { space: string; key: string; holder: string }>(),
  delegations: new Map<string, { space: string; holder: string }>(),
  calls: [] as string[],
  /** Accounts whose PDS isn't answering. */
  down: new Set<string>(),
  /** Writers the owner's PDS hasn't heard from, so listWriters leaves them out. */
  unheard: new Set<string>(),
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (error: string, status = 400) => json({ error, message: error }, status);

function space(ref: string) {
  return world.spaces.get(ref);
}

/** What any account's session can do on its own PDS. */
function sessionFor(did: string) {
  return {
    did,
    handle: did.split(':').pop()!,
    sharing: true,
    privateCanvases: true,
    fetchHandler: async (path: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(path, 'https://pds.test');
      const nsid = url.pathname.replace('/xrpc/', '');
      const q = url.searchParams;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      world.calls.push(`${did} ${nsid}`);
      switch (nsid) {
        case 'com.atproto.space.createSpace': {
          const ref = `at:space/${did}/${body.spaceType}/${body.skey}`;
          if (world.spaces.has(ref)) return fail('SpaceAlreadyExists');
          if (body.policy.$type !== 'com.atproto.memberspace.policy') return fail('UnsupportedPolicy');
          world.spaces.set(ref, { authority: did, members: new Set(), layers: new Map() });
          return json({ space: ref });
        }
        case 'com.atproto.space.deleteSpace':
          world.spaces.delete(body.space);
          return json({});
        case 'com.atproto.memberspace.putMembers': {
          const s = space(body.space);
          if (!s || s.authority !== did) return fail('NotAuthorized', 403);
          for (const m of body.members) s.members.add(m.did);
          return json({});
        }
        case 'com.atproto.memberspace.removeMembers': {
          const s = space(body.space)!;
          for (const d of body.dids) {
            s.members.delete(d);
            s.layers.delete(d);
          }
          return json({});
        }
        case 'com.atproto.memberspace.listMembers': {
          const s = space(q.get('space')!)!;
          return json({ members: [...s.members].map((m) => ({ did: m, read: true, write: true })) });
        }
        case 'com.atproto.space.getDelegationToken': {
          const token = `deleg-${Math.random()}`;
          world.delegations.set(token, { space: q.get('space')!, holder: did });
          return json({ token });
        }
        case 'com.atproto.space.listSpaces': {
          const spaces = [...world.spaces.entries()].filter(([ref, s]) => ref.includes(`/${q.get('spaceType')}/`) && s.layers.has(did)).map(([ref]) => ({ space: ref }));
          return json({ spaces });
        }
        case 'com.atproto.space.getRecord':
        case 'com.atproto.space.putRecord':
        case 'com.atproto.space.deleteRecord': {
          const ref = q.get('space') ?? body.space;
          const repo = q.get('repo') ?? body.repo;
          if (repo !== did) return fail('RepoNotFound', 404);
          if (ref.includes(`/${SHARED_SPACE}/`)) {
            const s = space(ref);
            if (!s) return fail('SpaceNotFound', 404);
            if (s.authority !== did && !s.members.has(did)) return fail('AccountNotAuthorized', 403);
            if (nsid.endsWith('getRecord')) {
              const l = s.layers.get(did);
              return l ? json({ uri: `${ref}/${did}/${CANVAS_COLLECTION}/x`, cid: `c${l.rev}`, value: l.value }) : fail('RecordNotFound', 404);
            }
            if (nsid.endsWith('deleteRecord')) s.layers.delete(did);
            else s.layers.set(did, { value: body.record, rev: ++world.rev });
            return json({ uri: 'x', cid: `c${world.rev}` });
          }
          const key = `${did}|space|${q.get('rkey') ?? body.rkey}`;
          if (nsid.endsWith('getRecord')) return world.repo.has(key) ? json({ cid: 'c', value: world.repo.get(key) }) : fail('RecordNotFound', 404);
          if (nsid.endsWith('deleteRecord')) world.repo.delete(key);
          else world.repo.set(key, body.record);
          return json({ cid: `c${++world.rev}` });
        }
        case 'com.atproto.repo.listRecords':
        case 'com.atproto.space.listRecords':
          // Public and private canvases: none, here.
          return json({ records: [] });
        default:
          return fail(`Unexpected ${nsid}`, 501);
      }
    },
  };
}

/** Requests to other hosts: the space credential exchange and credentialed reads. */
async function netFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const host = url.hostname.replace(/\.pds\.test$/, '').replace(/-/g, ':'); // the account whose PDS this is
  const nsid = url.pathname.replace('/xrpc/', '');
  world.calls.push(`net ${host} ${nsid}`);
  if (world.down.has(host)) return fail('Unavailable', 503);
  if (nsid === 'com.atproto.space.authorizeSpaceSync') {
    const body = JSON.parse(String(init!.body));
    const d = world.delegations.get(body.delegationToken);
    world.delegations.delete(body.delegationToken);
    const s = space(body.space);
    if (!d || d.space !== body.space || !s || s.authority !== host) return fail('InvalidDelegationToken', 401);
    if (d.holder !== s.authority && !s.members.has(d.holder)) return fail('SpaceNotFound', 404);
    const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 600 }));
    const token = `h.${payload}.s${Math.random()}`;
    world.credentials.set(token, { space: body.space, key: body.credentialKey, holder: d.holder });
    return json({ credential: token });
  }
  const h = new Headers(init?.headers);
  const token = h.get('authorization')?.replace('Atproto-Space-Credential ', '') ?? '';
  const cred = world.credentials.get(token);
  const audience = h.get('atproto-space-audience');
  if (!cred || !h.get('signature')?.startsWith('sig=:') || !h.get('signature-input')?.includes('tag="atproto-space-credential"')) return fail('BadSpaceSignature', 401);
  const ref = url.searchParams.get('space')!;
  const s = space(ref);
  if (!s || cred.space !== ref) return fail('SpaceNotFound', 404);
  // The holder may have been removed since the credential was issued.
  if (cred.holder !== s.authority && !s.members.has(cred.holder)) return fail('CredentialRevoked', 401);
  if (nsid === 'com.atproto.space.listWriters') {
    if (audience !== s.authority || host !== s.authority) return fail('BadSpaceAudience', 401);
    return json({ repos: [...s.layers].filter(([repo]) => !world.unheard.has(repo)).map(([repo, l]) => ({ $type: 'com.atproto.space.defs#repoWrite', repo, repoRev: `r${l.rev}`, spaceRev: `s${l.rev}` })) });
  }
  if (nsid === 'com.atproto.space.listRecords') {
    const repo = url.searchParams.get('repo')!;
    if (audience !== repo || host !== repo) return fail('BadSpaceAudience', 401);
    const l = s.layers.get(repo);
    const rkey = ref.split('/').pop()!;
    return json({ records: l ? [{ collection: CANVAS_COLLECTION, rkey, cid: `c${l.rev}`, value: l.value }] : [] });
  }
  return fail(`Unexpected ${nsid}`, 501);
}

// --- who's signed in ------------------------------------------------------------------

let current = sessionFor(TIM);
vi.mock('../atproto/auth.svelte', () => ({
  auth: {
    get current() {
      return { status: 'signedIn', ...current, session: current };
    },
  },
  requireSession: () => ({ ...current, session: current }),
}));

const store = await import('./store.svelte');
const shared = await import('./shared');
const record = await import('./record');
const { sharedAuthority } = await import('./storage');
shared.net.fetch = netFetch as typeof fetch;
shared.net.resolvePds = async (did) => `https://${did.replace(/:/g, '-')}.pds.test`;

/** Sign in as someone else, as a fresh tab would. */
function as(did: string) {
  current = sessionFor(did);
}

/** Change another member's layer the way their app would: through the merge, as a save. */
function editAs(did: string, authority: string, rkey: string, change: (c: CanvasRecord) => void, when = new Date()) {
  const s = world.spaces.get(shared.sharedSpace(authority, rkey))!;
  const layers = [...s.layers].sort(([a], [b]) => (a === authority ? -1 : b === authority ? 1 : 0)).map(([d, l]) => ({ did: d, value: l.value }));
  const base = record.mergeLayers(layers, did);
  const next = JSON.parse(JSON.stringify(base)) as CanvasRecord;
  change(next);
  const prev = s.layers.get(did)?.value;
  s.layers.set(did, { value: JSON.parse(JSON.stringify(record.toRecord(next, when, prev, base, { texts: true, clientID: 1000 + world.rev }))), rev: ++world.rev });
}

async function shareTimsCanvas() {
  as(TIM);
  const c: CanvasRecord = { ...emptyCanvas('Plans'), nodes: [{ id: 'tim1', x: 0, y: 0, w: 200, h: 100, content: note('from Tim') }] };
  world.repo.set(`${TIM}|space|3kshared0000a`, record.toRecord(c));
  store.board.list = [{ rkey: '3kshared0000a', visibility: 'private', name: 'Plans', nodeCount: 1 }];
  await store.openCanvas('3kshared0000a', 'private');
  await store.setVisibility('shared');
  return '3kshared0000a';
}

beforeEach(() => {
  world.spaces.clear();
  world.repo.clear();
  world.calls = [];
  world.down.clear();
  world.unheard.clear();
  sharedAuthority.clear();
});
afterEach(async () => {
  await store.flushSave();
  store.board.rkey = null;
  store.board.canvas = null;
});

describe('sharing a canvas', () => {
  it('moves it into a member space of its own, under the same key', async () => {
    const rkey = await shareTimsCanvas();
    const s = world.spaces.get(`at:space/${TIM}/${SHARED_SPACE}/${rkey}`)!;
    expect(s).toBeTruthy();
    expect((s.layers.get(TIM)!.value as { nodes: { key: string }[] }).nodes.map((n) => n.key)).toEqual(['tim1']);
    expect(world.repo.has(`${TIM}|space|${rkey}`)).toBe(false);
    expect(store.board.visibility).toBe('shared');
    expect(store.board.list[0]).toMatchObject({ visibility: 'shared', authority: TIM });
  });

  it('won’t go back to being only yours', async () => {
    await shareTimsCanvas();
    await expect(store.setVisibility('private')).rejects.toThrow();
  });
});

describe('opening a shared canvas from its link', () => {
  it('shows the owner’s cards, marked as theirs, and adds your empty layer', async () => {
    const rkey = await shareTimsCanvas();
    await shared.addMembers({ session: current, did: TIM }, rkey, [ALEX]);
    as(ALEX);
    await store.openShared(TIM, rkey);
    expect(store.board.canvas!.name).toBe('Plans');
    expect(store.board.canvas!.nodes.map((n) => [n.id, n.by])).toEqual([['tim1', TIM]]);
    const s = world.spaces.get(shared.sharedSpace(TIM, rkey))!;
    expect(s.layers.get(ALEX)).toBeTruthy();
    expect(store.board.list.some((c) => c.rkey === rkey && c.authority === TIM)).toBe(true);
  });

  it('refuses someone who isn’t a member', async () => {
    const rkey = await shareTimsCanvas();
    as(SAM);
    await expect(store.openShared(TIM, rkey)).rejects.toThrow();
  });

  it('lists shared canvases you have a layer in', async () => {
    const rkey = await shareTimsCanvas();
    await shared.addMembers({ session: current, did: TIM }, rkey, [ALEX]);
    as(ALEX);
    await store.openShared(TIM, rkey);
    sharedAuthority.clear();
    const list = await store.loadCanvasList();
    expect(list.filter((c) => c.visibility === 'shared').map((c) => [c.rkey, c.authority])).toEqual([[rkey, TIM]]);
  });
});

describe('working together', () => {
  async function bothIn() {
    const rkey = await shareTimsCanvas();
    await shared.addMembers({ session: current, did: TIM }, rkey, [ALEX]);
    as(ALEX);
    await store.openShared(TIM, rkey);
    await store.flushSave();
    as(TIM);
    await store.openCanvas(rkey, 'shared');
    return rkey;
  }

  it('picks up another member’s new card and move when polling', async () => {
    const rkey = await bothIn();
    editAs(ALEX, TIM, rkey, (c) => {
      c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') });
      c.nodes[0].x = 40;
    });
    await store.pollShared();
    const nodes = store.board.canvas!.nodes;
    expect(nodes.map((n) => [n.id, n.by, n.x])).toEqual([
      ['tim1', undefined, 40],
      ['alex1', ALEX, 300],
    ]);
  });

  it('keeps your unsaved edits when other members’ changes come in, and saves only yours', async () => {
    const rkey = await bothIn();
    store.updateNode('tim1', { color: 'pink' });
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    await store.pollShared();
    expect(store.board.canvas!.nodes.find((n) => n.id === 'tim1')!.color).toBe('pink');
    expect(store.board.canvas!.nodes.map((n) => n.id)).toEqual(['tim1', 'alex1']);
    await store.flushSave();
    const mine = world.spaces.get(shared.sharedSpace(TIM, rkey))!.layers.get(TIM)!.value as { nodes: { key: string; color?: string }[] };
    expect(mine.nodes).toEqual([expect.objectContaining({ key: 'tim1', color: 'pink' })]);
  });

  it('writes your move of someone else’s card as a patch in your layer', async () => {
    const rkey = await bothIn();
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    await store.pollShared();
    store.moveNodes(['alex1'], 10, 0);
    await store.flushSave();
    const mine = world.spaces.get(shared.sharedSpace(TIM, rkey))!.layers.get(TIM)!.value as { patches?: { target: string; x?: number }[] };
    expect(mine.patches).toEqual([expect.objectContaining({ target: 'alex1', of: 'node', x: 310 })]);
    // And Alex sees it.
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    expect(store.board.canvas!.nodes.find((n) => n.id === 'alex1')!.x).toBe(310);
  });

  it('drops a removed member’s cards on the next poll', async () => {
    const rkey = await bothIn();
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    await store.pollShared();
    expect(store.board.canvas!.nodes).toHaveLength(2);
    await shared.removeMembers({ session: current, did: TIM }, rkey, [ALEX]);
    await store.pollShared();
    expect(store.board.canvas!.nodes.map((n) => n.id)).toEqual(['tim1']);
  });

  it('keeps syncing with everyone else when one member’s PDS is down', async () => {
    const rkey = await bothIn();
    await shared.addMembers({ session: current, did: TIM }, rkey, [SAM]);
    editAs(SAM, TIM, rkey, (c) => c.nodes.push({ id: 'sam1', x: 0, y: 300, w: 200, h: 100, content: note('from Sam') }));
    world.down.add(SAM);
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    await store.pollShared();
    expect(store.board.canvas!.nodes.map((n) => n.id)).toEqual(['tim1', 'alex1']);
    expect(store.board.syncWarning).toMatch(/one member’s/);
    world.down.clear();
    await store.pollShared();
    expect(store.board.canvas!.nodes.map((n) => n.id)).toEqual(['tim1', 'alex1', 'sam1']);
    expect(store.board.syncWarning).toBeNull();
  });

  it('warns on opening when the other members can’t be read', async () => {
    const rkey = await bothIn();
    world.down.add(TIM);
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    expect(store.board.syncWarning).toMatch(/Couldn’t read/);
  });

  it('won’t let someone else’s layer take over your cards by copying their keys', async () => {
    const rkey = await bothIn();
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    // Tim (the owner, whose layer is read first) writes a card under Alex's key.
    const s = world.spaces.get(shared.sharedSpace(TIM, rkey))!;
    const tims = s.layers.get(TIM)!.value as { nodes: { key: string }[] };
    s.layers.set(TIM, { value: { ...tims, nodes: [...tims.nodes, { key: 'alex1', x: 0, y: 0, w: 10, h: 10, content: note('mine now') }] }, rev: ++world.rev });
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    const n = store.board.canvas!.nodes.find((n) => n.id === 'alex1')!;
    expect([n.x, n.by]).toEqual([300, undefined]);
    store.updateNode('alex1', { x: 320 });
    await store.flushSave();
    const mine = s.layers.get(ALEX)!.value as { nodes: { key: string; x: number }[] };
    expect(mine.nodes.map((n) => [n.key, n.x])).toEqual([['alex1', 320]]);
  });

  it('won’t open a link to a second space under a shared canvas’s id', async () => {
    const rkey = await bothIn();
    as(SAM);
    await shared.createSharedSpace({ session: current, did: SAM }, rkey);
    await shared.addMembers({ session: current, did: SAM }, rkey, [TIM]);
    as(TIM);
    await expect(store.openShared(SAM, rkey)).rejects.toThrow(/another shared canvas/);
    expect(sharedAuthority.get(rkey)).toBe(TIM);
  });

  it('as the owner, reads members that listWriters leaves out', async () => {
    const rkey = await bothIn();
    world.unheard.add(ALEX);
    editAs(ALEX, TIM, rkey, (c) => c.nodes.push({ id: 'alex1', x: 300, y: 0, w: 200, h: 100, content: note('from Alex') }));
    await store.pollShared();
    expect(store.board.canvas!.nodes.map((n) => n.id)).toEqual(['tim1', 'alex1']);
  });

  it('merges two people typing in the same note at once', async () => {
    const rkey = await bothIn();
    // Tim types (not saved yet) while Alex types in the same note.
    store.updateNode('tim1', { content: note('from Tim, edited') });
    editAs(ALEX, TIM, rkey, (c) => (c.nodes[0].content = note('Hi from Tim')));
    await store.pollShared();
    await store.flushSave();
    const text = (c: CanvasRecord | null) => (c!.nodes[0].content as { text: string }).text;
    expect(text(store.board.canvas)).toBe('Hi from Tim, edited');
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    expect(text(store.board.canvas)).toBe('Hi from Tim, edited');
  });

  it('lets members find each other through the list the owner publishes', async () => {
    const rkey = await bothIn();
    await shared.addMembers({ session: current, did: TIM }, rkey, [SAM]);
    as(SAM);
    await store.openShared(TIM, rkey);
    editAs(SAM, TIM, rkey, (c) => c.nodes.push({ id: 'sam1', x: 0, y: 300, w: 200, h: 100, content: note('from Sam') }));
    await store.flushSave();
    world.unheard.add(SAM);
    // Tim's app publishes who the members are in his layer.
    as(TIM);
    await store.openCanvas(rkey, 'shared');
    await store.pollShared();
    await store.flushSave();
    const tims = world.spaces.get(shared.sharedSpace(TIM, rkey))!.layers.get(TIM)!.value as { members?: string[] };
    expect(tims.members).toEqual([ALEX, SAM]);
    // Alex never hears of Sam from listWriters, but reads Sam's layer anyway.
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    expect(store.board.canvas!.nodes.map((n) => n.id)).toContain('sam1');
  });

  it('polls quickly while someone else is working, and slows down when it’s quiet', async () => {
    const rkey = await bothIn();
    // Signing runs on WebCrypto, outside the fake clock: wait for each poll to finish.
    const after = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await store.pollSettled();
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await store.openCanvas(rkey, 'shared');
      const polls = () => world.calls.filter((c) => c.endsWith('listWriters')).length;
      const pollsOver = async (ms: number) => {
        const before = polls();
        for (let t = 0; t < ms; t += 1000) await after(1000);
        return polls() - before;
      };
      editAs(ALEX, TIM, rkey, (c) => (c.name = 'Quick'));
      expect(await pollsOver(30_000)).toBeGreaterThanOrEqual(8); // every 3s just after a change
      expect(store.board.canvas!.name).toBe('Quick');
      await pollsOver(3 * 60_000);
      expect(await pollsOver(60_000)).toBeLessThanOrEqual(5); // every 15s once it's quiet
    } finally {
      vi.useRealTimers();
    }
  });

  it('picks up a member’s change even when the owner’s PDS hasn’t heard of it yet', async () => {
    const rkey = await bothIn();
    const s = world.spaces.get(shared.sharedSpace(TIM, rkey))!;
    const rev = s.layers.get(ALEX)!.rev;
    editAs(ALEX, TIM, rkey, (c) => (c.name = 'Better plans'));
    s.layers.get(ALEX)!.rev = rev; // listWriters still reports the old revision
    await store.pollShared();
    expect(store.board.canvas!.name).toBe('Better plans');
  });

  it('lets anyone edit a comment, merging two people’s edits to it', async () => {
    const rkey = await bothIn();
    editAs(ALEX, TIM, rkey, (c) => (c.nodes[0].notes = [{ id: 'n1', text: 'Alex says' }]));
    await store.pollShared();
    // Tim edits Alex's comment (not saved yet) while Alex edits it too.
    store.updateAttachedNote('tim1', 'n1', 'Alex says hi');
    editAs(ALEX, TIM, rkey, (c) => (c.nodes[0].notes![0].text = 'Alex says:'));
    await store.pollShared();
    await store.flushSave();
    expect(store.board.canvas!.nodes[0].notes).toEqual([{ id: 'n1', text: 'Alex says: hi', by: ALEX }]);
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    expect(store.board.canvas!.nodes[0].notes).toEqual([{ id: 'n1', text: 'Alex says: hi' }]);
  });

  it('leaving takes your layer out; deleting as the owner removes the space', async () => {
    const rkey = await bothIn();
    as(ALEX);
    await store.openCanvas(rkey, 'shared');
    await store.deleteCanvas(rkey, 'shared');
    expect(world.spaces.get(shared.sharedSpace(TIM, rkey))!.layers.has(ALEX)).toBe(false);
    as(TIM);
    await store.openCanvas(rkey, 'shared');
    await store.deleteCanvas(rkey, 'shared');
    expect(world.spaces.has(shared.sharedSpace(TIM, rkey))).toBe(false);
  });
});

describe('space credentials', () => {
  it('signs with a P-256 key named by its did:key', async () => {
    const { generateSpaceSigningKey, signatureHeaders } = await import('../atproto/spaceCredential');
    const key = await generateSpaceSigningKey();
    expect(key.did).toMatch(/^did:key:zDn[1-9A-HJ-NP-Za-km-z]+$/);
    const h = await signatureHeaders(key, 'Atproto-Space-Credential tok', TIM);
    expect(h['signature-input']).toBe('sig=("authorization" "atproto-space-audience");tag="atproto-space-credential"');
    expect(h.signature).toMatch(/^sig=:[A-Za-z0-9+/]+=*:$/);
    expect(h['atproto-space-audience']).toBe(TIM);
  });

  it('only sends low-S signatures, which still verify', async () => {
    const { signatureHeaders } = await import('../atproto/spaceCredential');
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const key = { privateKey: pair.privateKey, did: 'did:key:test' };
    const half = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n / 2n;
    for (let i = 0; i < 24; i++) {
      const h = await signatureHeaders(key, `Atproto-Space-Credential tok${i}`, TIM);
      const sig = Uint8Array.from(atob(h.signature.slice(5, -1)), (c) => c.charCodeAt(0));
      const s = BigInt('0x' + Array.from(sig.slice(32), (b) => b.toString(16).padStart(2, '0')).join(''));
      expect(s <= half).toBe(true);
      const base = [`"authorization": Atproto-Space-Credential tok${i}`, `"atproto-space-audience": ${TIM}`, `"@signature-params": ${h['signature-input'].slice(4)}`].join('\n');
      const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, new TextEncoder().encode(base));
      expect(ok).toBe(true);
    }
  });
});
