# Development

User-facing install and options: [README.md](README.md). Full options, polling, and troubleshooting: [docs/README-DETAILED.md](docs/README-DETAILED.md). Account linking: [docs/AUTH.md](docs/AUTH.md). Feature checklist: [docs/FEATURES.md](docs/FEATURES.md).

## Architecture

```
src/
  index.ts            Entry point; registers the dynamic platform.
  settings.ts         Constants + API endpoints (api.honeywellhome.com).
  platform.ts         Discovery, accessory lifecycle, polling.
  resideo-signals.ts  House-level PagerDuty conditions (leak, offline, battery, sign-in, outage).
  pagerduty-signals.ts  Signal-store writer, copied from homebridge-pagerduty. Do not edit it.
  types/              Plugin config + Honeywell API types.
  errors/             Structured, typed error hierarchy with retry hints.
  api/
    auth.ts           OAuth2 TokenManager (refresh-ahead, single-flight, rotation)
                      plus the authorize-URL / code-exchange helpers shared by the
                      account-linking UI and the get-tokens script.
    client.ts         HTTP client (apikey + bearer, timeout, retry, 401 handling,
                      circuit breaker).
    https-request.ts  One HTTPS request with a total deadline, used by both
                      clients.
    circuit-breaker.ts  Fail-fast protection for sustained Resideo API outages.
    token-store.ts    Plugin-owned file for rotated OAuth tokens (not config.json).
    index.ts          Barrel exports.
  devices/
    leak-sensor.ts    HomeKit accessory: leak/temp/humidity/battery/freeze.
  diagnostics/
    collector.ts      Opt-in health/activity collector: accumulates counters +
                      a latency window and renders heartbeat/snapshot reports
                      and a healthy/degraded rollup (no network I/O).
  utils/
    backoff.ts        Jittered exponential-backoff + delay helpers (shared).
    mappers.ts        Pure device-state → HomeKit mapping helpers.
    sanitizers.ts     Secret redaction for error/log strings.
    validators.ts     Startup config validation.
    index.ts          Barrel exports.
homebridge-ui/        Custom Homebridge settings UI (account linking).
  handlers.js         Pure OAuth helpers (authorize URL + code exchange) used
                      by the UI server and covered by unit tests.
  server.js           Wraps handlers.js behind @homebridge/plugin-ui-utils
                      request handlers.
  public/index.html   "Link your Resideo account" panel; renders the schema
                      form beneath it for the remaining options.
scripts/
  get-tokens.mjs      Dev helper: runs the OAuth2 Authorization Code flow to
                      obtain the initial refresh/access tokens (see docs/AUTH.md).
```

## Design principles

- **Dependency-light by design.** The Homebridge plugin runtime uses Node's native `https` and pulls in no third-party code. The package declares a single runtime dependency, `@homebridge/plugin-ui-utils` (itself dependency-free), used only by the optional custom settings UI that the Homebridge UI runs out-of-process — it is never loaded by the plugin at runtime. `homebridge` is a dev-only dependency (types) injected at runtime by the host, and `npm audit --omit=dev` reports zero advisories.
- **Dev-dependency hygiene.** Two `overrides` entries pin transitive dev dependencies away from known advisories: `js-yaml` to `^4.3.1` (GHSA-h67p-54hq-rp68 on 3.x via Jest coverage, and GHSA-5p4m-2wfm-xmqj on 4.x below 4.3.1), and `brace-expansion` to `^5.0.12` (CVE-2026-102277 affects 4.x and 5.x below 5.0.12). Both are dev-only and never shipped. Use a floating minimum rather than an exact pin so a future advisory fix is picked up instead of held back.
- **Pure logic is isolated** in `utils/` and `errors/` so it is trivially unit-testable; network/HAP code accepts injectable transports for testing.
- **Strict TypeScript** (`noImplicitAny`, `noUnusedLocals`, etc.).
- **Fail fast on bad config.** `validateConfig` runs in the platform constructor; fatal errors stop the plugin with an actionable message, non-fatal issues log a warning and fall back to defaults.
- **Secrets never reach the log.** All error logging goes through `sanitizeError`, which redacts the API Key and Secret (`consumerKey` / `consumerSecret` / `client_id` / `client_secret`), access and refresh tokens, the `apikey` query parameter, and `Authorization` headers in both `Bearer` and `Basic` form.

## Reliability & performance

This plugin talks to a **poll-based** REST API, so it focuses on making each polling cycle keep working when calls fail:

- **Token lifecycle** — a config-supplied access token is used optimistically once, then access tokens refresh ahead of expiry and on `401`; concurrent refreshes are de-duplicated (single-flight); after every successful refresh the current refresh + access tokens are persisted to a plugin-owned file under Homebridge storage (temp file + fsync + rename; on Windows rename-aside with restore-on-failure). Runtime refresh never rewrites `config.json`.
- **Transient-error retry** — API calls and token refresh retry network errors, timeouts, `5xx`, and `429` with jittered exponential backoff; both honor a `429` `Retry-After` header when present. `401` on an API call triggers one refresh-and-retry (including when the 401 arrives on the final attempt budget); `403` (`ForbiddenError`) and other non-retryable `4xx` do not retry.
- **Circuit breaker** — after a threshold of service-health failures (5xx/network/timeout/parse), the breaker opens and subsequent requests fail fast until a cooldown elapses (by `elapsedMs`, so a wall clock that is set back cannot keep it open); a single half-open probe decides whether to close again (avoids races with concurrent device polls). The first request of a poll is that probe, so a detector whose request fails moves to the end of the poll order. In a fixed order, one that always fails could keep the breaker open for all of them. Transitions log at warn (OPEN) / info (HALF_OPEN probe and CLOSED recovery). Per-device transient poll misses stay at debug; auth/re-link failures still log once per poll cycle at error.
- **Poll freshness bound** — detectors typically upload to the cloud only 1–3×/day (`lastCheckin`); `refreshRate` bounds how often the plugin asks Resideo for the latest cloud snapshot, not how often the physical device reports.
- **Bounded timeouts** — every request, including token refresh, has one total deadline that covers connecting, the headers and the whole body, and a connection that closes before the response is complete fails the request. A stalled, trickling or dropped connection cannot wedge the poll loop.
- **Self-healing discovery** — if initial discovery fails on a transient error, it retries with jittered capped exponential backoff (15s → 5min). Non-recoverable errors (invalid refresh token, rejected credentials) are not retried. Every other error is, including a 401, 403 or 404 from the API: a gateway sends those during an incident, and giving up would leave every detector dead until a restart. An HTTP 200 that returns zero detectors is also retried (warn, skip stale removal when cache remains, restore handlers from cache when `locationId` is known) so a Resideo outage cannot wipe HomeKit or leave a wiped bridge idle until a manual restart. Empty-discovery and retry notices demote to debug after the first three attempts, with one info line at that transition (`Retrying discovery every 300s (next message upon recovery)`) so quiet does not look like the plugin gave up. When a non-empty list leaves a detector out, its handler is restored from cache and it is asked directly in the poll that follows each discovery attempt, also when the list request fails, and in every poll once it answers. An answer counts as being in the list. A refusal (401 or 403) for one detector in a poll in which another one answered starts discovery again, because the list is otherwise not read again after startup. The refusal counts as a refused sign-in only if that list still has the detector. The list is then read again every `REFUSED_LIST_INTERVAL_MS` (1 hour) while another detector answers, because the refused one may leave the account later. A 404 for one detector has the list read in the same way, but it never counts as a refused sign-in. A detector is removed only after `STALE_REMOVAL_CONFIRMATIONS` (3) omissions in this run and `STALE_REMOVAL_MIN_MS` (24 hours) spent missing. Only the time between two lists in a row that both count is added, by the monotonic clock, and it is saved as `missingMs` in the accessory context. An empty list, an unreadable entry (`unreadableListEntries`), a failed request and an unstable platform break that chain. A cached accessory with no saved `deviceID` follows the same rule, because a list that includes its detector repairs it by UUID. Removals are also blocked while the platform is unstable (circuit breaker not CLOSED, empty-discovery retry active, or diagnostics health degraded for any reason but the API error rate, which a detector that is gone raises by itself). In-flight poll workers stop claiming new devices once shutdown begins.
- **Bounded-concurrency polling** — devices are polled up to `POLL_DEVICE_CONCURRENCY` (4) at a time, with an in-flight guard that skips a tick if the previous cycle is still running.
- **Stale-data handling.** HomeKit reads every sensor value through a get handler that throws a `HapStatusError` (No Response) unless the value is known. There are two clocks:
  - **The age of the last answer** (`readingLimitMs`) is how long the plugin has been unable to ask. It uses the uptime of the host (`elapsedMs`), because a host with no battery clock starts with the wrong time after a power cut, and because `performance.now()` does not count sleep on Linux. It is the offline hold, but at least 5 minutes and at least two polls with their retries. A leak that starts while Resideo cannot be asked would not show, so this is minutes and not hours.
  - **The age of the last check-in** (`MAX_CHECK_IN_AGE_MS`, 48 hours) is how old the detector's own data is. Detectors upload one to three times a day, so data that is hours old is normal and is never treated as stale.
- **Unknown is not dry.** `knownLeakState` returns `undefined` when a record proves neither wet nor dry, which includes every dry reading from an unreachable detector. Do not turn that into "no leak". A signal reading is `true`, `false` or `undefined` for the same reason, and `settle` clears a page only when no reading is `true` or `undefined`. The one exception is a leak that began in this run: an unknown detector does not keep it from ending, or the next leak could not page.
- **The last proven leak and low-battery states are saved** as `leak` and `lowBattery` in the accessory context, at once when they change, because a flood can cut the power. Only a live record from a reachable detector proves `false`. The cache can hold anything, so only a boolean is read back. Any other `leak` is unknown, and any other `lowBattery` is not low, because an unknown state keeps the page of every other detector open. An accessory with no `leak` takes it from the last record, once. If that record says neither wet nor dry, `leak` is saved as `null`, so that a later dry record from an unreachable detector cannot decide it.
- **Restored accessories.** `configureAccessory` gives each restored accessory handlers that refuse every read. They stay until a `LeakSensorAccessory` replaces them, so an invalid config or a refused sign-in cannot leave old values on show.
- **Missing readings.** Missing temperature/humidity/battery readings raise a `StatusFault`; a missing battery reading is never asserted as a misleading 100% default.
- **Polling cadence** — default 120s, configurable, clamped to a 30s minimum to avoid hammering the API.
- **Diagnostics** — when `diagnosticsInterval > 0` (schema and runtime default 0 / off), a `DiagnosticsCollector` accumulates in-memory counters (fed by client `metrics`/`onRetry` hooks, token-refresh callbacks, and poll-cycle results) and emits a periodic heartbeat plus boot/shutdown snapshots. The human line matches sibling plugins (`devices | rest <state> | api p50/p95 (req, err)`): REST state is resolved from platform lifecycle (`running`→`live`, `connecting`, `auth-failed`, `stopped`), while leak count and breaker state surface only when they carry signal; full counters remain in the optional structured JSON. Reads are synchronous and never touch the network; all emission is wrapped so a diagnostics failure can never crash the host. The config echo in snapshots is redacted (no credentials).

## Testing

- Unit tests live in `tests/unit/` and inject fakes (no real network). The platform and the leak-sensor accessory are unit-tested with a mocked Homebridge/HAP surface; `node:fs` is mocked for the plugin token store.
- Integration tests live in `tests/integration/` and use `nock` to exercise the native `https` transport and token requester.
- Tests compile under the same strict TypeScript settings as production (`tsconfig.test.json`).
- Coverage threshold is 80% across statements, branches, functions, and lines for the whole `src/` tree (only barrel files and `settings.ts` are excluded).

Requires **Node.js 22, 24, or 26**, matching the `engines` range in `package.json`. CI runs this suite on Node 22, 24, and 26.

```bash
npm install
npm run build          # compile TypeScript to dist/
npm run lint           # eslint
npm test               # jest with coverage (NODE_ENV=test)
npm run test:unit      # unit tests only
npm run test:integration   # nock-backed integration tests
npm run get-tokens         # obtain initial OAuth2 tokens (prompts for key/secret; see docs/AUTH.md)
```

## Adding new device support

The plugin currently targets the WiFi Water Leak & Freeze Detector (`deviceClass: "LeakDetector"`). To add another Honeywell Home device type:

1. Model the API shape in `src/types/`.
2. Add a discovery predicate (mirroring `isWaterLeakDetector`) in `src/utils/mappers.ts`.
3. Add an accessory handler in `src/devices/` that maps API state to HAP services.
4. Register it in `platform.ts` discovery.
5. Add unit tests for the new mappers and integration coverage for the client path.
