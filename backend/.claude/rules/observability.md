---
paths:
  - 'src/observability/**'
  - 'src/routes/{health,telemetry,vitals}.ts'
  - 'src/utils/{logger,request-context}.ts'
  - 'src/index.ts'
---

# Observability

| File                               | Purpose                                                        |
| ---------------------------------- | -------------------------------------------------------------- |
| `src/observability/sentry.ts`      | SDK options + the `reportError()` wrapper every call site uses |
| `src/observability/scrub.ts`       | `beforeSend` credential scrubbing (keeps DIDs, drops tokens)   |
| `src/observability/heartbeat.ts`   | Dead-man's-switch ping for the every-minute cron               |
| `src/observability/ops-metrics.ts` | What the cron records to D1 for the admin's ops panel          |
| `src/utils/logger.ts`              | `log.info('event', { … })` — structured, queryable log lines   |
| `src/utils/request-context.ts`     | Request id / route / DID in AsyncLocalStorage                  |

Error reporting goes through `reportError()` (exceptions) or `reportMessage()`
(threshold crossings, with a fingerprint so a persistent condition is one issue),
never `Sentry.captureException` directly, so the vendor stays a one-file decision.

Logging: use `log.*` with a stable low-cardinality `event` slug and put the details
in fields. Workers Logs indexes the fields of a logged object but treats a string
as opaque text, so `log.info('feed_ingested', { itemCount })` is queryable and an
interpolated `console.log` sentence is not. Never log a credential — there is no
redaction layer on this path.

The request id is ambient (`getRequestId()`), so nothing has to thread it: it lands
on every log line, every `reportError()` tag, the `X-Request-Id` response header,
and outbound feed-proxy calls.

The every-minute cron also _records_: poller lag and cron liveness to
`system_status`, the proxy's cache stats every 5th minute, and an hourly row in
`metrics_snapshots` (pruned at 90 days). The admin renders those tables directly.
The snapshot's counts come from D1 (`users`, `feeds`, `feed_items`, …) and its
health numbers from the `system_status` rows — including `feeds_with_errors`,
which is the crawler's `feedsInError` and is recorded NULL, not 0, when the proxy
row is stale. Recording failures never withhold the cron heartbeat — losing a data
point is not an outage; see the note on `runRecordingStep()`.

The browser reports its own errors to `/api/telemetry/error` (unauthenticated by
design — an error on the login screen counts, and the route is answered before
session resolution so a degraded D1 can't turn the report into a 500). That route is the only thing that
talks to Sentry on the client's behalf: no SDK ships in the frontend bundle, and
every field the client sends is length-capped and validated against a closed set
of `kind`s before it becomes a log line or a Sentry tag.

Alert thresholds, SLOs, alert policy, secrets, log queries, and incident
procedures: [`docs/RUNBOOK.md`](../../../docs/RUNBOOK.md).
