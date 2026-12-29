# Features

**homebridge-myresideo**

Install and a short options table: [README](../README.md). Full options, polling, and troubleshooting: [README-DETAILED.md](README-DETAILED.md).

## Core Features

- ✅ Automatic device discovery from the Resideo / Honeywell Home cloud at startup (restart Homebridge to pick up newly-added detectors)
- ✅ Stale-accessory pruning (a detector is unregistered only after 24 hours in which every list left it out and it did not answer when asked directly. The time is saved across restarts and does not count while the platform is unstable, so a partial or empty cloud response during an outage cannot wipe HomeKit)
- ✅ Water leak detection exposed as a HomeKit Leak Sensor
- ✅ Temperature and humidity readings exposed as HomeKit sensors (optional, per device)
- ✅ No Response instead of a value nobody can vouch for: before the first answer after a restart, with an invalid config, when Resideo stops answering, and when a detector is offline or has not checked in for 2 days. See [When the state is not known](README-DETAILED.md#when-the-state-is-not-known)
- ✅ Fault signaling on missing readings (temperature, humidity, and battery raise `StatusFault` when a prior reading disappears, and a temperature or humidity that stays missing becomes No Response)
- ✅ Connectivity & alarm faults: an offline device or any active `currentAlarms` entry (e.g. `HighHumidity`, `DeviceOffline`) is surfaced as a HomeKit `StatusFault`, and the alarm type is logged when it changes
- ✅ State-change logging: each poll logs leak, connectivity, low-battery, freeze, and alarm transitions once when they change (not every cycle), with a full per-device snapshot available at debug level
- ✅ Quiet poll misses: per-device transient poll failures log at debug with the detector name (`Polling skipped for …`); auth/re-link failures still surface once per poll cycle at error; operators see API outages via circuit-breaker OPEN (warn) / HALF_OPEN+CLOSED (info) instead of per-device error spam
- ✅ Per-check-in reporting: when a detector reports in to the cloud (on its configured check-in period — the Resideo app's 1–3×/day update frequency), a one-line summary prefixed with the detector's name logs its current readings and the poll latency, so the log reflects each device update without per-poll noise. Note: `refreshRate` bounds how often the plugin asks Resideo for the latest cloud snapshot; HomeKit freshness for leak/sensor data is still bounded by how often the physical detector uploads (`lastCheckin`)
- ✅ Health diagnostics (`diagnosticsInterval`, default 0 / off): a periodic heartbeat in the sibling-plugin shape (`devices | rest <state> | api p50/p95 (req, err)`), where REST state is a real lifecycle (`live` while polling, `connecting` before the poll loop is armed, `auth-failed` during token-refresh cooldown, `stopped` on shutdown). `healthy`/`degraded` rollup covers circuit breaker open, high API error rate, token-refresh failure, empty-discovery retry, or a fully-failed poll cycle. An active leak and a non-CLOSED breaker appear on the human line only when relevant; boot/shutdown snapshots, healthy↔degraded transition logs, and optional structured-JSON output (`structuredLogs`) carry the full counters
- ✅ Offline hold (`offlineHoldMinutes`, default 10): a detector must stay unreachable for the hold before HomeKit or PagerDuty shows it offline. During the hold the last trusted state stays in HomeKit, and leaks still report at once. The 0% battery on an unreachable record is not treated as a reading, and a dry reading on one is not treated as proof that a leak is over. That holds across restarts too
- ✅ Freeze detection derived from temperature (optional Contact Sensor, per device)
- ✅ Battery level and low-battery status (no misleading default when unreported)
- ✅ Configurable polling (120s default, 30s minimum) with bounded concurrency and an in-flight guard
- ✅ OAuth2 with token auto-refresh before expiry and on `401`, optimistic use of a supplied token
- ✅ Built-in account-linking UI (custom Homebridge settings panel) that runs the OAuth2 flow and saves your tokens; a `get-tokens` script remains as a command-line fallback
- ✅ OAuth2 `state` round-trip on account linking (UI and `get-tokens`) to reject mismatched redirects; the settings UI keeps CSRF `state` on the UI server only (not in browser storage)
- ✅ Refresh + access tokens persisted atomically to a plugin-owned file under Homebridge storage after every successful refresh (cross-platform replace; `config.json` is not rewritten; the tokens are found again after the platform is renamed)
- ✅ Automatic retry of transient network/timeout/5xx/429 errors (API and token refresh) with exponential backoff; both honor `Retry-After` when present
- ✅ Circuit breaker for sustained Resideo API outages (fail-fast while open; single half-open probe after cooldown; transitions logged)
- ✅ Self-healing discovery retry after a startup outage (including empty/partial cloud payloads and refusals that can pass, such as a 403 or a 404; stale removal needs 24 hours of confirmation and is blocked while degraded / breaker open / empty-discovery)
- ✅ Bounded request timeouts (including token refresh)
- ✅ Secret redaction in logs (apikey, bearer/basic auth, access/refresh tokens, consumer secret); API errors use short status text without query strings
- ✅ Startup config validation (fail fast with actionable messages); distinguishes a bad refresh token from rejected API credentials
- ✅ Optional PagerDuty signals (`options.pagerdutySignals`, default off): house-level `leak` (critical), `detector-offline` (error), `low-battery` (warning), `auth-failed` (error), and `cloud-offline` after 5 minutes without a detector body or when Resideo reports every detector offline (error, suppressed while Resideo refuses the sign-in). Leak and low battery raise immediately; offline is decided at the end of each poll; a clear waits until every detector still in HomeKit is known not to have the condition, also after a restart. An empty cloud list and a cache restore do not page or clear. Summaries do not name the detector. See [PagerDuty](README-DETAILED.md#pagerduty).
- ✅ Homebridge v2.0+ support
- ✅ Node.js 22, 24, and 26 support

## Supported Devices

| Type | Honeywell `deviceClass` | HomeKit services |
|------|-------------------------|------------------|
| **WiFi Water Leak & Freeze Detector** | `LeakDetector` | Leak Sensor, Battery; Temperature Sensor and Humidity Sensor unless hidden; Contact Sensor (freeze) when `enableFreezeSensor` is set |

## Architecture

```
homebridge-myresideo/
├── src/
│   ├── index.ts          # Homebridge entry point
│   ├── platform.ts       # Platform plugin (discovery, polling, HomeKit services)
│   ├── resideo-signals.ts # Which detector conditions are worth a PagerDuty page
│   ├── pagerduty-signals.ts # Signal-store writer (copied; do not edit)
│   ├── settings.ts       # Constants + API endpoints
│   ├── api/              # OAuth2 token manager, HTTP client, circuit breaker
│   ├── devices/          # HomeKit accessory handlers
│   ├── diagnostics/      # Health/activity metrics collector
│   ├── utils/            # Mappers, sanitizers, validators, backoff
│   ├── errors/           # Structured error hierarchy
│   └── types/            # TypeScript type definitions
├── homebridge-ui/        # Custom settings UI: handlers.js + server.js + public/
├── dist/                 # Compiled JavaScript (auto-generated)
└── tests/
    ├── unit/*.test.ts    # Unit tests
    └── integration/      # nock-backed integration tests
```

## Quality

- Unit and integration test suites with an 80%+ coverage gate (statements, branches, functions, and lines) across `src/`, excluding re-export `index.ts` barrels and the static `settings.ts` constants
- Platform and accessory layers unit-tested with a mocked HAP surface
- ESLint with zero warnings, enforced in CI via `--max-warnings 0`
- TypeScript strict mode — production and tests compile under the same strict settings
- JSDoc on public modules and exported helpers
- Lean dependencies: the plugin core uses Node's native `https`; the only runtime dependency, `@homebridge/plugin-ui-utils`, is itself dependency-free and used solely by the optional account-linking UI
