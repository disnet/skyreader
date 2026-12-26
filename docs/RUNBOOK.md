# Skyreader Operations Runbook

What's watching Skyreader, what each signal means, and what to do when one fires.

Scope note: this covers **Phases 0–4** of the observability plan — external
checks, dead-man's switches, error tracking, post-deploy smoke checks, structured
logs with request-id correlation, the admin ops panel and its trend history,
client-side error reports, and the SLOs and alert policy the thresholds answer to.

The operating principle: **silence means healthy**. Every alert below is
outage-class by construction. If one fires without requiring action, fix or delete
it rather than learning to ignore it.

---

## 1. What's instrumented

| Surface                     | Signal                                | Where it lives                                      |
| --------------------------- | ------------------------------------- | --------------------------------------------------- |
| Backend Worker              | `GET /api/health`                     | Shallow: status, version, timestamp. No deps.       |
| Backend Worker              | `GET /api/health/deep`                | D1 + feed proxy 503; poller reported. Secret-gated. |
| Backend Worker              | Sentry (`@sentry/cloudflare`)         | Exceptions from `fetch`, `scheduled`, DO alarm.     |
| Backend Worker              | Structured logs (Workers Logs)        | One JSON object per event, keyed by `requestId`.    |
| Backend cron (every minute) | Heartbeat ping (`HEARTBEAT_URL`)      | Dead-man's switch; also guards the firehose.        |
| Feed proxy                  | `GET /health`                         | Status, version, cached feed count. No auth.        |
| Feed proxy                  | `GET /stats`                          | Cache freshness, per-feed errors, ingest backlog.   |
| Feed proxy                  | Sentry (`@sentry/bun`)                | Route escapes, warmer failures.                     |
| Feed proxy warmer           | Heartbeat ping (`WARM_HEARTBEAT_URL`) | Dead-man's switch for the warm loop.                |
| Backend cron (every minute) | `system_status` rows (D1)             | Cron liveness, poller lag, proxy cache stats.       |
| Backend cron (hourly)       | `metrics_snapshots` rows (D1)         | One trend point per hour, pruned at 90 days.        |
| Admin dashboard             | Ops tiles + 30-day sparklines         | The same rows, rendered. No token, works locally.   |
| Frontend PWA                | `POST /api/telemetry/error`           | Sampled client errors, forwarded to Sentry.         |
| Frontend PWA                | `POST /api/telemetry/vitals`          | Sampled field vitals → daily histograms (§4c).      |
| Frontend PWA                | Settings → Diagnostics                | On-device state. Sent nowhere; read by a human.     |
| All deploys                 | `scripts/smoke-check.mjs`             | Post-deploy assertion against production.           |

Deliberately absent: per-user client telemetry (no page views, no session replay,
no third-party SDK in the browser bundle), distributed tracing, and log shipping.
See "Non-goals" in the plan — each was considered and declined, not overlooked.
The one relaxation, made on purpose: **aggregate** field vitals (§4c) — three
numbers per sampled page view that only ever increment daily histogram buckets,
so no report and nothing about a reader is stored.

---

## 2. External checks to configure

These are **configuration, not code** — they live in the monitoring vendor's
console. Reproduce them exactly from this list.

Recommendation: use **one** vendor for both uptime checks and heartbeats. Better
Stack does both on its free tier (verify current limits when you sign up), which
keeps this to a single account instead of an uptime service plus Healthchecks.io.
Any Healthchecks.io-style ping URL works for the heartbeats — the backend and
proxy just GET whatever URL you give them.

### Uptime checks

| Check         | URL                                           | Interval | Alert on               |
| ------------- | --------------------------------------------- | -------- | ---------------------- |
| API (shallow) | `https://api.skyreader.app/api/health`        | 60s      | 2 consecutive failures |
| API (deep)    | `https://api.skyreader.app/api/health/deep`   | 5 min    | 2 consecutive non-200  |
| App           | `https://skyreader.app`                       | 60s      | 2 consecutive failures |
| Linkblogs     | `https://linkblogs.skyreader.app`             | 5 min    | 2 consecutive failures |
| Feed proxy    | `https://skyreader-feed-proxy.fly.dev/health` | 60s      | 2 consecutive failures |
| Admin         | `https://skyreader-admin.pages.dev`           | 5 min    | 2 consecutive failures |

Read the admin row narrowly: that host is behind Cloudflare Access, so an
unauthenticated probe gets a `200` sign-in page and reports healthy even when the
app itself is broken. It catches Cloudflare being down and nothing else. Give the
prober an Access service token if you want it to mean more.

The deep check needs the header `X-Health-Secret: <HEALTH_CHECK_SECRET>`. It
returns **503 with a per-dependency breakdown** when a dependency users read
through is down, so it alerts on its own status code — no response-body assertion
needed.

`checks.poller` is reported in that breakdown but **deliberately does not affect
the status code**. A wedged firehose delays PDS-mirrored subscriptions and new
standard.site documents; feeds, the timeline and every read path are served from
D1 and the Fly crawler, so no reader is affected and there is nothing to do about
it at 3am. Per §8 that makes it warning-class, which is what `firehose_lag_high`
already is — folding it into the 503 paged the whole team for it anyway, and at a
tighter threshold (5 min) than the Sentry alert it was deliberately kept quieter
than (15 min).

So the body and the status code answer different questions, and a stale poller
reads **`200` with `"status": "degraded"`**: `status` still grades all three
dependencies for whoever is reading the body, while only D1 and the feed proxy
decide the code. Keep the uptime check asserting on the **code**; a body assertion
on `status` would put the page straight back.

"2 consecutive failures" everywhere: a single failed probe is usually the prober,
not us.

Alert delivery: email **and** phone push. An alert nobody sees is not an alert.

### Heartbeat (dead-man's) checks

| Check          | Period | Grace | Meaning when it fires                                         |
| -------------- | ------ | ----- | ------------------------------------------------------------- |
| `backend-cron` | 1 min  | 5 min | The every-minute cron stopped firing or is failing every run. |
| `proxy-warmer` | 1 min  | 5 min | The feed-proxy warm loop wedged or the machine is down.       |

Staging's cron runs every **5** minutes (`*/5 * * * *`, to save CPU on an environment
with almost no traffic), so a staging `backend-cron` check needs a 5-minute period and a
grace of about 15 minutes. The admin's staging tiles scale their staleness thresholds to
the cadence on their own. A JetstreamPoller that dies in staging can sit dead for up to
5 minutes before the next `/start` revives it.

Create each check, copy its ping URL, and set it as a secret (below). The backend
pings **only after a clean run**, so "cron throws every minute" reads the same as
"cron never fired" — both are outages.

### Sentry issue alert

| Project             | Filter                                                   | Threshold             | Action               |
| ------------------- | -------------------------------------------------------- | --------------------- | -------------------- |
| `skyreader-backend` | `tags[source]:client tags[kind]:preload_recovery_failed` | 3 events in 5 minutes | Email and phone push |

Use a three-event threshold because `kind` arrives through a deliberately public
endpoint and is therefore forgeable. A cluster still catches a broken deploy
quickly without letting one anonymous POST page the operator.

**Scope every Sentry rule to `environment: production`.** Staging and production
share one project and are separated only by the `SENTRY_ENVIRONMENT` tag, so a rule
without that condition pages you for an environment nobody is relying on. Staging
errors stay visible in the issue stream; they just don't ring.

---

## 3. Secrets and variables

### Backend (`npx wrangler secret put <NAME>`, per environment)

| Name                   | Required        | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SENTRY_DSN`           | no              | Error reporting. Unset ⇒ reporting is a silent no-op.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `HEARTBEAT_URL`        | no              | Cron dead-man ping URL. Unset ⇒ no ping (correct for local/dev).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `HEALTH_CHECK_SECRET`  | no              | Gates `/api/health/deep`. Unset ⇒ the endpoint 503s, by design.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POLAR_ACCESS_TOKEN`   | no              | Polar API. Unset ⇒ billing off: checkout 503s.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POLAR_WEBHOOK_SECRET` | no              | Polar webhook signing. Unset ⇒ the webhook fails closed (500).                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PDF_EXTRACTOR_SECRET` | for PDF uploads | Same value as the pdf-extractor Worker's `EXTRACT_SECRET`. Unset ⇒ `POST /api/saved/pdf` answers 503; PDFs saved by link (via the proxy) are unaffected.                                                                                                                                                                                                                                                                                                                                |
| `ZOTERO_KEY_SECRET`    | for Zotero sync | Seals readers' Zotero API keys in D1 (`utils/secret-box.ts`); make it with `openssl rand -base64 32`. Unset ⇒ connecting Zotero answers 503 and syncs fail closed. Changing it makes every reader reconnect Zotero.                                                                                                                                                                                                                                                                     |
| `SIGNIN_ALLOWLIST`     | staging only    | Handles and/or DIDs allowed to sign in, comma- or space-separated (`services/signin-allowlist.ts`). Every other account is turned away at the OAuth callback. Logins are refused before the consent screen and sign-up is refused outright. Prefer DIDs: a handle entry admits whoever holds that handle at the time. Sessions and app passwords that already exist keep working until they expire. Set it with `--env staging`; production ignores it, and unset ⇒ anyone may sign in. |

The two `POLAR_*` secrets are **per Polar org, and the orgs differ per
environment**: production uses the live org, staging a separate sandbox one
(`POLAR_SERVER` in `wrangler.toml` picks which host the SDK talks to). Setting a
production token on staging authenticates against the wrong catalog and every
checkout 502s. Set them with `--env staging` and see [`POLAR_SETUP.md`](../POLAR_SETUP.md).

Uploaded PDFs also need the `SAVED_FILES` R2 bucket to exist before the deploy that
binds it (`npx wrangler r2 bucket create skyreader-saved-files`, and
`skyreader-saved-files-staging`); `PDF_EXTRACTOR_URL` is a plain var in `wrangler.toml`.

`SENTRY_ENVIRONMENT` is a plain var in `wrangler.toml` (`production` / `staging`).
`GIT_COMMIT_SHA` is passed by CI at deploy time (`--var GIT_COMMIT_SHA:<sha>`); a
manual `wrangler deploy` will report `version: "dev"`, which is worth knowing when
a smoke check fails right after a hand deploy.

### Feed proxy (`fly secrets set <NAME>=...`)

| Name                   | Required | Purpose                                                                                                                                                                                                                          |
| ---------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PDF_EXTRACTOR_SECRET` | for PDFs | Same value as the pdf-extractor Worker's `EXTRACT_SECRET` (`npx wrangler secret put EXTRACT_SECRET [--env staging]` in `pdf-extractor/`). Unset or mismatched ⇒ every PDF save fails with `pdf: true`; web pages are unaffected. |
| `SENTRY_DSN`           | no       | Already provisioned by `fly ext sentry create`.                                                                                                                                                                                  |
| `WARM_HEARTBEAT_URL`   | no       | Warmer dead-man ping URL.                                                                                                                                                                                                        |
| `WEB_BOT_AUTH_KEY`     | no       | Crawler's private Ed25519 JWK (Web Bot Auth). Same value on both apps; unset ⇒ fetches are unsigned. `bun run keygen:web-bot-auth`; see `feed-proxy/README.md` "Crawler identity".                                               |

`GIT_COMMIT_SHA` is a Docker build arg passed by CI, surfaced on `/health`.

### GitHub Actions (repo secrets)

| Name            | Required     | Notes                                                                                                                                                                      |
| --------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RELEASE_TOKEN` | for releases | Fine-grained token on this repo with Contents: read and write. `release.yml` publishes with it because a release made with the built-in token triggers no deploy workflow. |

### Releasing

Production ships when a GitHub release is published: every `*-deploy.yml` runs its
`deploy-production` job on `release: published`. Don't tag by hand; run the
**Release** workflow (Actions → Release → Run workflow, or `gh workflow run release.yml`).
It refuses unless every package's staging deploy is green on that package's latest change
(`scripts/check-staging.sh`), then publishes a release named for today's date in UTC (`v2026.10.19`, then
`v2026.10.19.2` …) with notes listing the PRs merged since the last one. Nothing reads
the version; deploys, Sentry and the smoke checks key on the commit SHA. A failed staging
deploy blocks it until that run is re-run green, or a manual dispatch of it passes.

### Sentry account ownership

The proxy's DSN was provisioned by Fly's Sentry integration
(`fly ext sentry create`), which creates a project in a **Fly-managed org**.
Before pointing the backend at the same org, confirm it's one you control and can
add projects to. If it isn't: create your own Sentry org, make two projects
(`skyreader-backend`, `skyreader-feed-proxy`), and re-point the proxy — it's one
secret (`fly secrets set SENTRY_DSN=...`), no code change.

Both runtimes run **errors-only** (`tracesSampleRate: 0`). The backend additionally
disables the SDK's Fetch integration: it wraps every outbound call (PDS, feed
proxy, DID resolution) to produce spans we've turned off, and it measurably slowed
a background extraction fetch (124ms → ~17s in `backend/test/xrpc.spec.ts`). If a
future need for outbound breadcrumbs comes up, re-enable it deliberately and
re-measure.

Both runtimes report through a `reportError()` wrapper
(`backend/src/observability/sentry.ts`, `feed-proxy/src/instrument.ts`) rather
than calling the SDK at call sites, so swapping vendors — GlitchTip is
API-compatible, or a hand-rolled envelope POST — is a one-file change per runtime.

---

## 4. Alert inventory and response

### `API (shallow)` down

**Means:** the Worker isn't serving. Everything is down for everyone.
**Check:** Cloudflare status page, then `npx wrangler tail` for a crash loop, then
Sentry for a spike.
**Fix:** if a deploy caused it, re-run the previous successful deploy workflow
(the smoke check should have caught it — see why it didn't).

### `API (deep)` returning 503

**Means:** the Worker is up but a dependency isn't. The body says which:

```json
{ "status": "degraded", "checks": { "database": {...}, "poller": {...}, "feedProxy": {...} } }
```

- `database.ok = false` → D1 is unavailable or slow (>3s). Check Cloudflare status.
- `feedProxy.ok = false` → see below.

Only those two decide the status code, so `poller.ok = false` is never why this
is 503ing — a stale poller alone returns `200 degraded`. For that one see
`jetstream_alarm_stuck` below.

**First question on a `feedProxy` timeout: did anything else fail?** This alert
has a known false-positive shape — the proxy answers `/health` in ~10ms, but the
whole check (DNS + TCP + TLS out of Cloudflare's network, then the round trip)
has a fat tail. Before 2026-09-19 the proxy leg had a 3000ms budget against a
measured p99 of 2543ms, so a healthy proxy tripped it a few times an hour. Now it
gets 8000ms (`FEED_PROXY_TIMEOUT_MS` in `backend/src/routes/health.ts`), sized
off that distribution.

Check the Worker's 5xx by route over the alerting window before touching
anything:

```
$workers.event.response.status >= 500, group by $metadata.trigger
```

If `GET /api/health/deep` is the ONLY route with 5xx, no reader was affected —
timeline and feed reads come from D1, and the proxy-backed paths (`/api/extract`,
feed discovery, `warmFeedIntoArchive`, the `/api/v2/feeds/fetch` pull-through)
would have failed alongside it if the proxy were genuinely gone. Treat it as a
latency event and go to the proxy, not the Worker.

**The signature to rule out first: an event-loop stall on the proxy.** It is
single-threaded, so a long synchronous SQLite burst makes it accept connections
and then answer none of them — which looks exactly like "the proxy is down" for
the duration, and then clears on its own. The 2026-09-19 case was the 5-minutely
crawl-set pull rewriting all ~2,100 rows of the crawl set (and two indexes over
`last_requested_at`) in one transaction: **20-25s of dead air, every 5 minutes**,
producing bursts of consecutive 503s that resolved before anyone looked.

To confirm one, probe `/health` from outside on a short budget while tailing the
proxy, and line the two up:

```bash
while :; do curl -s -o /dev/null --max-time 3 \
  -w "$(date -u +%H:%M:%S) ttfb=%{time_starttransfer} code=%{http_code}\n" \
  https://skyreader-feed-proxy.fly.dev/health; sleep 5; done
fly logs -a skyreader-feed-proxy
```

A stall reads as several consecutive `code=000` whose TLS handshake still
completed quickly — the socket is accepted, the handler never runs — ending at
the instant the blocking task logs its completion line. That last detail is the
diagnosis: whatever prints when the stall ends is what caused it.

`Crawl set: N feed(s) registered, M written` is instrumented for exactly this.
**`M` should sit near zero in steady state** — a few tens of rows per cycle is
normal and expected, since refresh deadlines are jittered per feed so the set
comes due a handful at a time rather than all at once. A cycle that writes most
of the set means the no-op fast path in `registerCrawlFeeds` has stopped working
and the stalls are back. A cold start or a fresh volume writes the whole set
once; that is the one benign case.

### `backend-cron` heartbeat missed

**Means:** the every-minute cron stopped firing or failed. **The JetstreamPoller
only stays alive because this cron pings it**, so a dead cron takes the firehose
with it within minutes.
**Check:** Sentry for `source: cron` events (they carry the failing `phase` tag);
`npx wrangler tail` for `[Cron]` lines.
**Fix:** confirm the trigger still exists in `wrangler.toml` (`crons = ["* * * * *"]`, or
`"*/5 * * * *"` in staging)
and redeploy. Cloudflare has occasionally dropped triggers on failed deploys.

If the failing phase is `poller-start`, with errors reading `JetstreamPoller /start
timed out after 10000ms` (or `internal error; reference = …` when the stub fails
fast) and `ops-metrics:poller-status` failing alongside, the JetstreamPoller object
itself is wedged on Cloudflare's side. On 2026-10-22 that ran 02:29–03:28 UTC: each
alarm was killed at the 15-minute wall limit, and it recovered on its own with no
deploy. Each poller call gives up after `POLLER_PING_TIMEOUT_MS` (10s), so a wedged
run costs about 20s instead of hanging. There is nothing to fix in our code. Confirm
the DO namespace's `internalError` count in the Workers analytics, and wait for it
to clear.

### `proxy-warmer` heartbeat missed

**Means:** the warm loop wedged or the machine is down. Feeds go stale within the
hour, and user requests start blocking on upstream fetches.
**Check:** `fly status`, `fly logs -a skyreader-feed-proxy`, `/health`.
**Fix:** `fly machine restart <id>`. **Never `fly scale count`** — the proxy is a
deliberate singleton (SQLite on a per-machine volume, in-process firehose and
coalescing maps); a second machine means a split-brain cache. See the invariant
comment in `feed-proxy/fly.toml`.

### `Feed proxy` uptime check down

Same as above. A singleton has no failover; the alert exists to make the manual
restart fast, not to prevent the outage.

### App / Linkblogs / Admin down

**Means:** Cloudflare Pages isn't serving that project.
**Check:** the Pages dashboard for the project's latest deployment.
**Fix:** roll back to the previous deployment in the dashboard, or re-run the
deploy workflow.

### `jetstream_alarm_stuck` (Sentry exception, `phase: alarm-stuck`)

**Means:** the every-minute `/start` ping found the poller's alarm scheduled for a
time more than **2 minutes in the past** and re-armed it. The poller had stopped;
it is running again by the time you read this.

**Why it happens:** the alarm handler writes `last_alarm_start`, runs the cycle,
and reschedules in a `finally`. If the invocation is terminated out from under us
— an object reset, an eviction — that `finally` never runs and nothing our
try/catch can see is raised. The alarm stays pending in Cloudflare's scheduler
with a time in the past, and until this check existed `/start` read any non-null
`getAlarm()` as healthy and pinged past it every minute. Recovery then waited on
Cloudflare's own delivery: on 2026-09-10 that took **16 minutes**.

**Check:** the event's `overdueMs` says how long the stall ran. In `/status` (and
in the deep-health body) `cycleUnfinished: true` is the fingerprint of a cycle
killed mid-flight: a start marker older than two alarm intervals with no matching
end. A cycle simply running right now does not set it. Note it only holds while
the poller is still wedged — once the re-arm lands, the next completed cycle
writes an end marker and the flag clears, so an absent flag after recovery says
nothing. Read it live during a stall, not after the fact; `overdueMs` on the event
is the durable record.

**Fix:** none needed for a single event; the re-arm _is_ the fix and it caps a
stall at one cron tick. What warrants action is **frequency**: several a day means
cycles are dying rather than Cloudflare being slow. Look for what the cycle was
doing — `event = jetstream_poll` durations trending up, D1 `object to be reset`
errors, or a subrequest budget being exhausted — rather than at the alarm.

**Does not page.** It is a Sentry issue, not a phone call: by the time it fires
the poller is already running again.

### `firehose_lag_high` (Sentry message, not an exception)

**Means:** the poller's `app.skyreader.feed.subscription` stream has gone more than
**15 minutes** without being confirmed current. Either it can't keep up or it can't
reach Jetstream at all, so subscription records written on a user's PDS (another
device, another Atmospheric app) stop reaching Skyreader. Their feed list quietly
stops converging.

This alert is about the **subscriptions** stream only. The poller also drains a
`site.standard.document` stream (documents came back to the DO from the proxy), and
it is measured and alerted separately — see `documents_stream_lag_high` below. One
stream stuck while the other is healthy is exactly what a shared number would hide.

Lag is time since the most recent **proof** the stream was current, from either of
two one-sided signals (see `streamLagMs` in
`backend/src/durable-objects/jetstream-poller.ts`): a cycle that drained to idle,
or a cursor holding a recent event. Whichever is more recent wins, because each
signal is blind to a traffic pattern the other catches. Cursor age alone measures
how busy the collection is — staging showed a 36h "lag" against a poller doing
clean 3s cycles, since nobody had written that collection in 36h. Drains alone
measure how bursty it is — a collection busy enough that no 2s gap lands inside the
8s poll window never exits idle while being perfectly caught up. A stream that is
genuinely behind, or a Jetstream that can't be reached, has neither signal, and the
number climbs. The raw cursors stay on the DO's `/status` for debugging.

Sent by the every-minute cron with a fixed fingerprint, so it's **one issue, not
one per minute**: first crossing, then a reminder every 30 minutes while it lasts.
Recovery is silent by design — the admin's Firehose Lag tile goes green and
`event = firehose_lag_recovered` appears in the logs.

**Check:** first the event's `diagnosis` tag, which reads the last cycle's socket
(`diagnoseStream` in `backend/src/observability/ops-metrics.ts`; the raw exit is in
`extra.exit`):

- `stalled`: the last finished cycle is more than two minutes old, so the poller has
  stopped cycling. This is the poller, not Jetstream: see `jetstream_alarm_stuck`
  above, and redeploy if the next cron tick doesn't revive it.
- `unreachable`: the socket never opened within the ~2s idle window. Usually Jetstream
  is down or unreachable from Cloudflare. Confirm with **Is it Jetstream?** below
  before ruling the poller out: a handshake Jetstream rejects (an over-long URL, or
  rate limiting) looks the same from here.
- `behind`: it read for the whole poll window, or up to the apply cap, so it is
  draining a backlog. Watch the number fall.
- `dropped`: it opened and then got closed or errored. Usually Jetstream again, but
  check `jetstream_poll` for errors.
- `silent`: the cycle drained, or read its whole poll window, with nothing past the
  stored cursor. On the document stream that's an unfiltered cycle with no commit
  past it; on the subscriptions stream, not even an identity frame (they arrive about
  25 a second). Either way Jetstream isn't delivering: run **Is it Jetstream?**, and
  for documents see `documents_stream_lag_high`.
- `caught-up`: the last cycle drained, which marks the stream current, so this
  shouldn't arrive with a lag alert. If it does, the caught-up write failed; look for
  `Error recording ... caught-up time` in the logs.
- `unknown`: no socket ran. The cycle threw before connecting (look for
  `jetstream_poll_failed`), or the poller is on a build from before the field.

The subscriptions socket filters only by collection, so every account's identity
and account frames ride it and its cursor follows them. It stops on 2s without a
commit only when that cursor is within 5 minutes of now (`replayNearNow`); further
back the quiet is Jetstream pausing mid-replay, and the cycle reads on to
`poll-timeout`. Only an idle stop with something past the cursor marks the stream
current. A cycle that ends far from now with nothing past its cursor, or whose
instance never opens, closes or errors with the cursor unmoved, moves the stream to the next instance in `JETSTREAM_HOSTS`, 5s earlier,
exactly as the document stream does (see `documents_stream_lag_high`); that logs
`subscriptions_jetstream_switched`, and `subscriptionsHost` in `jetstream_poll` says
which instance a cycle read. Before this, a cursor parked before a hole in an
instance's record (like 2026-12-07's) would idle out every cycle and be marked
current, so the alert never fired while subscription changes stopped arriving.

Then the Ops panel (Firehose Lag, Last Poll, Poll Errors), then
`event = jetstream_poll` in Workers Logs (`subscriptionsExit` / `subscriptionsOpened`
per cycle). `durationMs` at the 8s poll timeout with
events processing means the stream is delivering faster than one cycle can drain;
a short `durationMs` with lag still climbing means cycles are ending without ever
connecting, which is Jetstream being unreachable. Cross-check the poller's
`/status` cursors: a cursor pinned in the past while events process is a real
backlog, and one at the live edge points at the drain signal instead.
**Fix:** usually none — a backlog after a Jetstream outage drains on its own; watch
that the number is falling. If it's flat or growing over 30 minutes, redeploy the
backend to recycle the DO (it resumes from its stored cursor, so nothing is lost).

**Is it Jetstream?** Two quick tells. First, if staging lags by the same amount at
the same time, the cause is upstream: the two pollers are separate objects, and they
only share Jetstream. Second, replay from before the lag began and look for a
hole in Jetstream's own data. Identity and account events reach every subscriber
whatever the collection filter, several a second network-wide, so a gap of minutes
means Jetstream had no data for that stretch:

```bash
node -e '
const from = Date.parse(process.argv[1]) * 1000, iso = (us) => new Date(us / 1000).toISOString();
for (const h of ["jetstream1.us-east", "jetstream2.us-east", "jetstream1.us-west", "jetstream2.us-west"]) {
  const ws = new WebSocket(`wss://${h}.bsky.network/subscribe?wantedCollections=app.skyreader.feed.subscription&cursor=${from}`);
  let prev = from, gaps = [];
  ws.onerror = (e) => console.log(h, "error", e.message);
  ws.onmessage = (e) => { const t = JSON.parse(e.data).time_us; if (prev && t - prev > 60e6) gaps.push(iso(prev) + " -> " + iso(t)); prev = t; };
  setTimeout(() => { ws.close(); console.log(h, "reached", iso(prev), "gaps", gaps); }, 8000);
}' 2026-10-22T21:00:00Z
```

On 2026-10-22 this showed every instance empty from about 21:29 to 22:19 UTC (us-west
from 21:04), and prod and staging lagged together to within a minute. No
poller change or redeploy can help with that, and failing over to another instance
wouldn't have either. The backlog drained on its own once Jetstream had data again.

### `documents_stream_lag_high` (Sentry message)

**Means:** the poller's `site.standard.document` stream (plus its
`app.standard-reader.collection` sidecar) has gone more than **15 minutes** without
being confirmed current. New posts from standard.site / Leaflet publications stop
appearing for their subscribers; nothing else is affected, and every document
already in D1 keeps serving.

Same threshold, same lag definition and the same fingerprint-once behaviour as
`firehose_lag_high`, decided independently. Two states are deliberately **not**
alerts: an ingest paused with `documents_ingest_enabled = '0'` (its lag climbs by
construction, and the tile says "Paused"), and an empty subscribed-author set
(nothing to be behind on, so the stream marks itself caught up).

One difference from `firehose_lag_high`: only an **unfiltered** cycle can mark the
document stream current. With the author filter on (URL params, or an
`options_update` frame past 150 authors), Jetstream sends nothing while it scans the
firehose for the next watched author's commit, and the cursor only moves when a
commit arrives. From a cursor hours back that scan outlasts the poller's 2s idle
check (about 9s for 80 minutes of firehose, measured 2026-12-06), so a filtered
cycle ends quiet with the cursor where it started, whether it is current or hours
behind. That was the stall on 11-19 (2.2h), 11-24 (22.5h) and 12-06 (11h+), all
`documentsReceived: 1`, `documentsAdvancedMs: 0`, `documentsExit: idle`; it was
first read as Jetstream not delivering, but Jetstream replayed those windows fine.

So any cycle that doesn't prove the stream current is followed by one with **no**
author filter (`documentsUnfiltered: true` in `jetstream_poll`, `unfiltered` on the
alert's log line and `extra`). It reads every author's documents, about ten a minute
across the network, so its cursor walks through the gap; the per-event check still
writes only watched authors, and a skipped event costs no queries. It proves the
stream current when it drains idle with its cursor within 5 minutes of now
(`DOCUMENT_FRESH_CURSOR_MS`), and the next cycle goes back to the filter. In steady
state the two alternate, on staging as on production, and a backlog keeps every
cycle unfiltered until it's gone (about 55 minutes of stream per 8s window). So
`silent` (an unfiltered cycle with nothing past its cursor) means Jetstream isn't
delivering: run **Is it Jetstream?**. `behind` with `exit: idle` is a drain that went
quiet without proving the stream current (almost always a filtered one); watch
`documentsAdvancedMs`. Nothing is lost while
Jetstream still holds the gap (about 36h); past that the start of the gap is gone
from the stream, and the cron's reconcile relists authors to fill it in.

An unfiltered cycle also stops on a quiet socket only near now
(`documentIdleMayEnd`). Every account's identity and account frames ride it, about
25 a second, so the newest frame's time says where the replay is; while that is more
than 5 minutes back, 2s of quiet is Jetstream pausing mid-replay and the cycle reads
on to `poll-timeout`. On 2026-12-07 jetstream2.us-east recorded nothing from about
16:22:10 to 16:24 UTC, and replaying across that hole goes quiet for about 2s. A
cursor parked just before it replayed one event and stopped idle every cycle, for 8
hours in both environments (`documentsReceived: 1`, `documentsAdvancedMs: 0`,
diagnosed `silent`), until a replay happened to cross it in under 2s. Crossing it
took anywhere from 2s to 14s, and jetstream1.us-east has the same hole, so reading
longer isn't enough on its own. When an unfiltered cycle ends with its cursor unmoved,
nothing of ours left undone, and its newest frame still far from now, the next cycle
reads from the next instance in `JETSTREAM_HOSTS` (us-east, then us-west,
alternating), with the cursor 5s earlier because each instance stamps its own times.
A cycle whose instance never opens, or closes or errors, with the cursor unmoved
switches the same way. A run of switches rewinds once, not 5s each time. That logs
`documents_jetstream_switched` (`reason: stalled` or `unreachable`), and
`documentsHost` in `jetstream_poll` says which instance a cycle read. The stream
stays on the new instance until it fails too.
A run of switches means Jetstream itself is in trouble: run **Is it Jetstream?**.

**Check:** the event's `diagnosis` tag first, read exactly as for
`firehose_lag_high` above (`unreachable` means Jetstream, so run **Is it
Jetstream?** there). Then the Ops panel's **Document Stream Lag** and **Document
Ingest** tiles, then `event = jetstream_poll` in Workers Logs — `documentsProcessed`,
`documentsCapped`, `documentsAuthors`, and the drain's progress: `documentsReceived`
vs `documentsHandled` (on `poll-timeout`, received past handled is backlog the 8s
window didn't reach), `documentsAdvancedMs` (stream time the cursor moved; a stream
that is behind needs more than the wall time between cycles) and
`documentsSlowestHandleMs`. The same numbers ride the Sentry event's `extra`. A
drain working through one big same-timestamp `applyWrites` group legitimately shows
`documentsAdvancedMs: 0` for a few cycles; a steady `documentsProcessed` with
`documentsAdvancedMs` at 0 for many cycles is a drain going round in place. A cycle capping every minute is the next
alert, not this one. `documentsAuthors: 0` with lag climbing means no subscription
rows carry `source_type = 'atproto.documents'`, which is a data problem, not a
stream problem.
**Fix:** usually none — a backlog drains at up to the apply cap per minute. If it's
flat over 30 minutes, redeploy the backend to recycle the DO; it resumes from its
stored cursor.

### `documents_cap_saturated` (Sentry message)

**Means:** ten consecutive poll cycles stopped on the per-cycle apply cap. One or
two capped cycles is a burst draining exactly as designed; ten in a row is a
sustained flood — most likely a **subscribed** author dumping thousands of
documents, which the server-side DID filter passes by design.

Nothing is lost while this lasts: the cursor is carried at the last applied event,
so the backlog keeps draining a capful per cycle, and the per-author 100-row cap
bounds what any single author can cost in storage. The risk it flags is the
document stream monopolising cycles while a flood lasts.

**Check:** who is writing — `event = documents_apply_cap_hit` for the streak, and

```sql
SELECT author_did, COUNT(*) FROM documents_v2
WHERE indexed_at > (unixepoch() - 3600) * 1000
GROUP BY author_did ORDER BY 2 DESC LIMIT 5;
```

**Fix:** if it's a legitimate large publisher, raise the cap
(`sync_state.documents_apply_cap`) and let it drain. If it's abuse, pause ingest
(§4e) and unsubscribe/park the author before resuming — the subscriptions stream
and document reads are untouched either way.

`documents_apply_cap_hit` also carries `cappedBy`. `apply-cap` is the tunable
bound above. `query-budget` means the cycle ran out of D1 queries first, which
raising the cap will not change: its events were costlier than the usual one
statement apiece — many distinct authors in one cycle, or publications whose
metadata had to be resolved cold. That drains too, just at fewer events per cycle.

### `ingest_push_failing` (Sentry message, proxy project)

**Means:** the proxy's push into D1 has failed **3 times in a row** (~3.5 min with
the 30s-doubling backoff), or failed once with a 4xx other than 429, which a retry
of the same request can't change. A failed push acknowledges nothing, so the next
attempt resends the **same** lowest dirty rows: until this clears, no feed's new
items reach readers — the whole outbox is queued behind that batch, not just the
feed in it. One issue (fingerprint `ingest-push-failing`), first crossing then a
reminder every 30 minutes while it lasts; recovery is a `Ingest push recovered`
log line.

**Check:** the event's `status` tag and `extra.batch` (`firstSeq`–`lastSeq`,
`items`, `bytes`), then:

- `413` — the batch is over the Worker's 8 MB ingest cap (Workers Logs
  `event = ingest_payload_too_large` has the size). The pusher sizes batches to
  4 MB (`PUSH_BODY_BUDGET_BYTES`), so this means that invariant broke; inspect the
  rows in the reported seq range on the proxy volume.
- `401` — `PROXY_SECRET` on the proxy and `FEED_PROXY_SECRET` on the Worker
  disagree (usually a rotation half-done).
- `5xx` or `network` — the Worker or D1 is down or slow; check `API (deep)` and
  the `d1Ms` on `ingest_items` log lines.

**Fix:** match the cause above. A restart doesn't help a `4xx` — the same rows are
selected again on boot. Nothing is lost while it lasts; the backlog drains on its
own once pushes succeed (watch `/stats` → `ingest.pending` fall).

**Does not page** (§8): email. Readers see a quiet feed, not an error.

### `item_body_put_failed` (Sentry message, backend)

**Means:** R2 writes of over-cap item bodies are failing
(`routes/item-bodies.ts`). Ingest carries on — the items land in D1 without a
stored body, and readers fall back to extracting the page when they open one —
so this is degraded, not down. At most one event per isolate per 10 minutes; every
failing request also logs `event = item_body_put_failed` with the count.

**Check:** the R2 dashboard and Cloudflare status; that the `ITEM_BODIES` binding
still points at an existing bucket.

**Fix:** once R2 recovers, new items store normally. Items ingested during the
outage have no stored body — re-push them with the backfill in
`docs/plans/D1_FEED_TIMELINE.md` (out-of-row bodies) if they matter.

### `source: client` errors after a deploy

**Means:** the browser is throwing. One report is a user with an extension or a
flaky network; a cluster sharing one `appVersion` tag minutes after a deploy is
the deploy.

Reports are **sampled at 10%** in the client, so treat counts as a tenth of
reality (`sampleRate` rides along on every event for exactly this reason). The
`kind` tag says which channel caught it:

| `kind`                    | Caught by                            | What it usually means                                                                              |
| ------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `render`                  | SvelteKit `handleError`              | A route failed to load or render.                                                                  |
| `uncaught`                | `window.onerror`                     | An exception outside a framework boundary.                                                         |
| `rejection`               | `unhandledrejection`                 | A promise nobody caught — often a failed API call.                                                 |
| `preload_recovery_failed` | The stale-chunk guard, tripped twice | **The deploy bricked the PWA.** See below.                                                         |
| `article_open_failed`     | Opening an unsaved article (rooms)   | `/api/extract` failing for reasons other than a site's block: the proxy, a timeout, a rate limit.  |
| `delta_page_cap`          | Saved updates                        | A sync used its whole page budget with more to come: a big re-stamp, or a cursor going in circles. |
| `delta_cursor_stuck`      | Saved updates or the read delta      | **A full page kept its cursor.** Never sampled. See below.                                         |

**A cluster of `preload_recovery_failed` events is the one to page on.** It means
clients asked for a chunk from their own build, didn't get it, reloaded once to
recover, and then failed again — so the page is stuck and the user's only remedy
is clearing storage. It is **never sampled away**. Its usual cause is a build
whose immutable assets stopped being served (`scripts/retain-immutable-assets.mjs`
retention expired or was skipped) while old tabs were still open.
**Fix:** re-deploy the frontend, which republishes the current build's assets; if
reports name an old `appVersion`, extend asset retention rather than chasing the
client.

**Any `delta_cursor_stuck` is a bug**: a delta endpoint handed back the cursor it
was asked from, so that client asks for the same page on every load and first
load slows with nothing thrown (#922). The server reports its own side as
**"Delta page did not advance its cursor"** (fingerprint `delta-cursor-stuck` +
route, `deltaRoute` tag), checked on the cursor as it goes back over the wire
(`reportIfCursorStuck` in `backend/src/utils/delta-cursor.ts`); that one carries
the reader's DID, which client reports never do. `delta_page_cap` alone is
usually a catch-up after a big re-stamp; a steady stream of it across many
`appVersion`s after a migration that re-stamps saves is the one to look at.

**Check:** Sentry `source: client`, grouped by `kind` + message; then
`event = client_error` in Workers Logs for the same window (the log line carries
`path`, `appVersion` and `sampleRate`). Note that stack frames come from a
minified client bundle — the message and the path are the useful parts, and the
issue is grouped on them for that reason.

What never reaches either place: query strings (stripped in the browser and again
on the server), request bodies, and anything about the user beyond the DID already
attached to their session. See `backend/src/routes/telemetry.ts`.

### Sentry error spike

Triage by tag: `source` is one of `fetch`, `cron`, `jetstream-poller`, `route`,
`warmer`. Backend events carry the release (`GIT_COMMIT_SHA`), so "did this start
with the last deploy?" is answerable directly in Sentry.

Every backend event also carries a `requestId` tag and, when the request was
authenticated, the user's DID. Copy the id into Workers Logs to get the whole
request — see below.

### `D1 DB is overloaded` bursts

Several issues at the same second, from different cron phases
(`documents-reconcile`, `zotero-sync`, `ops-metrics:*`, …), are one event: the
cron fires at a fixed second each minute and trips over a D1 that something else
already filled. The cron is the victim. Find the cause in Workers Logs in the ten
seconds before the burst: sort `event:request` lines by `durationMs` and
`d1Ms`. In December 2026 it was a Google Reader app syncing a ~360-feed library,
firing three window-building calls at once (see `routes/greader.ts`: the calls
take turns, and read from D1 replicas).

Google Reader API reads go to D1 read replicas when `D1_REPLICA_READS` is
`"true"` (wrangler.toml) and the database has read replication on (D1 →
Settings). A request line's `d1ReplicaTrips` counts the timed round trips
(`greader_unread_count`, `greader_stream_rank`) a replica answered; calls that
write start on the primary. To send those reads back to the primary, set the var to `"false"` and
deploy: that's immediate, while turning replication off takes up to a day.

---

## 4a. Reading the logs

Backend logs are **objects, not sentences**: Workers Logs indexes the fields of an
object passed to `console.*` but treats a string as opaque text. Every line from an
instrumented path carries `level`, `event`, and — inside a request, cron run, or
poll cycle — a `requestId`, plus `route` and `did` when known.

Query patterns that pay for themselves:

| Question                         | Filter                                          |
| -------------------------------- | ----------------------------------------------- |
| Everything about one failure     | `requestId = <id from Sentry or X-Request-Id>`  |
| Error rate on one endpoint       | `event = request AND route = /api/v2/timeline`  |
| Slow requests                    | `event = request AND durationMs > 3000`         |
| Is the cron doing its work?      | `event = cron_run`                              |
| Is the firehose keeping up?      | `event = jetstream_poll` → `subscriptionsLagMs` |
| What failed inside a cron run?   | `event = cron_phase_failed` → `phase`           |
| Why is the ops panel stale?      | `event = ops_metrics_failed` → `step`           |
| Did the hourly trend point land? | `event = metrics_snapshot` → `prunedRows`       |
| Are browsers throwing?           | `event = client_error` → `kind`, `appVersion`   |

The id is also returned to callers as the `X-Request-Id` response header (exposed
via CORS), so a user-reported failure can be traced if they can quote it. The
backend stamps the same header on every feed-proxy call, and the proxy echoes it
into its own error logs and Sentry tags — one id, both runtimes.

Two deliberate gaps: the shallow health check emits no summary line (an uptime
poller would drown the log in identical entries), and leaf-level `console.log`
calls elsewhere in the codebase are still plain strings. Convert them
opportunistically; a big-bang rewrite is churn.

### A proxy response that is `error code: 502` and nothing else

That body is **Fly's edge**, not the proxy: the app never answered, so there is no
JSON `{ error, blocked }` and usually no log line either. The proxy is not
necessarily unhealthy — check `/health` before treating it as an outage.

The cause that produced this once already (2026-09-17, article saves): Bun's HTTP
server closes a connection after `idleTimeout` seconds of socket inactivity, and
**its default is 10**. A handler still working has sent no bytes, so any route
slower than 10s was cut off underneath, logged nothing, and left the machine
running — indistinguishable, from the outside, from a crash. `feed-proxy/src/index.ts`
now sets `idleTimeout` explicitly.

**The invariant:** `idleTimeout` must stay above the slowest route's own budget, so
a route times out on its own terms (real error body, real log line) rather than at
the socket. Raising a route's fetch budget means raising `idleTimeout` first. Bun
prints `[Bun.serve]: request timed out after N seconds` when it cuts one off — grep
for it in `fly logs` when a caller reports a bare edge 502.

That budget is the sum of **every** stage that can block, not just the fetch.
`/extract`'s stages: waiting for a concurrency permit (5s), the upstream fetch
(20s), then the Defuddle parse. Each is capped, which
is what makes the sum mean anything — an uncapped stage puts the route back under
the ceiling however high `idleTimeout` goes. The queue wait was the uncapped one:
the semaphore bounded how many callers could wait, not how long, so a caller behind
four slow extractions waited past the socket and died as a bare edge 502 with the
`idleTimeout` fix already in place. It now sheds on a deadline instead
(`Overloaded: no capacity within 5000ms`, HTTP 503).

A `[Proxy] /extract <url>: Timeout after Ns` line reports the time that actually
elapsed, so N tells you which stage ran out: ~20s is the fetch, ~25s the permit
wait plus the fetch.

**A 5xx body does not survive the hop from the proxy to the Worker.** The caller
receives a bare `error code: 502` from the edge instead, whatever the app wrote.
So a proxy route answers 200 with `{ error, blocked }` for everything it
_determines_ (the site refused us, the fetch timed out, the page was too large),
and keeps a non-2xx only for failures before it can run — 401, 400 — and for load
shedding (503). `/discover` and `/extract` both follow this; a new route that
reports a diagnosis through a 5xx will have that diagnosis reach the logs and
nothing else. The symptom to recognise: the proxy logs a clear one-line reason at
the same second the reader is shown a gateway error.

---

## 4b. The admin ops panel

The first section of the admin dashboard. It reads two D1 tables the backend cron
writes (migration `0067_system_status.sql`) — no API token, no production-only
path, so it works in local dev and staging the moment the cron has run once.

| Tile                     | Source                              | Green               | Amber                                                                         | Red                                                                      |
| ------------------------ | ----------------------------------- | ------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Cron Last Run            | `system_status.cron_last_run`       | <3 min ago          | <10 min ago                                                                   | ≥10 min, or the run failed                                               |
| Firehose Lag             | `poller_status.lagMs`               | <5 min (SLO bar)    | <15 min                                                                       | ≥15 min (= the Sentry alert)                                             |
| Last Poll                | `poller_status.lastPollAt`          | <5 min ago          | never polled                                                                  | ≥5 min ago                                                               |
| Poll Errors (last cycle) | `poller_status.errors`              | 0                   | ≥1                                                                            | —                                                                        |
| Document Stream Lag      | `poller_status.documentsLagMs`      | <5 min              | <15 min, or paused                                                            | ≥15 min (= the Sentry alert)                                             |
| Document Ingest          | `poller_status.documentsCapStreak`  | 0–2 capped cycles   | ≥3 capped cycles                                                              | ≥10 capped, or ingest disabled                                           |
| Crawl Cycle              | `proxy_stats.crawlCycleSeconds`     | ≤ proxy target (1h) | ≤ 2× target, or no healthy feeds                                              | > 2× target (2h by default, the `crawl_stale` age), or stats >15 min old |
| Proxy Feeds in Error     | `proxy_stats.feedsInError`          | <10% failing        | ≥10% of the cache failing (parked feeds excluded)                             | ≥25% failing, or ≥50% erroring at all                                    |
| Document Sync            | `proxy_stats.documentAuthorsFrozen` | 0 frozen            | 1–2 frozen, or the proxy's document firehose down while it has active authors | ≥3 frozen, or ≥25% of active (= the Sentry alert)                        |

**Crawl Cycle** is the proxy's `warm.cycleSeconds`: the age of the oldest healthy,
in-set feed, i.e. how long one pass over the crawl set takes. It replaced the
cache-fresh percentage on the tile because the warm loop is deliberately sized to an
~8-minute cycle (fly.toml, `WARM_BATCH_CAP`), so "% inside the 5-minute TTL" sat near
55% at steady state, and it counted broken and abandoned rows as stale too. The hourly trend and
the §7 crawl-freshness SLO follow the cycle too (`metrics_snapshots.crawl_cycle_s`). **Proxy Feeds in Error** shows every erroring feed, but grades only the
ones still on the short backoff: a "parked" feed (gone, blocked by the site or its
robots.txt, or failing for a day, so retried at most daily) is that feed's own
problem, surfaced to its readers, and a few hundred of them is the resting state.

"SLO bar" means the tile grades the **latest reading** against the number §7's SLO
uses; the SLO itself is that bar held across a month of hourly points, so an amber
tile right now is not a breach and a green one is not compliance.

**A tile reading "Stale" or "No data" is a real finding**, not a rendering bug: the
values are written by the cron, so they stop moving exactly when it does. Cross-check
against the `backend-cron` heartbeat before assuming the panel is broken.

Staleness is graded on the **row**, not on the numbers inside it: the five poller
tiles go red together once `poller_status` is more than 5 minutes old, and all
three proxy tiles once `proxy_stats` is more than 15 minutes old. That's the case a
value can't see about itself — the cron alive and healthy, but its DO `/status` or
proxy `/stats` fetch failing, leaving a green lag from an hour ago in the table.
Stale poller tiles with a green Cron Last Run mean **the collector is
broken, not the poller**: look for `event = ops_metrics_failed` → `step`.

Below the tiles, **Trends (30 days, hourly)** sparklines the same numbers plus the
raw counts, from `metrics_snapshots`. The x axis is one point per hour, so an hour
with **no snapshot row at all** is a gap in the line exactly like an hour whose
value was unavailable — a break in a line always means "not recorded", never
"dropped to zero", and an isolated recorded hour shows as a dot. Retention is 90
days, pruned by the job that writes it; the panel shows the most recent 30.
**Registered Users** counts `users` rows with `registered_at` set, like the tile;
snapshots before #701 counted every row, including old JetstreamPoller
placeholders, so the line has a one-time step down at that deploy.

Cadence, if a number looks older than expected: poller status every minute, proxy
stats every 5th minute, snapshot once an hour on the hour.

The **Feeds** tiles in the metrics section below the ops panel cover the ingest
side; §4d says what they mean and how to check the pieces they can't see.

---

## 4c. Client signal

The browser reports errors to our own backend — never to a third party — which
decides what reaches Sentry (`frontend/src/lib/services/telemetry.ts` →
`backend/src/routes/telemetry.ts`). The endpoint is unauthenticated on purpose: an
error on the login screen is one worth having. It is also routed **before session
resolution**, alongside the health endpoints — a report sent while D1 or the auth
path is degraded is the one you most want to arrive, and behind the auth gate that
report would have become a 500 the reporter never retries.

What restrains it, in the order it applies:

1. **Nothing in dev.** A local exception is one you're already looking at.
2. **Once per distinct error, per page load.** A render loop reports once.
3. **Five reports per page load.** Past that the page is telling one story.
4. **10% sampling** — except `preload_recovery_failed`, which always sends.
5. **20 accepted reports per minute per IP**, enforced server-side — by IP even
   for a signed-in user, since the route never resolves a session. A 429 carries
   no `Retry-After`: a broken page should drop the report, not schedule it.

Everything the client sends is capped and validated server-side — a 300-character
message, a 2000-character stack, a path with no query string, and a `kind` from a
closed set. Nothing else about the page is collected.

### Field vitals

How responsive Skyreader is on readers' real devices — the crispness the CI spec
(`e2e/responsiveness.spec.ts`) can only approximate. A quarter of page loads
(`frontend/src/lib/services/vitals.ts`) report, per route view, as the view ends
(navigation or the page hiding):

- **INP**: the slowest tap/click/key to next paint in the view (one outlier
  forgiven per 50). Omitted when the view had no interaction; reported as "under
  40 ms" when every interaction was too fast for the browser to time.
- **CLS**: the largest burst of unexpected layout shift.
- **Blocking**: the sum of every long task's time past 50 ms.

`backend/src/routes/vitals.ts` counts each into `client_vitals` (migration 0092):
one row per day × metric × route × build × bucket, holding only a count. The route
is the path's first segment, reduced server-side to an allowlist (anything else is
`other`); the build is the deploy SHA. No report is stored, and no field could
identify a reader. Rate limited at 20 per minute per IP, routed before session
resolution like the error endpoint, pruned at 90 days by the hourly cron.

**Reading it:** the admin dashboard's "Field vitals" panel shows p75 for the last
7 days beside the 7 before, rated against the web-vitals lines (INP 200 / 500 ms,
CLS 0.1 / 0.25; blocking against Lighthouse's TBT lines, 200 / 600 ms), and the
same per route. Each value is the upper edge of the bucket holding the percentile —
"at most this" — never an interpolation. A jump that starts with one build is that
deploy: query by `app_version` to confirm.

```sql
-- p75 per build needs the buckets; this is the raw distribution for one metric.
SELECT app_version, bucket_le, SUM(count) AS views
  FROM client_vitals WHERE metric = 'inp' AND day >= date('now', '-3 day')
 GROUP BY app_version, bucket_le ORDER BY app_version, bucket_le;
```

Not an alert: these move slowly and are read at review time. Browsers without the
Event Timing / Layout Instability / Long Tasks APIs report what they can, so the
mix leans Chromium.

### Settings → Diagnostics

Not telemetry: it's sent nowhere and read by a human. It shows the app build, the
**service worker's** build, online state, unsynced queue depth and the last
successful sync, with a Copy button.

Ask for it in any "it's broken" report. The single most useful line is the service
worker one — "differs from app" means an update is half-applied, which is the
shape of most PWA weirdness, and a reload fixes it.

---

## 4d. Ingest health

Feed reads are served from D1, so what a reader sees is only as fresh as the
crawler's **push**, not the crawler's cache. The crawl cycle (§4b) is the
first hop of two; this section is the second. **None of it is wired to an alert
yet** — the signals are on the admin and on the proxy, and this is the list to
walk when the reader looks stale but every tile above is green.

> **Running any `wrangler d1 execute` in this runbook by hand:** run it from the
> **repo root** (or any directory with no `wrangler.toml` in scope), not from
> `backend/`. The checked-in `backend/wrangler.toml` carries a
> `YOUR_D1_DATABASE_ID` placeholder that CI substitutes at deploy time, so from
> `backend/` every command fails with `Invalid uuid`. With no config in scope,
> wrangler resolves `skyreader` / `skyreader-staging` by **name** against the
> account, which is what these commands want. This applies to every D1 command
> below — including the rollback commands, which is the worst moment to
> discover it.

| Signal                      | Where                                           | Healthy                            | How to check                                                                                                         |
| --------------------------- | ----------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Crawler talking to us       | `sync_state.crawler_heartbeat_at` (D1)          | stamped within ~5 min              | `npx wrangler d1 execute skyreader --remote --command "SELECT * FROM sync_state WHERE key = 'crawler_heartbeat_at'"` |
| Clients reading the archive | `GET /api/v2/timeline` → `ingestActive`         | `true` in an ingesting environment | Any authenticated timeline response                                                                                  |
| Rollout gate                | `sync_state.timeline_enabled` (D1)              | `'1'` once rolled out              | `npx wrangler d1 execute skyreader --remote --command "SELECT * FROM sync_state WHERE key = 'timeline_enabled'"`     |
| Push backlog (outbox)       | proxy `GET /stats` → `ingest.pending`           | near zero in steady state          | `curl -H "X-Proxy-Secret: $SECRET" https://skyreader-feed-proxy.fly.dev/stats`                                       |
| Push failing                | Sentry `ingest-push-failing` (proxy project)    | silent                             | `fly logs -a skyreader-feed-proxy` → `Ingest push failed` / `Ingest push stuck`                                      |
| Long bodies not stored      | Sentry `item-body-put-failed` (backend)         | silent                             | Workers Logs `event = item_body_put_failed`                                                                          |
| Feeds gone quiet            | Admin → Feeds, "Subscribed Feeds Not Ingesting" | small and stable                   | The dashboard's Feeds metrics                                                                                        |

Reading these correctly:

- **`crawler_heartbeat_at` is per-environment and stamped by _both_ internal
  endpoints** (`/api/internal/ingest` and the 5-minutely `/api/internal/crawl-set`
  pull), so it keeps ticking through a quiet period with no new items. A missing
  stamp means the proxy isn't talking to this Worker at all — usually `INGEST_URL`
  unset or pointed at the wrong environment, which is also the deliberate state
  before Phase 3. The consequence is not an outage: `ingestActive` goes false and
  clients fall back to the legacy batch path.
- **`ingest.pending` is the outbox depth**, and the push loop drains 100 items
  every 15s (~400/min). A few hundred is churn. A number that holds in the
  thousands across two readings means the push is erroring, not busy — check
  Sentry before touching the machine. The exception is the **first** enablement of
  `INGEST_URL` in an environment: the whole item log is dirty at once and the
  backfill legitimately takes hours to drain.
- **`feeds.last_ingest_at` is the last time that feed produced _new or changed_
  items**, not the last time it was crawled — nothing stamps it on a fetch that
  found nothing. A feed that publishes weekly therefore looks "not ingesting" for
  a week, so read the admin's count as a trend (a jump means the crawl set or the
  push stopped) rather than as a per-feed verdict.

Fix, once you know which one it is: a wedged warm loop or push loop is
`fly machine restart <id>` (never `fly scale count` — see §4's proxy-warmer entry);
a heartbeat that never arrives is configuration, not a restart.

### Document publication feed goes quiet

The admin's **Document Sync** tile and proxy `/stats` → `documents` cover the
Jetstream lane used by standard.site/Leaflet publications. This is the **proxy**
read path, which is the live one only while `documents_v2_enabled` is off; once it
is on, these numbers decay to zero by construction and §4e's D1 tiles are what a
reader depends on. `frozen > 0` means an actively read author has not had a full
PDS re-list for more than twice the 24-hour floor; `inBackoff > 0` explains why a
repair is waiting.

The `proxy-document-cache-frozen` alert fires when **3 or more** authors are
frozen, or when frozen authors are **25% or more** of the active ones (whichever
trips first), on two consecutive five-minute samples, and then reminds once a
day while it holds. A count of one or two is a warning on the tile and nothing on
the wire: each is a bounded gap in a single publication's list, and every
serve-from-cache path in the proxy now re-lists a row past the floor, so a
straggler heals on that author's next poll. What the threshold is actually asking
is whether re-listing has stopped working at all.

That is a change from `frozen > 0` re-alerting every 30 minutes, which is what a
single stuck author did for two days in September 2026 — 93 events for a
condition nobody could act on. If you find yourself tuning this again, the
question to ask is step 2 of the pruning pass: did it require action?

On the production proxy, inspect the affected author before changing it:

```sql
SELECT fetched_at, listed_at, error_count, last_error, last_error_at,
       next_retry_at, last_requested_at
FROM document_cache WHERE did = 'did:plc:...';
```

Confirm the record exists on the author's PDS, then schedule a safe re-list:

```sql
UPDATE document_cache
SET listed_at = 0, error_count = 0, next_retry_at = NULL
WHERE did = 'did:plc:...';
```

The next client poll serves the existing cache and refreshes it in the
background; a changed scope digest replaces the stale list without user action.
For multiple victims, update small batches of recently requested rows so the
upstream PDSes are not hit in a stampede.

### The timeline rollout gate

`ingestActive` is the AND of two things: a fresh crawler heartbeat and
`sync_state.timeline_enabled`. They are separate because the heartbeat lands
_seconds_ into the first backfill of an environment and that backfill takes hours
— without the gate, every reader switches to the timeline at the moment the
archive is emptiest and then drags the whole backfill through the incremental
drain (the expensive global scan, at its worst case, for the duration).

Only an explicit `'0'` gates. Migration 0071 sets it for a database that already
has users, so prod and staging start shut and a fresh environment (local dev,
e2e, CI) starts open.

```bash
# Open it — after ingest.pending has trended to ~0.
npx wrangler d1 execute skyreader --remote --command \
  "UPDATE sync_state SET value='1', updated_at=unixepoch() WHERE key='timeline_enabled'"

# Shut it — every client is back on the legacy batch path at its next poll.
npx wrangler d1 execute skyreader --remote --command \
  "UPDATE sync_state SET value='0', updated_at=unixepoch() WHERE key='timeline_enabled'"
```

Shutting it is the **fast rollback for the read path**, and the first thing to
reach for if the timeline misbehaves after a rollout: no Worker deploy, no waiting
out the 30-minute heartbeat freshness window, and the crawler keeps filling the
archive the whole time. It is not a fix for a bad Worker deploy generally — only
for "readers should not be on the timeline right now".

One caveat when shutting it: clients hold a committed `timelineCursor` and stop
advancing their per-subscription `feedCursors` while on the timeline, so the
batch path re-drains from wherever those cursors were left. The proxy's K=200
window bounds that, and the merge dedupes by GUID, so the cost is one heavier
sync, not duplicates.

---

## 4e. standard.site documents in D1

Documents are moving off the Fly proxy the same way feeds did: the poller DO writes
`site.standard.document` (and its reader-collection sidecar) straight into D1, and
reads are served from there. Two independent `sync_state` switches govern it — one
for writes, one for reads — so ingest can run and fill for as long as it takes while
readers stay on the proxy.

| Key                        | Default          | Governs                                                      |
| -------------------------- | ---------------- | ------------------------------------------------------------ |
| `documents_ingest_enabled` | on (absent = on) | Every background document write. `'0'` = flood kill switch.  |
| `documents_v2_enabled`     | off (only `'1'`) | Reads served from D1 instead of the proxy. The rollout gate. |
| `documents_apply_cap`      | 500              | Applied events per poll cycle before the drain carries over. |

```bash
# State of all three.
npx wrangler d1 execute skyreader --remote --command \
  "SELECT key, value, updated_at FROM sync_state WHERE key LIKE 'documents%'"
```

**Cutover, in order.** Nothing here needs a deploy.

1. **Backfill.** The firehose never replays history, so every already-subscribed
   author needs one `listRecords` walk. Drive it as a loop of bounded calls until
   `remaining` is 0 (new subscriptions backfill themselves at subscribe time):

   ```bash
   curl -sX POST -H "X-Proxy-Secret: $FEED_PROXY_SECRET" \
     https://api.skyreader.app/api/internal/documents/backfill | jq '.backfilled, .remaining'
   ```

   The cron re-lists stale authors anyway — one a minute plus three on the hour — so
   this only makes the migration finish in an afternoon instead of over days. Each
   call takes a handful of authors, sized so one request stays inside D1's
   per-invocation query ceiling; loop it. The response's `deferred` is how many of
   the chunk the call declined to start because that budget ran out before them —
   they are still queued, so just call again. An author can also come back in the
   queue after a successful walk: a repo with more curated editions than one walk's
   budget covers records the rest as `document_authors.collections_pending` and stays
   eligible so the next pass writes them, rather than dripping them out one walk's
   worth per reconcile interval. That converges — a walk only requeues an author when
   it wrote some — so it costs a few extra chunks, not a loop that never ends.
   `remaining` does reach 0
   even with authors nobody can list (deleted account, dead PDS): a failed list holds
   that author out of the queue for a backoff window that doubles per consecutive
   failure, up to the 7-day reconcile interval. Their `last_error` is on
   `document_authors`, and their scopes serve `status:'error'` — which is what keeps
   a reader's existing copy on screen rather than clearing it.

2. **Shadow-compare.** The gate on flipping reads: serve authors both ways and diff.
   It compares **one page** per call — pass the returned `cursor` back for the next
   one, and keep going until it comes back `null`. A single call says nothing about
   the authors behind its page, so the gate is _every page clean_, not one clean
   response.

   ```bash
   cursor=null
   while :; do
     out=$(curl -sX POST -H "X-Proxy-Secret: $FEED_PROXY_SECRET" \
       -d "{\"limit\":25,\"cursor\":$( [ "$cursor" = null ] && echo null || echo "\"$cursor\"" )}" \
       https://api.skyreader.app/api/internal/documents/shadow-compare)
     echo "$out" | jq '{clean, remaining, drift: [.scopes[] | select(.clean|not)]}'
     cursor=$(echo "$out" | jq -r '.cursor')
     [ "$cursor" = null ] && break
   done
   ```

   `missingInD1` is the one that costs a reader content; `cidMismatches` is an edit
   one side hasn't seen (usually a race, gone on the next run);
   `canonicalMismatches` points at a publication-cache divergence, not at documents.
   An author the proxy returned no entry for is reported as drift too
   (`No proxy entry returned`) — coverage of the walk has to be a fact, not an
   assumption. Pass `{"dids":[…]}` to re-check specific authors after a fix.

   **`clean` is not proof for an author at the per-author cap.** The compare diffs
   D1 against the proxy, and both sides pick which 100 documents to keep. When they
   pick by the same rule they agree whether or not the rule is right — so an author
   both sides got wrong reads `clean`, and only an author one side has since
   corrected shows up as drift at all. Only authors at the cap can disagree, which
   makes the exposure enumerable:

   ```bash
   npx wrangler d1 execute skyreader --remote --command \
     "SELECT author_did, COUNT(*) AS docs FROM documents_v2
       GROUP BY author_did HAVING COUNT(*) >= 100 ORDER BY 2 DESC"
   ```

   Force those through the backfill (`{"dids":[…]}`, five at a time) before reading
   the compare as a verdict. A repo the walk can list exhaustively — anything inside
   `MAX_LIST_PAGES` — re-ranks itself to the true newest 100 in one pass. A larger
   one can't be repaired by a walk and depends on the firehose rows already in D1,
   which is what the `exhaustive` prune gate exists to protect.

   **Drift that does not block the flip.** Two shapes are expected and mean D1 is
   the better side, not the broken one:
   - **D1 holds the newer `publishedAt`.** The proxy ranks an author's cap by the
     order their PDS served `listRecords`; D1 ranks by publication date, which is
     what every read path orders by. Those disagree whenever listing order isn't
     publication order — a Bridgy Fed repo (served oldest-first, `reverse`
     rejected), or a publication that imported a back catalogue in one write batch,
     where rkey order is write order and says nothing about when anything was
     published. Same counts on both sides with a symmetric difference and no
     `cidMismatches` is the signature. Drift the other way — the **proxy** holding
     newer content — is not this, and does stop the flip.
   - **An author whose PDS is down.** `last_listed_at` null with a listing error
     (§4d) means neither side has content and the flip changes nothing for their
     subscribers. Their scopes serve `status:'error'`, which is what keeps a
     reader's existing copy on screen.

   So the gate is _every page clean, or its drift explained and D1 the better
   side_ — recorded here rather than left to be re-derived, because a literal
   reading of "every page clean" is unreachable while the proxy is still ranking by
   a different key.

3. **Flip reads**, after a clean compare and a soak:

   ```bash
   npx wrangler d1 execute skyreader --remote --command \
     "INSERT INTO sync_state (key, value, updated_at) VALUES ('documents_v2_enabled','1',unixepoch())
      ON CONFLICT(key) DO UPDATE SET value='1', updated_at=unixepoch()"
   ```

   **Rollback is the same statement with `'0'`** — every client is back on the proxy
   path at its next poll, and D1 keeps ingesting the whole time.

**Which document verdict is the live one.** The ops panel carries two while this
rollout is in flight, and the gate decides which one means a reader is missing
documents. Until the flip that is the proxy's: `Document Sync` and
`proxy-document-cache-frozen` (§4d), with `Document Stream Lag` / `Document Ingest`
saying only whether the D1 copy is keeping up. After the flip it inverts — the D1
tiles are the read path, and the proxy tile grades a cache nobody reads.

Nothing needs silencing by hand. `frozen` and `active` count only authors requested
inside the proxy's 14-day warm window, and the warm loop re-lists those rows on its
own clock, so after the flip the counts don't spike — they drain to zero as rows age
out, and both the tile and the alert go quiet within that window. A `frozen` count
that keeps climbing after the flip means something is still on the proxy read path;
check the gate before touching the threshold.

Retire the proxy document cache and its alert together, in a pruning pass (§8), once
the flip has held long enough that you would not roll back — not at the flip itself.
For as long as `documents_v2_enabled` can go back to `'0'`, that cache is the
rollback target and its verdict still has to be trustworthy.

**Flood response.** `documents_cap_saturated`, or a `Document Ingest` tile stuck
red, means pausing writes:

```bash
npx wrangler d1 execute skyreader --remote --command \
  "INSERT INTO sync_state (key, value, updated_at) VALUES ('documents_ingest_enabled','0',unixepoch())
   ON CONFLICT(key) DO UPDATE SET value='0', updated_at=unixepoch()"
```

The subscriptions stream keeps running, reads keep serving whatever D1 holds, and
the document cursor stays put — so re-enabling resumes the drain rather than
skipping the backlog. Expect `Document Stream Lag` to read "Paused" while it's off.

The switch stops **every background loop that writes**: the drain, the poller's
back catalogues for mirrored subscriptions and the cron's reconcile pause with it
(reconcile walks already on the jobs queue drop out and are queued again on
resume), since either would otherwise keep writing up to a hundred rows an author
while the flood is supposedly paused. The poller holds its authors through the pause.

Two kinds of write are deliberately exempt, so read the switch as "the loops stop",
not "nothing writes":

- **The backfill endpoint below** — an operator asking for a specific repair, which
  is what you want available during an incident.
- **Subscribe-time walks** (`ensureAuthorDocuments`, from the API subscribe, the
  Atmosphere subscribe/import and the PDS→local pull). A reader subscribing during
  an incident would otherwise see nothing but `status:'error'` on that linkblog.
  Each is one author, capped at 100 rows and deduped to one walk an hour, and runs
  as a `documents.backfill` job; a sync queues at most `MAX_BACKFILLS_PER_REQUEST`
  (100) of them — readers' own subscriptions, not a channel the flood can come back
  through. If a flood is arriving
  _via_ subscriptions, unsubscribe/park the author — the fix under
  `documents_cap_saturated` — rather than expecting this switch to stop it.

**A held cursor is only worth as much as Jetstream's replay buffer.** That buffer is
hours, not days: past it, reconnecting is served from the oldest event the server
still holds and everything in between is simply gone from the stream. So treat a
pause of a few hours as resumable and anything longer as lossy — after a long pause,
force the affected authors through the backfill endpoint rather than waiting on the
7-day reconcile to find the holes. (Jetstream v2's network replay is what removes
this bound; see `docs/plans/DOCUMENTS_TO_D1.md`.)

**Repairing one author** (the D1 equivalent of the proxy re-list below): force them
to the front of the reconcile queue, or backfill them directly.

```bash
curl -sX POST -H "X-Proxy-Secret: $FEED_PROXY_SECRET" \
  -d '{"dids":["did:plc:..."]}' https://api.skyreader.app/api/internal/documents/backfill
```

An explicit `dids` list ignores both the reconcile interval and the failure backoff,
so this is also how you retry an author sooner than their backoff would allow.

---

## 4f. Guest reading mode (retired)

There is no unauthenticated reading surface any more: the app requires sign-in,
and every `/api/guest/*` route is gone. The starter
channels no longer ride `GET /api/internal/crawl-set`.

The one remnant is the carry-over for a browser that was left in guest mode:
its library migrates on the first sign-in there (`appManager.migrateGuestSubscriptions`
for feeds; the sync queue for saves, reads and highlights, whose highlight writes
carry `mode: 'merge'`, see `MERGE_HIGHLIGHTS_CONFLICT` in
`backend/src/routes/labels.ts`). It can be deleted once no such browsers are
left to matter.

## 4g. Full-text search index

Each Supporter's search index is their own `SearchIndex` Durable Object
(`backend/src/durable-objects/search-index.ts`). The index is derived data: it
pulls from D1 by cursor and can always be rebuilt. See
[`docs/plans/FULL_TEXT_SEARCH.md`](plans/FULL_TEXT_SEARCH.md).

| Switch (`sync_state`) | Default               | Governs                                                                                                                     |
| --------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `search_enabled`      | off (only `'1'` = on) | `GET /api/search` (404 when off) and every write nudge. Off stops new indexing work; existing indexes are left as they are. |

```bash
npx wrangler d1 execute skyreader --remote --command \
  "INSERT INTO sync_state (key, value, updated_at) VALUES ('search_enabled','1',unixepoch())
   ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
```

Log events:

| Event                           | Level | Meaning                                                                                      |
| ------------------------------- | ----- | -------------------------------------------------------------------------------------------- |
| `search_index_synced`           | info  | One sync. Fields: rounds, upserts, deletes, `more`, `indexedItems`.                          |
| `search_index_sync_failed`      | error | An alarm's sync threw. It retries in 60 s, and the next search or nudge retries sooner.      |
| `search_index_nudge_failed`     | warn  | A write's nudge didn't reach the DO. Harmless: the next sync's cursors still see the change. |
| `search_index_body_read_failed` | warn  | An R2 body read failed. The item was indexed from its lead instead.                          |

**A reader says search is missing something.**

1. Check whether the index is still building: a search response with
   `index.building: true` means a backlog remains. The first build of a large history
   takes a few minutes.
2. If it isn't building, rebuild that reader's index: `SearchIndex.reset()` on
   their DO (`idFromName(did)`). There's no admin button for this yet. A rebuild
   re-pulls everything from zero and costs about 5 billed rows written per item.

## 4h. Background jobs queue

Work a request hands off goes to the `JOBS` queue (`skyreader-jobs`, staging
`skyreader-jobs-staging`) and runs in the Worker's `queue` handler
(`backend/src/services/jobs.ts`). Today that's the cleanup behind the Library's
bulk delete (`POST /api/saved/delete`): stored files and snapshots
(`saved.cleanup`) and a backed Library's Semble/Margin membership records
(`backing.removeMembers`). The saves themselves are gone from D1 before a job is
queued, so a stuck `saved.cleanup` only costs storage. It also runs every document
back-catalogue walk (`documents.backfill`): subscribe-time and sync-time walks, the
ones the poller holds for mirrored subscriptions, and the cron's reconcile, which
only picks the stale authors and queues them. A failed walk (a list error, or a
throw, logged as `documents_backfill_failed`) is not retried by the queue: the
reconcile, which re-picks an unstamped author a minute later, owns retries, as it
did before. A walk only retries on the queue when its batch ran out of D1 budget.

The queues must exist before a deploy that binds them. The backend deploy
workflow creates its environment's queue if it's missing ("Ensure the jobs
queue exists"), which needs the deploy token's **Queues: Edit** permission
(deploying the consumer needs it too). By hand:

```bash
npx wrangler queues create skyreader-jobs           # production
npx wrangler queues create skyreader-jobs-staging   # staging
```

A failing job retries with backoff (30 s doubling, at most an hour), up to six
tries.

| Event        | Level | Meaning                                                                                                                                                                                                                                                                                |
| ------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `job_retry`  | warn  | A job threw and will run again. `backing.removeMembers` retries while the reader has no usable session; the unsave tombstones keep those saves out of the list meanwhile.                                                                                                              |
| `job_failed` | error | A job failed its last try and was dropped (also a Sentry exception, `source: queue`). For `saved.cleanup` that's orphaned R2 storage. For `backing.removeMembers` it's records left in the foreign collection, which come back into the reader's Library once their tombstones expire. |

**Account deletions** (`account.delete`, `services/account-deletion.ts`). A reader deletes
their account in Settings; that ends their Polar plan, signs them out everywhere and writes a
row to `account_deletions`, and the job deletes the rest in hops, removing the row last. While
the row is there they can't sign in (`account_deleting`). A deletion with no progress for 30
minutes is queued again by the cron. Feeds that looked private (`feeds.forget`) are deleted again
every 12 hours for two days, since the feed proxy crawls a feed for a day after its last reader leaves.

Sentry's "Polar payment for an account that no longer exists" means someone paid through a
checkout left open across a deletion: end the subscription in Polar and refund it.

| Event                                            | Level | Meaning                                                                                                                                                                                           |
| ------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_deletion_requested` / `account_deleted` | info  | Asked for, and finished. Usually minutes apart.                                                                                                                                                   |
| `account_deletion_restarted`                     | warn  | The cron queued a quiet one again. Repeating means a step keeps failing: look for `job_failed` with `type: account.delete`.                                                                       |
| `account_deletion_billing_failed`                | error | Polar couldn't end the plan (also a Sentry exception). A reader Polar knows was refused and still has their account. A 403 in the message means `POLAR_ACCESS_TOKEN` lacks `subscriptions:write`. |

To delete one by hand (someone who writes in and can't sign in): end their plan in Polar, then
sign them out and insert the row, and the cron picks it up within 15 minutes:

```sql
DELETE FROM sessions WHERE did = 'did:plc:…';
INSERT INTO account_deletions (did, requested_at, touched_at) VALUES ('did:plc:…', 0, 0);
```

---

## 5. Post-deploy smoke checks

Every deploy workflow except the admin's ends with `scripts/smoke-check.mjs`:

- Workers/proxy: asserts `200` **and** `version === <the SHA just deployed>` on the
  health endpoint. This proves the new code is serving — not merely that something
  answers.
- Pages apps: the same version assertion against `/_app/version.json` (SvelteKit
  writes `kit.version.name` there, and each `svelte.config.js` stamps it from
  `$GITHUB_SHA` at build time), **plus** a content sniff. The version check catches
  a deploy that silently didn't roll out; the sniff catches a deploy that rolled
  out but renders nothing.

It retries 6× at 10s intervals (`SMOKE_ATTEMPTS` / `SMOKE_DELAY_SECONDS` to
override) to absorb propagation delay.

**The admin is the exception.** Both `skyreader-admin.pages.dev` and
`skyreader-admin-staging.pages.dev` are behind Cloudflare Access, which answers an
unauthenticated probe with a redirect to a sign-in page — a `200` full of HTML, so
the check reports "version is undefined" no matter how healthy the deploy is. Its
smoke steps were removed rather than made to lie. A green admin deploy therefore
means "wrangler accepted the upload", not "staging is serving this commit"; verify
by hand in the browser after an admin change that matters. To restore a real check,
give CI a way through Access first (a service token plus a Service Auth policy, or
a bypass policy scoped to `/_app/version.json`).

Run it by hand during an incident:

```bash
node scripts/smoke-check.mjs https://api.skyreader.app/api/health --version <sha>
node scripts/smoke-check.mjs https://skyreader.app/_app/version.json --version <sha>
node scripts/smoke-check.mjs https://skyreader.app --contains '<title>Skyreader</title>'
```

**A red smoke step means production is wrong, not that the check is flaky.** Look
at the deployment before re-running it.

---

## 6. Fire drills

Run these on staging after configuring the checks; each must produce its alert
within the stated window. Until a drill has passed, treat the alert as unproven.

1. `fly machine stop` the proxy → uptime alert ≤2 min; deep health flips
   `feedProxy.ok`. Restart, confirm recovery.
2. Disable the staging cron trigger and deploy → `backend-cron` heartbeat alert
   within the grace period. Re-enable, confirm auto-recovery.
3. Throw deliberately in a staging route → Sentry event with the right
   `environment` and release, carrying a `requestId` tag whose value finds the
   matching Workers Logs line (proves correlation end to end). Then read the whole
   event, not just the headers: no `Authorization`/`Cookie`/DPoP value, no token in
   a query string, **no credential in a breadcrumb or in the exception message** —
   those are free text, where a header rule can't help. The Console integration is
   disabled precisely so a `console.error` on a failure path can't ship a session
   id (`src/observability/sentry.ts`); confirm the event has no console
   breadcrumbs at all. **Do the same in a staging feed-proxy route**: it's the one
   runtime whose Sentry SDK sits under Bun+Hono, where whether request data is
   attached at all is untested. Its scrubber (`feed-proxy/src/scrub.ts`) redacts
   `X-Proxy-Secret` and tokenised feed URLs; the drill is what proves there was
   nothing else riding along.
4. Deploy with a deliberately wrong version stamp → smoke step fails, workflow red.
   Do it for a Pages app too: edit the built `_app/version.json`, or deploy the
   same SHA twice while asserting a different one — the point is to see the Pages
   smoke check catch a build that isn't the one CI just made.
5. Point the staging poller at an unreachable Jetstream host → the admin's Firehose
   Lag tile climbs through amber into red, and a `firehose_lag_high` Sentry event
   arrives once lag passes 15 min. Leave it broken for an hour: exactly **three**
   events (crossing, +30 min, +60 min), not sixty. Restore the host, confirm the
   tile goes green and `event = firehose_lag_recovered` appears — recovery is
   deliberately silent in Sentry, so the log line is the proof.
   Shortcut for the impatient: write a `poller_status` row by hand
   (`npx wrangler d1 execute skyreader-staging --remote --command "UPDATE system_status SET value = json_set(value, '$.lagMs', 3600000) WHERE key = 'poller_status'"`)
   — that drives the **panel**, but not the alert, which recomputes from the DO's
   cursors on the next cron minute.
6. Throw in a staging client route (`throw new Error('drill')` in a `+page.svelte`
   `onMount`) → a `source: client`, `kind: render` Sentry event carrying the
   frontend's `appVersion`. Then confirm the restraints: hard-reload the page ten
   times and count events, which should be roughly one (10% sampling), not ten.
   Sampling that isn't working is worse than no sampling — it turns one broken
   render loop into an unusable error tracker.
7. Break stale-chunk recovery on staging: load a page, deploy twice so the old
   chunks age out, then force a dynamic import from the still-open tab. First
   failure reloads; the second reports `kind: preload_recovery_failed`. This is the
   drill worth repeating after any change to
   `scripts/retain-immutable-assets.mjs` — that script is what normally stops this
   from happening at all.

---

## 7. SLOs

Four numbers, chosen to be **thresholds worth tuning against** — not dashboards to
admire, and not promises to anyone outside the project. Their only job is to make
"is this alert set right?" a question with an answer.

| SLO                | Target                               | Measured by                         | Window  |
| ------------------ | ------------------------------------ | ----------------------------------- | ------- |
| API availability   | 99.5%                                | Uptime check on `/api/health`       | 30 days |
| Firehose freshness | lag < 5 min, p95 of hourly snapshots | `metrics_snapshots.firehose_lag_ms` | 30 days |
| Crawl freshness    | cycle ≤ 1h, p95 of hourly snapshots  | `metrics_snapshots.crawl_cycle_s`   | 30 days |
| Cron liveness      | gap < 5 min                          | Heartbeat check history             | 30 days |

99.5% is ~3.6 hours a month. That is a deliberately loose target for a
single-operator project on a singleton proxy: it says "a couple of short outages a
month is survivable, a daily one is not." Tighten it only if you're also willing
to change the architecture it's measuring.

**Crawl freshness is the first of two hops, not the whole of feed freshness.**
`crawl_cycle_s` is how long one pass over the healthy crawl set took, which bounds
how late the crawler picks up a new item. 1h is the proxy's default accepted cycle
(`WARM_TARGET_CYCLE_SECONDS`, unset in prod; the Crawl Cycle tile's amber line, so
move the SLO with it if you set one); the warm loop is
sized to ~8 minutes, so the SLO has headroom on purpose. It replaced
`proxy_fresh_pct` (% of the cache inside its 5-minute TTL), which that same
~8-minute cycle holds near 55% by design; the old column is still written, so its
history stays comparable, but nothing grades it. The cycle says nothing about the
second hop: since reads moved to D1,
what a reader actually sees also depends on the push that carries those items into
`feed_items` (§4d). The second hop has no SLO here because nothing records it
hourly — the outbox depth lives on the proxy's `/stats` and is read by hand. Making
it one means recording `ingest.pending` into `metrics_snapshots` beside the numbers
above; until then, say "crawl freshness" and mean it, rather than claiming a
reader-facing number this table can't compute. The cycle measures healthy feeds
only, so feeds that are failing are graded by the Proxy Feeds in Error tile and
trend, not here; a crawl where nothing is healthy is still a miss (see the query).

Both freshness rows aggregate the **hourly** trend points, not the live tile: the
tile is a point-in-time reading and "an 8-minute cycle right now" says nothing about a
month. Both are p95: the worst 5% of hours are allowed to miss, the other 95% must
hold. Read them at the monthly pruning pass (§8) with the queries below (run
from the repo root, per §4d's note), which take the percentile by offset because SQLite has no
percentile function:

```bash
# Firehose lag, p95 (the 95th-worst-percent hour). Passes if < 300000.
npx wrangler d1 execute skyreader --remote --command "
  SELECT firehose_lag_ms FROM metrics_snapshots
  WHERE captured_at > (unixepoch() - 30*86400) * 1000 AND firehose_lag_ms IS NOT NULL
  ORDER BY firehose_lag_ms
  LIMIT 1 OFFSET (SELECT CAST(COUNT(*) * 95 / 100 AS INT) FROM metrics_snapshots
    WHERE captured_at > (unixepoch() - 30*86400) * 1000 AND firehose_lag_ms IS NOT NULL)"

# Crawl cycle, p95. Passes if <= 3600 (seconds). Graded over the hours the proxy
# reported; one with no cycle (no healthy feeds: every feed failing) sorts last
# and counts as a miss, so a crawler-wide outage can't pass by going quiet.
npx wrangler d1 execute skyreader --remote --command "
  SELECT COALESCE(crawl_cycle_s, 1e9) AS cycle FROM metrics_snapshots
  WHERE captured_at > (unixepoch() - 30*86400) * 1000 AND feeds_with_errors IS NOT NULL
  ORDER BY cycle
  LIMIT 1 OFFSET (SELECT CAST(COUNT(*) * 95 / 100 AS INT) FROM metrics_snapshots
    WHERE captured_at > (unixepoch() - 30*86400) * 1000 AND feeds_with_errors IS NOT NULL)"
```

An hour with no snapshot row is absent from both queries rather than counted as a
miss — a collector outage shows up as a **gap in the trend sparklines** (§4b), not
as a freshness breach. If `COUNT(*)` is far below 720, the number above is
answering for less than the window it claims; fix collection before tuning
anything against it.

Freshness alert thresholds are **looser than their SLOs on purpose**: the
firehose SLO is 5 minutes and its warning fires at 15. Availability alerts are
deliberately budget-agnostic and fire on a short current outage instead of waiting
for the 30-day error budget to be exhausted. Cron's 5-minute grace matches its
liveness boundary; tune both together if normal scheduling jitter approaches it.
Read the trend sparklines monthly to see whether you're drifting.

Where a number can't be measured yet, say so rather than inventing it: **API
availability and cron liveness live in the uptime vendor's own history**, which
means neither is queryable from here until the checks in §2 exist.

---

## 8. Alert policy

**Silence means healthy.** That's only trustworthy if silence is rare to break
falsely, which is the whole point of the two rules below.

**What earns a push notification.** An alert may page a phone only if it is
outage-class — users are affected right now, or will be within minutes — _and_
there is something a human can do about it at 3am. Everything currently
configured passes both tests: six uptime checks, two heartbeats, and the
multi-event `preload_recovery_failed` Sentry alert in §2. Everything else is a
thing you find when you look: Sentry issues, ops tiles, trends.

**What does not page.** Warning-level conditions (`firehose_lag_high` is a Sentry
message, not a phone call), individual client errors, feeds failing to parse, a
single 500. If one of these turns out to matter, the fix is usually a better
signal rather than a louder one.

### The pruning pass

Run **2–4 weeks after the checks go live**, then quarterly. It takes ten minutes
and it is the only thing keeping this system honest:

1. List every alert that fired since the last pass.
2. For each: did it require action? If no — delete it, loosen its threshold, or
   downgrade it from push to email. Do this on the _first_ false page, not the
   third; that's the point at which you start ignoring the channel.
3. For each incident **not** caught by an alert: what would have caught it, and is
   that worth the noise it would add? Sometimes the honest answer is no.
4. Note the outcome in this file (below), so the next pass starts from the last
   decision rather than from memory.

An alert deleted for firing falsely is a success of this process, not a
regression. The steady state to protect is a quiet phone that you still trust.

### Pruning log

| Date        | Change                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-09-03  | `proxy-document-cache-frozen`: threshold `frozen > 0` → 3 authors or 25% of active; re-alert 30m → 24h.                                                                                                                     | One stuck author fired 93 events over two days with no action available. Root cause fixed in the proxy the same day (the re-list floor was only checked on the firehose-covered path).                                                                                                                                                                                                                                         |
| 2026-09-10  | `API (deep)`: `checks.poller` no longer affects the status code. Firehose staleness is reported in the body and alerted by `firehose_lag_high` only.                                                                        | Recurring 10–15 min pages that resolved themselves, all from a wedged poller while D1, the proxy and every read path were fine. Nothing was broken for a reader and there was nothing to do at 3am, so by §8 it never qualified to page — and it was paging at 5 min against a Sentry alert deliberately set at 15. Root cause fixed the same day: `/start` now re-arms an overdue alarm instead of reading it as healthy.     |
| 2026-10-19  | `preload_recovery_failed`: preload errors from a page already reloading aren't reported, a stuck page reports once, and the backend keeps known crawlers' client errors out of Sentry (still logged, with `crawler: true`). | Since #532 fixed the one real stuck-cache outage (Oct 6–7), every event was a false alarm: one stale route load fires several `vite:preloadError`s, and the ones after the reload began reported "0s after reload guard tripped" on pages that recovered; crawlers (Googlebot, bingbot, Applebot, HeadlessChrome) replaying stale HTML made up the rest. The crawler filter is server-side because crawlers replay old builds. |
| _(pending)_ | First pass due 2–4 weeks after the §2 checks are configured.                                                                                                                                                                | —                                                                                                                                                                                                                                                                                                                                                                                                                              |
