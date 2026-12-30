# Features

**homebridge-myresideo**

The [README](../README.md) shows you how to install the plugin, and has a short table of the options. [README-DETAILED.md](README-DETAILED.md) explains every option, how polling works, and what to do when something goes wrong.

## Core Features

- ✅ Finds your detectors in the Resideo / Honeywell Home cloud at startup. Restart Homebridge to pick up a detector you add later
- ✅ Only removes a detector after 24 hours in which every list left it out and it didn't answer when the plugin asked for it directly. The plugin saves that time across restarts, and doesn't count time while the platform is unstable, so a partial or empty answer during an outage can't empty HomeKit
- ✅ Shows a water leak on a HomeKit Leak Sensor
- ✅ Shows temperature and humidity as HomeKit sensors (optional, for each detector)
- ✅ Shows No Response instead of a value that nobody can be sure of: before the first answer after a restart, with an invalid config, when Resideo stops answering, and when a detector is offline or hasn't checked in for 2 days. See [When the state is not known](README-DETAILED.md#when-the-state-is-not-known)
- ✅ Shows a fault (`StatusFault`) when a temperature, humidity, or battery reading is missing. If a temperature or humidity stays missing, it becomes No Response
- ✅ Shows a fault (`StatusFault`) when a detector is offline or has any active `currentAlarms` entry (e.g. `HighHumidity`, `DeviceOffline`), and logs the type of alarm when it changes
- ✅ Logs changes once. When a leak, the connection, a low battery, freezing, or an alarm changes, you see one line, not one for every poll. In debug mode, you see the full state of each detector on every poll
- ✅ Stays quiet when a poll misses a detector. That goes to the debug log with the detector's name (`Polling skipped for …`). If Resideo refuses the sign-in, or you need to link again, you still see an error once per poll. In an API outage, you see the circuit breaker go to OPEN (a warning), then to HALF_OPEN and CLOSED (info), instead of an error for every detector
- ✅ Logs one line each time a detector checks in, with its name, its current readings, and how long the poll took. A detector checks in 1–3 times a day, depending on the update frequency you chose in the Resideo app, so you see each update without a line for every poll. `refreshRate` sets how often the plugin asks Resideo for the latest data, but the leak and sensor data in HomeKit is only as new as the detector's last upload (`lastCheckin`)
- ✅ Health diagnostics (`diagnosticsInterval`, default 0 / off). The plugin logs a regular health line in the same format as the author's other plugins (`devices | rest <state> | api p50/p95 (req, err)`)
  - The REST state is `live` while the plugin polls, `connecting` before polling starts, `auth-failed` for a while after a token refresh failed, and `stopped` at shutdown
  - The line says `healthy` or `degraded`. It's degraded when the circuit breaker is open, many API requests fail, a token refresh failed, the plugin is looking again after an empty device list, or a poll failed for every detector
  - The line only mentions leaks when there's an active one, and the circuit breaker when it isn't CLOSED. The plugin also logs a report when it starts and stops, and an extra line after a report if the health has changed. The full counters are in the optional JSON (`structuredLogs`)
- ✅ Offline hold (`offlineHoldMinutes`, default 10). A detector must stay unreachable for this long before HomeKit or PagerDuty shows it offline. Until then, HomeKit keeps the last state that the plugin trusts, and a leak still shows and pages at once. In the data for an unreachable detector, the plugin doesn't treat a battery of 0% as a reading, or a dry reading as proof that a leak is over. That's also true after a restart
- ✅ Detects freezing from the temperature (optional Contact Sensor, for each detector)
- ✅ Shows the battery level and whether it's low. If the detector doesn't report a level, the plugin doesn't make one up
- ✅ You choose how often it polls (120s by default, 30s at the least). It only asks for a few detectors at a time, and skips a poll if the last one is still running
- ✅ Signs in with OAuth2. It refreshes the token before it expires and after a `401`, and first tries the token it already has
- ✅ Has its own page in the Homebridge settings to link your account. It goes through the OAuth2 sign-in and saves your tokens. You can also use the `get-tokens` script on the command line
- ✅ Checks the OAuth2 `state` when you link your account (in the settings and with `get-tokens`), and rejects a redirect that doesn't match. In the settings, `state` stays on the UI server and is never stored in the browser
- ✅ Saves the refresh and access tokens in its own file in the Homebridge storage folder after every successful refresh. The file is never half-written, on any operating system, and `config.json` stays as it is. If you rename the platform, the plugin still finds the tokens
- ✅ Tries again after network errors, timeouts, and 5xx or 429 answers, for API requests and token refreshes. It waits longer each time, or as long as `Retry-After` says if a 429 has one
- ✅ Has a circuit breaker for long Resideo outages. While it's open, requests fail at once. After a pause, one request tests whether Resideo is back. The log shows each change
- ✅ Keeps looking for your detectors if the search at startup fails because of an outage. It also does that after an empty or partial device list, and after a refusal that can pass, such as a 403 or a 404. It never removes a detector while the platform is unstable (breaker open, sign-in failing, every poll failing, or looking again after an empty list)
- ✅ Gives every request a time limit, token refreshes included
- ✅ Keeps secrets out of the log (apikey, bearer/basic auth, access/refresh tokens, consumer secret). Errors from the API only show a short status text, without the query string
- ✅ Checks your config at startup. If a required credential is missing, the plugin stops and says what to fix. If it can't use an option, it logs a warning and keeps running. A refresh token that no longer works and a wrong API key or secret each have their own message
- ✅ Optional PagerDuty signals (`options.pagerdutySignals`, default off): `leak` (critical), `detector-offline` (error), `low-battery` (warning), `auth-failed` (error), and `cloud-offline` (error). See [PagerDuty](README-DETAILED.md#pagerduty)
  - Each signal covers all your detectors together, and the summary doesn't name the detector
  - `cloud-offline` turns on after 5 minutes without data about any detector, or when Resideo reports every detector offline. It stays off while Resideo refuses the sign-in
  - A leak or a low battery pages at once. The plugin decides about offline at the end of each poll
  - A page only clears once the plugin knows that no detector in HomeKit has the problem anymore, also after a restart. An empty device list, or loading the saved detectors at startup, doesn't open or clear a page
- ✅ Homebridge v2.0+ support
- ✅ Node.js 22, 24, and 26 support

## Supported Devices

| Type | Honeywell `deviceClass` | HomeKit services |
|------|-------------------------|------------------|
| **WiFi Water Leak & Freeze Detector** | `LeakDetector` | Leak Sensor and Battery. Temperature Sensor and Humidity Sensor, unless you hide them. A Contact Sensor for freezing, if you turn on `enableFreezeSensor` |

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

- Unit and integration tests that must cover at least 80% of `src/` (statements, branches, functions, and lines), not counting the `index.ts` files and the constants in `settings.ts`
- Unit tests for the platform and accessory code, with a stand-in for HAP
- ESLint without any warnings, which CI enforces with `--max-warnings 0`
- TypeScript in strict mode, for the plugin and for the tests
- JSDoc on public modules and exported helpers
- Few dependencies. The plugin itself uses Node's own `https`. The only runtime dependency, `@homebridge/plugin-ui-utils`, has no dependencies of its own, and only the optional page for linking your account uses it
