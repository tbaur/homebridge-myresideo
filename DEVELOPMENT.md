# Development

This page is for people who change the code. If you only want to use the plugin, these pages help:

- [README.md](README.md): how to install it, and a short table of the options
- [docs/README-DETAILED.md](docs/README-DETAILED.md): every option, polling, and troubleshooting
- [docs/AUTH.md](docs/AUTH.md): how to link your account
- [docs/FEATURES.md](docs/FEATURES.md): the full list of features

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

- **Few dependencies.** When Homebridge runs the plugin, the plugin uses Node's own `https` and no third-party code. The package has one runtime dependency, `@homebridge/plugin-ui-utils`, which has no dependencies of its own. Only the optional settings page uses it, and the Homebridge UI runs that page in a separate process, so the plugin itself never loads it. `homebridge` is a dev dependency, and it's only there for its types. When the plugin runs, Homebridge passes itself in. `npm audit --omit=dev` reports zero advisories.
- **Safe development packages.** The `overrides` in `package.json` keep packages that only the development tools bring in away from releases with known advisories. They're never shipped.
  - `js-yaml` is at `^4.3.1`, because of GHSA-h67p-54hq-rp68 (3.x, through Jest coverage) and GHSA-5p4m-2wfm-xmqj (4.x below 4.3.1).
  - `brace-expansion` is at `^5.0.12`, because CVE-2026-102277 affects 4.x and 5.x below 5.0.12.
  - `deepmerge`, `handlebars`, `glob` and `minimatch` are there for the same reason.
  - Set a minimum version, not an exact one, so that the next fix is picked up and not held back. Only `deepmerge` has an exact version.
- **Logic without side effects is separate.** It's in `utils/` and `errors/`, so it's easy to test. Code that uses the network or HAP lets a test pass in its own transport.
- **Strict TypeScript** (`noImplicitAny`, `noUnusedLocals`, etc.).
- **A bad config stops the plugin early.** `validateConfig` runs in the constructor of the platform. If there's an error, the plugin stops and says what to fix. For a smaller problem, it logs a warning and uses the default, or the nearest limit.
- **Secrets never reach the log.** Pass errors through `sanitizeError` before you log them. It removes the API Key and Secret (`consumerKey` / `consumerSecret` / `client_id` / `client_secret`), access and refresh tokens, the `apikey` query parameter, and `Authorization` headers, both `Bearer` and `Basic`.

## Reliability & performance

Resideo's REST API can only be **polled**, so most of this is about making each poll keep working when some requests fail.

- **Tokens**
  - The plugin uses the access token it starts with once, because it doesn't know when that one expires. After that, it refreshes the token before it expires, and after a `401`.
  - If several requests need a refresh at the same time, they share one.
  - After every successful refresh, the plugin saves the current refresh and access tokens in its own file in the Homebridge storage folder (temp file + fsync + rename). If Windows doesn't allow the rename, the plugin moves the old file aside first, and puts it back if the new one can't be put in place. A refresh never changes `config.json`.
- **Trying again**
  - API requests and token refreshes are tried again after a network error, a timeout, a `5xx`, or a `429`. The wait gets longer each time and is partly random. If a `429` has a `Retry-After` header, the plugin waits that long instead.
  - After a `401` on an API request, the plugin refreshes the token once and tries again, even if the 401 came on the last attempt. It doesn't try again after a `403` (`ForbiddenError`) or another `4xx` that can't be retried.
- **Circuit breaker**
  - It opens after a number of failures that say something about the health of the service: 5xx, network, timeout, or an answer that can't be read. While it's open, requests fail at once. How long that lasts is measured with `elapsedMs`, so a clock that's set back can't keep it open.
  - After that, one single request decides whether it closes again. With more than one, requests for different detectors could get in each other's way.
  - That request is the first one of a poll. So if the request for a detector fails, that detector moves to the end of the order. In a fixed order, one that always fails could keep the breaker open for all of them.
  - OPEN is logged as a warning, and HALF_OPEN (the test) and CLOSED (it works again) as info. If a poll misses one detector, that stays in the debug log. If the sign-in is refused or the user has to link again, that's logged as an error, once per poll.
- **How new the data is.** Detectors usually upload only 1–3×/day (`lastCheckin`). `refreshRate` sets how often the plugin asks Resideo for the latest data, not how often the detector reports.
- **Time limits.** Every request, token refreshes included, has one time limit for all of it: connecting, the headers, and the whole body. If the connection closes before the answer is complete, the request fails. So a connection that hangs, drops, or sends a byte now and then can't stop the polling.
- **Finding detectors again**
  - If the first search fails, the plugin tries again. The wait gets longer each time and is partly random (15s → 5min). It only stops for an error that can't pass: a refresh token that isn't valid, or rejected credentials. It tries again after every other error, including a 401, 403 or 404 from the API. A gateway sends those during an incident, and if the plugin gave up, every detector would stay dead until a restart.
  - If the answer is an HTTP 200 without any detectors, the plugin also tries again. It logs a warning, removes nothing if there are saved accessories, and goes on with the saved ones whose `locationId` it knows. Otherwise, an outage at Resideo could empty HomeKit, or leave it empty until somebody restarts Homebridge.
  - After the first three attempts, the messages about an empty list and about trying again move to the debug log. At that point, the plugin logs one info line (`Retrying discovery every 300s (next message upon recovery)`), so that the silence doesn't look as if it gave up.
  - If a list has detectors but leaves one out, the plugin goes on with the saved accessory for that one and asks for it directly. It does that in the poll after each search, even if the request for the list failed. Once the detector answers, every poll asks for it. An answer counts the same as being in the list.
- **When Resideo refuses one detector**
  - If one detector gets a refusal (401 or 403) in a poll where another one answered, the plugin starts a new search, because otherwise it wouldn't read the list again after startup. The refusal only counts as a refused sign-in if that list still has the detector.
  - After that, the plugin reads the list every `REFUSED_LIST_INTERVAL_MS` (1 hour) for as long as another detector answers, because the refused one may leave the account later.
  - A 404 for one detector makes the plugin read the list in the same way, but it never counts as a refused sign-in.
- **Removing a detector**
  - The plugin only removes a detector after `STALE_REMOVAL_CONFIRMATIONS` (3) lists in this run have left it out, and after it's been missing for `STALE_REMOVAL_MIN_MS` (24 hours).
  - Only the time between two lists in a row that both count is added. It's measured with the monotonic clock and saved as `missingMs` in the accessory context. An empty list, an entry that can't be read (`unreadableListEntries`), a failed request, and an unstable platform break that chain.
  - A saved accessory without a `deviceID` follows the same rule. If a list has its detector, the plugin finds the accessory by its UUID and repairs it.
  - Nothing is removed while the platform is unstable. That means that the circuit breaker isn't CLOSED, the plugin is trying again after an empty list, or the diagnostics say degraded. A high API error rate doesn't count here, because a detector that's gone causes one by itself.
  - Once Homebridge starts to shut down, a poll that's still running doesn't start on another detector.
- **Polling several detectors.** The plugin asks for up to `POLL_DEVICE_CONCURRENCY` (4) detectors at a time. If the last poll is still running, it skips the next one.
- **Old data.** HomeKit reads every sensor value through a get handler. If the value isn't known, the handler throws a `HapStatusError`, and HomeKit shows No Response. Two ages count:
  - **The age of the last answer** (`readingLimitMs`) says how long the plugin hasn't been able to ask. It goes by how long the host has been running (`elapsedMs`), because a host without a battery for its clock starts with the wrong time after a power cut, and because `performance.now()` doesn't count sleep on Linux. The limit is the offline hold, but at least 5 minutes, and at least two polls with their retries. If a leak starts while the plugin can't ask Resideo, nobody would see it, so the limit is minutes and not hours.
  - **The age of the last check-in** (`MAX_CHECK_IN_AGE_MS`, 48 hours) says how old the detector's own data is. Detectors upload one to three times a day, so data that's hours old is normal, and the plugin never treats it as old.
- **Unknown doesn't mean dry.** `knownLeakState` returns `undefined` when the data proves neither wet nor dry. That includes every dry reading from an unreachable detector. Don't turn that into "no leak". A signal reading is `true`, `false` or `undefined` for the same reason, and `settle` only clears a page when no reading is `true` or `undefined`. There's one exception, for a leak that began in this run: an unknown detector doesn't keep it from ending, or the next leak couldn't page.
- **Saved leak and battery states**
  - The plugin saves the last leak state and low-battery state that were proven, as `leak` and `lowBattery` in the accessory context. It does that as soon as they change, because a flood can cut the power. Only live data from a detector that Resideo can reach proves `false`.
  - The cache can hold anything, so the plugin only accepts a boolean from it. Any other `leak` is unknown. Any other `lowBattery` counts as not low, because an unknown state would keep the page of every other detector open.
  - An accessory without `leak` takes it from its last saved data, once. If that says neither wet nor dry, the plugin saves `null`, so that later dry data from an unreachable detector can't decide it.
- **Accessories from the cache.** `configureAccessory` gives each of them handlers that refuse every read. Those stay until a `LeakSensorAccessory` replaces them. That way, an invalid config or a refused sign-in can't leave old values on show.
- **Missing readings.** If the temperature, humidity, or battery reading is missing, the plugin sets a `StatusFault`. It never shows a made-up 100% when there's no battery reading.
- **How often it polls.** The default is 120s. You can change it, but the minimum is 30s, so that the plugin doesn't send too many requests.
- **Diagnostics**
  - A `DiagnosticsCollector` always counts in memory. Its numbers come from the client's `metrics`/`onRetry` hooks, the token refreshes, and the results of each poll. It only logs a regular health line, and a report at startup and shutdown, when `diagnosticsInterval > 0` (the default is 0 / off, in the schema and in the code).
  - The line has the same format as in the author's other plugins (`devices | rest <state> | api p50/p95 (req, err)`). The REST state comes from what the platform is doing (`running`→`live`, `connecting`, `auth-failed`, `stopped`). The number of leaks and the state of the breaker only appear when there's something to say. The full counters are in the optional JSON.
  - Reading the numbers never waits and never uses the network. The code that logs the reports catches every error, so the diagnostics can't crash Homebridge. The reports at startup and shutdown include the config, without the credentials.

## Testing

- Unit tests are in `tests/unit/`. They use stand-ins, and never the real network. The tests for the platform and the leak sensor accessory use a mocked Homebridge/HAP, and the ones for the token store use a mocked `node:fs`.
- Integration tests are in `tests/integration/`. They use `nock` to test the real `https` transport and the token requests.
- Tests compile with the same strict TypeScript settings as the plugin (`tsconfig.test.json`), except that unused variables and parameters are allowed.
- Coverage must be at least 80% for statements, branches, functions, and lines, across all of `src/`. Only the `index.ts` files and `settings.ts` don't count.

You need **Node.js 22, 24, or 26**, the versions listed under `engines` in `package.json`. CI runs these tests on Node 22, 24, and 26.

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

For now, the plugin only supports the WiFi Water Leak & Freeze Detector (`deviceClass: "LeakDetector"`). To add another Honeywell Home device type:

1. Describe the API data in `src/types/`.
2. Add a function to `src/utils/mappers.ts` that recognizes the device, like `isWaterLeakDetector`.
3. Add an accessory handler in `src/devices/` that turns the API data into HAP services.
4. Register it where `platform.ts` finds the devices.
5. Add unit tests for the new mappers, and integration tests for the new API call.
