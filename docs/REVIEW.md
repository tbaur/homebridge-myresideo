# Security, Reliability, Maintainability & Serviceability Review

This page sums up how secure and reliable the plugin is, how easy it is to maintain and support, and what it does to stay that way. The Resideo / Honeywell Home API for leak detectors can only be **polled**. So the plugin puts most of its effort into polls that keep working when something fails, OAuth2 tokens that stay valid, and keeping one failure from causing others.

---

## Security — Strong

| Area | Status | Notes |
|------|--------|-------|
| **Credential Handling** | ✅ | Only OAuth2. The plugin never sees your Resideo password |
| **OAuth `state`** | ✅ | The settings page and `get-tokens` send a random `state` (from a CSPRNG) when you sign in. The UI server keeps `state` in memory, never in `sessionStorage`, and checks it on `/exchange-code`. If it's missing or doesn't match, the redirect is rejected |
| **Secret Redaction** | ✅ | `sanitizeError()` / `sanitizeString()` remove `apikey`, `Authorization`, bearer/basic credentials, access/refresh tokens, and the consumer/client secret. No credential or token goes in the log, not even a part of one. The plugin never logs what the token endpoint answers |
| **Token Persistence** | ✅ | After every successful refresh, the plugin saves the refresh and access tokens in its own file in the Homebridge storage folder. It writes a new file and swaps it in. If Windows doesn't allow that, it moves the old file aside first, and puts it back if something fails. A refresh doesn't read or change `config.json` |
| **Input Validation** | ✅ | `validateConfig()` runs at startup. If there's an error that the plugin can't work with, it stops and says what to fix |
| **HTTPS Only** | ✅ | Every API request goes to `https://api.honeywellhome.com` |
| **npm Audit / CI** | ✅ | CI runs an audit on every PR, and on every push to the main branch |

**What's still a risk:** Homebridge stores the config in plain text, with the API key and secret, and the tokens from the last time you linked your account. The plugin keeps the newer tokens in its own file in the Homebridge storage folder. The best protection is to secure that machine and keep other people off it.

---

## Reliability — Strong

| Area | Status | Notes |
|------|--------|-------|
| **Token Lifecycle** | ✅ | The plugin first tries the token it already has. It refreshes a token before it expires, and after a `401`. Requests that need a refresh at the same time share one. If the API leaves out `expires_in`, the plugin uses a default. It also uses a token for a minimum time, so a very short lifetime can't make it refresh all the time |
| **Token Refresh Hardening** | ✅ | A refresh has a time limit. After a network error, a timeout, a 5xx, or a 429, the plugin tries again and waits longer each time. If a 429 has a `Retry-After`, it waits that long |
| **Transient-Error Retry** | ✅ | API requests and token refreshes are both tried again after a network error, a timeout, a 5xx, or a 429. The wait gets longer each time and is partly random, or it's what `Retry-After` says if a 429 has one. After a 401, the plugin refreshes the token once and tries again, even on the last attempt. It doesn't try again after a 403 (`ForbiddenError`) or another 4xx that can't be retried |
| **Circuit Breaker** | ✅ | The breaker opens after a number of 5xx, network, timeout, or parse failures. While it's open, requests fail at once and nothing goes over the network. After a pause, one single request tests the service, so that several requests can't get in each other's way. If that request fails for any reason, auth and 4xx included, the breaker goes back to OPEN, so it can't get stuck. A failure that arrives while the breaker is already OPEN doesn't make the pause longer, and a success that arrives then closes it at once. While it's CLOSED, 4xx and auth errors don't open it. OPEN is logged as a warning, and HALF_OPEN and CLOSED as info |
| **Request Timeouts** | ✅ | Every request has a time limit, token refreshes included, so a connection that hangs can't stop the polling |
| **Polling** | ✅ | The plugin polls at a fixed interval (120s by default, 30s at the least), and asks for up to 4 detectors at a time. If the last poll is still running, it skips the next one. The first poll starts as soon as the plugin has found the detectors. If a poll misses one detector, that goes to the debug log |
| **Discovery Resilience** | ✅ | After every error that can pass, the plugin tries again by itself, and waits longer each time (15s → 5min). That includes a 401, 403 or 404 from the API. Only a refused refresh token or rejected API credentials stop it |
| **Accessory Lifecycle** | ✅ | The plugin only removes a detector after 24 hours in which every list left it out and it didn't answer. That time is kept across restarts, and only counts while the platform is stable. If a request for one detector fails, the others carry on |
| **Stale-Data Safety** | ✅ | If the plugin doesn't know a value, HomeKit shows No Response. That's before the first data arrives, when the last answer is too old, and when a detector is unreachable or hasn't checked in for too long. A missing or old temperature, humidity, or battery reading sets a `StatusFault`, and so does an offline device or an active alarm. If there's no battery reading, the plugin never shows a made-up 100% |
| **Token store** | ✅ | The plugin saves the refresh and access tokens in one file for each instance, in the Homebridge storage folder. The file is never half-written (temp file + fsync + rename, with a fallback for Windows that puts the old file back if something fails). While it runs, the plugin doesn't touch `config.json` |

---

## Maintainability — Strong

| Area | Status | Notes |
|------|--------|-------|
| **TypeScript** | ✅ | Strict mode, for the plugin and for the tests (`tsconfig.test.json`). The HAP types come from the `homebridge` dev dependency |
| **Test Coverage** | ✅ | Unit and integration tests must cover ≥80% of `src/`. That includes the platform and the accessories, which are tested with a mocked HAP |
| **Code Organization** | ✅ | `api/` (client, auth, circuit-breaker, token-store), `devices/`, `utils/` (mappers/sanitizers/validators/backoff), `errors/`, `types/` |
| **Dependencies** | ✅ | The plugin itself has zero runtime dependencies and uses Node's own `https`. The package has one, `@homebridge/plugin-ui-utils`, which has no dependencies of its own. Only the optional page for linking your account uses it |
| **Lint** | ✅ | ESLint flat config, 0 errors |

---

## Serviceability — Good

| Area | Status | Notes |
|------|--------|-------|
| **Logging** | ✅ | The plugin uses the Homebridge logger, and passes errors through `sanitizeError` before it logs them |
| **Config Schema ↔ Validators** | ✅ | At startup, `validateConfig` checks that the credentials are there. For an option it can't use (refresh rate, offline hold, freeze thresholds, diagnostics interval, or settings for a detector without a device ID), it logs a warning, and then uses the default or the nearest limit, or ignores that entry. `config.schema.json` has the options and also the `credentials` object, so that config-ui-x keeps the saved tokens. `credentials` isn't in the `layout`, so you don't see it in the form, and the page for linking your account takes care of it. A test (`tests/unit/config-schema.test.ts`) makes sure it stays that way. It also checks that the schema is valid draft-07 JSON Schema (`required` is always an array, never a boolean on a field), that the platform `name` is required, and that the `items` for each detector have no `default`s and don't make `deviceID` `required`. Otherwise, config-ui-x could add an empty entry on a new install, which then fails its own check. The plugin ignores an incomplete entry at startup instead (`validateConfig`) |
| **Differentiated Errors** | ✅ | A refresh token that isn't valid, rejected API credentials, a 403, and other sign-in errors each have their own message, which says what to do |
| **Structured Diagnostics** | ✅ | `diagnosticsInterval` (0 / off by default, in the schema and in the code) turns on a regular health line (`devices | rest <live\|connecting\|stopped\|auth-failed> | api p50/p95 (req, err)`). Its REST state follows what the plugin is really doing (mynest-aligned). The number of leaks only appears when there is one, and the state of the breaker only when it isn't CLOSED. The line also says `healthy` or `degraded`, with the reasons, such as `circuitBreakerOpen`. The full counters (token expiry, how often the breaker opened, etc.) are in the optional JSON. The reports at startup and shutdown include the config, without the credentials. An error in the diagnostics can't crash Homebridge |
| **Integration Smoke Tests** | ✅ | `tests/integration/network.test.ts` tests the real transport with `nock`. It never uses the live API |

---

## Scope

The plugin supports one type of device, the WiFi Water Leak & Freeze Detector, over a REST API that can only be polled. It's small on purpose. The plugin itself has no runtime dependencies, and the optional page for linking your account adds one package, which has none of its own. The diagnostics (a regular health line, with optional JSON) are off by default (`0`, in the schema and in the code), so they don't fill the log. [`DEVELOPMENT.md`](../DEVELOPMENT.md) explains how to add support for other Honeywell Home devices.

---

## Summary

| Category | Assessment |
|----------|------------|
| **Security** | Strong. The secrets in the config are still a risk, as described above |
| **Reliability** | Strong. Token refreshes, finding detectors, polling, and saving the tokens all keep working when something fails |
| **Maintainability** | Strong. The code is small, well tested (the platform and accessories too), and has no dependencies at its core |
| **Serviceability** | Good. It has the usual log, and health reports if you turn them on |

This version has a page in the plugin settings where you link your account with OAuth2. You can also use the `get-tokens` script on the command line. The main thing that's left is to test the plugin with real hardware. The [issue tracker](https://github.com/tbaur/homebridge-myresideo/issues) keeps track of that.

### Quality gates

- **Tests:** CI runs the unit tests and the integration tests, which use nock.
- **Coverage:** ≥80% of the statements, branches, functions, and lines in `src/`.
- **Lint:** ESLint flat config, with zero errors.
- **Audit:** CI runs `npm audit` on every pull request, and on every push to the main branch.
