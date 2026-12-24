import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://canvas.test';

type Files = Record<string, Response | (() => Promise<Response>)>;
const page = (asset: string) => new Response(`<script src="${asset}"></script>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
const script = (text: string) => new Response(text, { headers: { 'content-type': 'text/javascript' } });
const icon = () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });

/** Cache storage, shared by the workers of one test as a browser would. */
let store: Map<string, Map<string, Response>>;
let network: Files;
const path = (r: string | { url: string }) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).pathname;

const caches = {
  open: async (name: string) => {
    const files = store.get(name) ?? store.set(name, new Map()).get(name)!;
    return { put: async (r: string, res: Response) => void files.set(path(r), res), match: async (r: string) => files.get(path(r))?.clone() };
  },
  keys: async () => [...store.keys()],
  delete: async (name: string) => store.delete(name),
  match: async (r: string | { url: string }) => [...store.values()].map((f) => f.get(path(r))).find(Boolean)?.clone(),
};

async function fetchStub(r: string | { url: string }): Promise<Response> {
  const hit = network[path(r)];
  if (!hit) throw new TypeError('Failed to fetch');
  return typeof hit === 'function' ? hit() : hit.clone();
}

/** Run sw.js as one build's worker. */
function worker(build: string, assets: string[]) {
  const on: Record<string, (e: unknown) => void> = {};
  const self = {
    addEventListener: (type: string, fn: (e: unknown) => void) => (on[type] = fn),
    skipWaiting: () => {},
    clients: { claim: async () => {} },
    location: { origin: ORIGIN },
  };
  const source = SOURCE.replace('__BUILD__', build).replace('self.__ASSETS__', JSON.stringify(assets));
  new Function('self', 'caches', 'fetch', source)(self, caches, fetchStub);
  const lifecycle = (type: string) => {
    let done: Promise<unknown> = Promise.resolve();
    on[type]({ waitUntil: (p: Promise<unknown>) => (done = p) });
    return done;
  };
  return {
    install: () => lifecycle('install'),
    activate: () => lifecycle('activate'),
    /** The worker's answer, or undefined when it leaves the request to the browser. */
    get(p: string, { mode = 'cors', method = 'GET' } = {}) {
      let answer: Promise<Response> | undefined;
      on.fetch({ request: { url: new URL(p, ORIGIN).href, mode, method }, respondWith: (r: Promise<Response>) => (answer = r) });
      return answer;
    },
  };
}

const text = async (r: Promise<Response> | undefined) => (await r!).text();
const navigate = { mode: 'navigate' };

beforeEach(() => {
  store = new Map();
  network = { '/icons/icon-512.svg': icon(), '/': page('/assets/a.js'), '/assets/a.js': script('a') };
});

async function installed(build = 'one', asset = '/assets/a.js') {
  const sw = worker(build, [asset]);
  await sw.install();
  await sw.activate();
  return sw;
}

describe('service worker', () => {
  it('opens any address from the kept shell when the network fails', async () => {
    const sw = await installed();
    network = {};
    expect(await text(sw.get('/shared/did:web:a.example/3k', navigate))).toContain('/assets/a.js');
    expect(await text(sw.get('/assets/a.js'))).toBe('a');
    expect(await text(sw.get('/icons/icon-512.svg'))).toBe('<svg/>');
  });

  it('prefers the network for pages, so a deploy shows on the next open', async () => {
    const sw = await installed();
    network['/'] = page('/assets/b.js');
    expect(await text(sw.get('/', navigate))).toContain('/assets/b.js');
  });

  it('opens the shell when the server errors or stalls', async () => {
    const sw = await installed();
    network['/'] = new Response('down', { status: 503 });
    expect(await text(sw.get('/', navigate))).toContain('/assets/a.js');
    vi.useFakeTimers();
    network['/'] = () => new Promise(() => {});
    const stalled = text(sw.get('/', navigate));
    await vi.advanceTimersByTimeAsync(4000);
    vi.useRealTimers();
    expect(await stalled).toContain('/assets/a.js');
  });

  it('refuses to install half a build, or a page from another one', async () => {
    network['/assets/a.js'] = page('/assets/a.js');
    await expect(worker('one', ['/assets/a.js']).install()).rejects.toThrow('/assets/a.js');
    network = { '/icons/icon-512.svg': icon(), '/': page('/assets/old.js'), '/assets/a.js': script('a') };
    await expect(worker('one', ['/assets/a.js']).install()).rejects.toThrow('another build');
    expect(store.size).toBe(0);
  });

  it('keeps the previous build for windows still open on it, and no older', async () => {
    await installed();
    for (const x of ['b', 'c']) {
      network = { '/icons/icon-512.svg': icon(), '/': page(`/assets/${x}.js`), [`/assets/${x}.js`]: script(x) };
      await installed(x, `/assets/${x}.js`);
    }
    expect([...store.keys()]).toEqual(['canvas-shell-b', 'canvas-shell-c']);
  });

  it('counts a build that was rolled back to as the newest', async () => {
    for (const x of ['a', 'b', 'a', 'c']) {
      network = { '/icons/icon-512.svg': icon(), '/': page(`/assets/${x}.js`), [`/assets/${x}.js`]: script(x) };
      await installed(x, `/assets/${x}.js`);
    }
    expect([...store.keys()]).toEqual(['canvas-shell-a', 'canvas-shell-c']);
  });

  it('leaves everything else to the browser', async () => {
    const sw = await installed();
    expect(sw.get('/api/unfurl?url=x')).toBeUndefined();
    expect(sw.get('https://pds.example/xrpc/x')).toBeUndefined();
    expect(sw.get('/', { mode: 'navigate', method: 'POST' })).toBeUndefined();
  });
});
