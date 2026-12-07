import { cloudflareTest } from '@cloudflare/vitest-pool-workers';
import { defineConfig, type Plugin } from 'vitest/config';

// Test ES256 key pair for OAuth confidential client testing
// This key is ONLY for testing - production uses a secret managed via wrangler secret
const TEST_CLIENT_SIGNING_KEY = JSON.stringify({
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
  d: 'jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI',
  kid: 'test-key-001',
});

// Every test file gets its own Miniflare runtime, and each is disposed when the
// file ends. Now and then one dispose never settles: the workerd process stays
// up, vitest waits on it forever, and the run hangs after every test has passed
// (a release run sat 24 minutes like that; PR #917's ran for an hour). vitest
// gives the worker's own stop no timeout, so this gives it one. A runtime that
// won't go is left behind, and vitest's exit takes it down with the process.
const STOP_TIMEOUT_MS = 30_000;
function boundedPoolWorkerStop(): Plugin {
  return {
    name: 'skyreader:bounded-pool-worker-stop',
    configureVitest({ project }) {
      const runner = project.config.poolRunner;
      if (!runner) return;
      const createPoolWorker = runner.createPoolWorker;
      runner.createPoolWorker = (options) => {
        const worker = createPoolWorker(options);
        const stop = worker.stop.bind(worker);
        worker.stop = () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              console.warn(
                `[vitest] a test runtime didn't stop within ${STOP_TIMEOUT_MS / 1000}s; leaving it behind`
              );
              resolve();
            }, STOP_TIMEOUT_MS);
            timer.unref();
          });
          return Promise.race([stop(), timeout]).finally(() => clearTimeout(timer));
        };
        return worker;
      };
    },
  };
}

// vitest-pool-workers 0.22 dropped the `/config` entrypoint and the
// `test.poolOptions.workers` block: the integration is a Vite plugin now, and the
// config itself is a plain `defineConfig`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        bindings: {
          CLIENT_SIGNING_KEY: TEST_CLIENT_SIGNING_KEY,
          // Pin the ambient vars the suite depends on. Without these, tests
          // inherit wrangler.toml's PRODUCTION values in CI and whatever the
          // developer's .dev.vars says locally — so the same test can pass in
          // one place and fail in the other.
          //
          // FEED_PROXY_URL pointed at the live Fly proxy in CI, and the save
          // path extracts article content through it inside ctx.waitUntil.
          // waitOnExecutionContext blocks on that, so a slow proxy (it is
          // known-overloaded) blew the 5s test timeout and took the whole
          // file's isolated storage down with it. A refused port fails
          // instantly and keeps unit tests off the network entirely; any test
          // that needs a proxy response stubs fetch itself.
          FEED_PROXY_URL: 'http://127.0.0.1:1',
          // Assertions hardcode the production linkblog base, which only held
          // on a machine with no .dev.vars.
          LINKBLOG_PUBLIC_URL: 'https://linkblogs.skyreader.app',
          // The Dev Log's author is watched and reconciled like a subscribed one;
          // left set, every cron test would walk a real PDS. Tests that need it
          // pass their own env (test/notifications.spec.ts).
          DEV_LOG_PUBLICATION: '',
          // Polar billing: fixed test values so the webhook signature tests and
          // checkout handler don't depend on the developer's .dev.vars. The
          // secret is an opaque string (its UTF-8 bytes are the HMAC key — see
          // services/polar.ts); checkout tests stub fetch, so the token never
          // leaves the process.
          POLAR_WEBHOOK_SECRET: 'test-polar-webhook-secret',
          POLAR_PRODUCT_ID: 'prod-test',
          POLAR_ACCESS_TOKEN: 'polar-test-token',
          ZOTERO_KEY_SECRET: 'test-zotero-key-secret',
          USERINPUT_API_URL: 'https://userinput.test',
          USERINPUT_SPACE_DID: 'did:plc:skyreaderfeedback',
          USERINPUT_SPACE_RKEY: '3mobgsd6d5n27',
          // Newsletters on, so the inbound-email and inbox routes are exercised.
          NEWSLETTER_EMAIL_DOMAIN: 'inbox.test',
          // Uploaded PDFs post to the extractor directly; tests stub fetch.
          PDF_EXTRACTOR_URL: 'https://pdf-extractor.test',
          PDF_EXTRACTOR_SECRET: 'test-extract-secret',
        },
      },
    }),
    // After cloudflareTest, whose configureVitest installs the pool it wraps.
    boundedPoolWorkerStop(),
  ],
  test: {
    setupFiles: ['./test/setup.ts'],
    // vitest 4's `vi.spyOn` returns the *existing* mock when a method is already
    // spied, instead of wrapping it in a fresh one. Without a restore between
    // tests, a second `vi.spyOn(x, 'y')` in the same file hands back the previous
    // test's spy, call history and all — so `not.toHaveBeenCalled()` sees the
    // earlier test's calls. Restoring after each test is what the suite always
    // assumed.
    restoreMocks: true,
  },
});
